//! `elti`: Elti without a window.
//!
//! A third shell over `sshterm-core`, beside the desktop app. It is meant for
//! scripts and AI agents: `elti exec` and friends for anything that has a
//! shell, `elti mcp` for clients that speak the Model Context Protocol.
//!
//! It works beside the running app, never instead of it. The app owns the
//! vault; this binary opens it read-only, can use only the hosts the user
//! shared with agents there, and declines whatever would need a person to
//! decide (see `store` and `agent`).
//!
//! Not for phones: iOS and Android have no terminal of their own to run it
//! in, and their apps leave it out (`capabilities.cli`).

#[cfg(any(target_os = "ios", target_os = "android"))]
compile_error!("the elti command line and its MCP server are not built for iOS or Android");

mod agent;
mod capture;
mod journal;
mod mcp;
mod store;

use std::io::Write;
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use clap::{Parser, Subcommand};
use sshterm_core::exec::Stream;

use agent::Agent;
use journal::{Journal, Via};

/// What `timeout(1)` exits with, for a command cut off by `--timeout`.
const EXIT_TIMED_OUT: u8 = 124;
/// What `ssh` exits with when it is the connection, not the command, that
/// failed.
const EXIT_FAILED: u8 = 255;

#[derive(Parser)]
#[command(
    name = "elti",
    version,
    about = "Work on the SSH hosts you shared with agents in Elti",
    long_about = "Work on the SSH hosts you shared with agents in Elti.\n\n\
                  Only hosts with agent access turned on in Elti's host editor can be used. \
                  The vault is never changed from here, and passwords and keys are never shown."
)]
struct Cli {
    /// Use the vault in this directory, with the `master.key` beside it,
    /// instead of the vault of the Elti app
    #[arg(long, global = true, env = "ELTI_DATA_DIR", value_name = "DIR")]
    data_dir: Option<PathBuf>,

    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// List the hosts shared with agents
    Hosts {
        /// Print JSON instead of a table
        #[arg(long)]
        json: bool,
    },
    /// Run a command on a shared host
    ///
    /// The command gets no terminal and no input. Its output and its exit
    /// code are passed through; a failure to reach the host exits with 255.
    Exec {
        /// Label or id of the host
        host: String,
        /// Cut the command off after this many seconds (exit code 124)
        #[arg(long, value_name = "SECONDS")]
        timeout: Option<u64>,
        /// The command line, as you would type it on the host
        #[arg(required = true, trailing_var_arg = true, allow_hyphen_values = true)]
        command: Vec<String>,
    },
    /// Show what was done on hosts through elti
    Log {
        /// How many of the latest entries to show
        #[arg(short = 'n', long, default_value_t = 20, value_name = "COUNT")]
        lines: usize,
    },
    /// Serve the Model Context Protocol on standard input and output
    Mcp,
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    let _ = log::set_logger(&STDERR);
    log::set_max_level(log::LevelFilter::Warn);

    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(e) => return fail(format!("could not start: {e}")),
    };
    let code = runtime.block_on(run(cli));
    // A read of standard input that is still pending cannot be cancelled;
    // waiting for it here would keep the process alive for nothing.
    runtime.shutdown_background();
    code
}

async fn run(cli: Cli) -> ExitCode {
    if let Command::Log { lines } = cli.command {
        return show_log(cli.data_dir, lines);
    }

    let (core, data_dir) = match store::open(cli.data_dir) {
        Ok(opened) => opened,
        Err(message) => return fail(message),
    };

    match cli.command {
        Command::Hosts { json } => {
            let agent = Agent::new(core, Journal::new(&data_dir, Via::Cli));
            match agent.hosts() {
                Ok(list) => show_hosts(&list, json),
                Err(message) => fail(message),
            }
        }
        Command::Exec {
            host,
            timeout,
            command,
        } => {
            let agent = Agent::new(core, Journal::new(&data_dir, Via::Cli));
            let limit = timeout.map(Duration::from_secs);
            let result = agent
                .run(&host, &command.join(" "), limit, pass_through)
                .await;
            agent.shutdown().await;
            match result {
                Err(message) => fail(message),
                Ok(ran) if ran.status.timed_out => {
                    eprintln!(
                        "elti: cut off after {} s; the command may still be running on {}",
                        timeout.unwrap_or_default(),
                        ran.host
                    );
                    ExitCode::from(EXIT_TIMED_OUT)
                }
                Ok(ran) => match (ran.status.exit_code, ran.status.signal) {
                    (Some(code), _) => ExitCode::from(u8::try_from(code).unwrap_or(EXIT_FAILED)),
                    (None, Some(signal)) => {
                        fail(format!("the command was ended by signal {signal}"))
                    }
                    (None, None) => fail(format!("{} reported no exit status", ran.host)),
                },
            }
        }
        Command::Mcp => {
            let agent = Arc::new(Agent::new(core, Journal::new(&data_dir, Via::Mcp)));
            match mcp::serve(agent).await {
                Ok(()) => ExitCode::SUCCESS,
                Err(message) => fail(message),
            }
        }
        Command::Log { .. } => unreachable!("handled before the vault is opened"),
    }
}

fn fail(message: impl std::fmt::Display) -> ExitCode {
    eprintln!("elti: {message}");
    ExitCode::from(EXIT_FAILED)
}

/// Hands a command's output on as it arrives, each stream to its own.
fn pass_through(stream: Stream, bytes: &[u8]) {
    // A closed pipe on our side (`elti exec … | head`) is not worth a
    // message; the command on the host is not ours to stop either way.
    match stream {
        Stream::Stdout => {
            let mut out = std::io::stdout().lock();
            let _ = out.write_all(bytes).and_then(|()| out.flush());
        }
        Stream::Stderr => {
            let _ = std::io::stderr().lock().write_all(bytes);
        }
    }
}

fn show_hosts(list: &agent::HostList, json: bool) -> ExitCode {
    if json {
        return match serde_json::to_string_pretty(list) {
            Ok(text) => {
                println!("{text}");
                ExitCode::SUCCESS
            }
            Err(e) => fail(e),
        };
    }

    if list.hosts.is_empty() {
        println!("No hosts are shared with agents yet.");
    } else {
        let rows: Vec<[String; 4]> = list
            .hosts
            .iter()
            .map(|host| {
                let port = match host.port {
                    22 => String::new(),
                    port => format!(":{port}"),
                };
                [
                    host.label.clone(),
                    format!("{}@{}{port}", host.username, host.address),
                    host.group.clone().unwrap_or_default(),
                    host.tags.join(", "),
                ]
            })
            .collect();
        let header = ["LABEL", "ADDRESS", "GROUP", "TAGS"].map(String::from);
        let widths: Vec<usize> = (0..4)
            .map(|column| {
                rows.iter()
                    .chain([&header])
                    .map(|row| row[column].chars().count())
                    .max()
                    .unwrap_or(0)
            })
            .collect();
        for row in [&header].into_iter().chain(&rows) {
            let cells: Vec<String> = row
                .iter()
                .zip(&widths)
                .map(|(cell, width)| format!("{cell:<width$}"))
                .collect();
            println!("{}", cells.join("  ").trim_end());
        }
        for host in &list.hosts {
            if let Some(expiry) = host.expires_at {
                let recording = if host.recording_required {
                    " (command output must be recorded)"
                } else {
                    ""
                };
                println!(
                    "{}: access ends {}{recording}",
                    host.label,
                    agent::expiry_label(expiry)
                );
            }
        }
    }

    if list.not_shared > 0 || list.hosts.is_empty() {
        if list.not_shared > 0 {
            println!(
                "\n{} more in Elti {} not shared.",
                list.not_shared,
                if list.not_shared == 1 { "is" } else { "are" }
            );
        }
        println!("To share a host, open it in Elti's host editor and turn on agent access.");
    }
    ExitCode::SUCCESS
}

fn show_log(data_dir: Option<PathBuf>, lines: usize) -> ExitCode {
    let dir = match store::locate(data_dir) {
        Ok((dir, _)) => dir,
        Err(message) => return fail(message),
    };
    let entries = match journal::tail(&dir, lines) {
        Ok(entries) => entries,
        Err(e) => {
            return fail(format!(
                "cannot read {}: {e}",
                Journal::path(&dir).display()
            ));
        }
    };
    if entries.is_empty() {
        println!("Nothing has been done on hosts through elti yet.");
    }
    for entry in entries {
        println!(
            "{}  {:<3}  {:<18}  {}  ->  {}  ({} ms)\n    {}",
            entry.at, entry.via, entry.tool, entry.host, entry.outcome, entry.ms, entry.detail
        );
    }
    ExitCode::SUCCESS
}

/// Warnings from the core, on standard error: standard output belongs to the
/// command's own output, or to the protocol in `mcp` mode.
struct StderrLog;

static STDERR: StderrLog = StderrLog;

impl log::Log for StderrLog {
    fn enabled(&self, metadata: &log::Metadata) -> bool {
        metadata.level() <= log::Level::Warn
    }

    fn log(&self, record: &log::Record) {
        if self.enabled(record.metadata()) {
            eprintln!("elti: {}", record.args());
        }
    }

    fn flush(&self) {}
}
