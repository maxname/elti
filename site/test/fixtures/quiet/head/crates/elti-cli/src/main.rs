// Formatting only.
#[derive(Parser)]
#[command(
    name = "elti",
    version,
    about = "Work on the SSH hosts you shared with agents in Elti"
)]
struct Cli {
    /// Use the vault in this directory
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
    /// The command gets no terminal and no input.
    Exec {
        /// Label or id of the host
        host: String,
        /// The command line
        #[arg(required = true, trailing_var_arg = true, allow_hyphen_values = true)]
        command: Vec<String>,
    },
    /// Serve the Model Context Protocol on standard input and output
    Mcp,
}
