//! The commands the frontend can invoke. Each one is a thin adapter: unpack
//! arguments, call the core, turn the error into a message.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use serde::Serialize;
use serde_json::json;
use sshterm_core::files::{self, FileEntry};
use sshterm_core::forward::ForwardStatus;
use sshterm_core::model::*;
use sshterm_core::sftp::{ProgressSink, SftpId, SftpOpened, TransferId, TransferProgress};
use sshterm_core::ssh_config::{self, ImportReport};
use sshterm_core::terminal::{TerminalEvent, TerminalId, TerminalSink, TerminalSize};
use sshterm_core::{Capabilities, Core};
use tauri::State;
use tauri::ipc::{Channel, InvokeResponseBody};
use uuid::Uuid;

use crate::AppState;
use crate::cli_install;
use crate::prompts::Answer;

/// Errors cross the IPC boundary as their message.
type Cmd<T> = Result<T, String>;

fn message(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn core(state: &State<'_, AppState>) -> Cmd<Arc<Core>> {
    state.core.clone()
}

// ---- app ------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    version: &'static str,
    capabilities: Capabilities,
    home: String,
    /// Set when the vault could not be opened; nothing else will work then.
    vault_error: Option<String>,
}

#[tauri::command]
pub fn app_info(state: State<'_, AppState>) -> AppInfo {
    AppInfo {
        version: env!("CARGO_PKG_VERSION"),
        capabilities: sshterm_core::capabilities(),
        home: state.home.to_string_lossy().into_owned(),
        vault_error: state.core.as_ref().err().cloned(),
    }
}

#[tauri::command]
pub fn prompt_answer(state: State<'_, AppState>, id: Uuid, answer: Answer) {
    state.prompts.answer(id, answer);
}

/// Links the bundled `elti` into the user's `~/.local/bin`. With `replace`,
/// also where something that is not Elti's own link has the name.
#[tauri::command(async)]
pub fn cli_install(state: State<'_, AppState>, replace: bool) -> Cmd<cli_install::Outcome> {
    cli_install::install(&state.home, replace)
}

// ---- vault ----------------------------------------------------------------

#[tauri::command]
pub fn vault_snapshot(state: State<'_, AppState>) -> Cmd<VaultSnapshot> {
    Ok(core(&state)?.vault.snapshot())
}

#[tauri::command(async)]
pub fn host_save(state: State<'_, AppState>, input: HostInput) -> Cmd<HostView> {
    core(&state)?.vault.save_host(input).map_err(message)
}

#[tauri::command(async)]
pub fn host_delete(state: State<'_, AppState>, id: Id) -> Cmd<()> {
    core(&state)?.vault.delete_host(id).map_err(message)
}

#[tauri::command(async)]
pub fn group_save(state: State<'_, AppState>, input: GroupInput) -> Cmd<Group> {
    core(&state)?.vault.save_group(input).map_err(message)
}

#[tauri::command(async)]
pub fn group_delete(state: State<'_, AppState>, id: Id) -> Cmd<()> {
    core(&state)?.vault.delete_group(id).map_err(message)
}

#[tauri::command(async)]
pub fn key_import(state: State<'_, AppState>, input: KeyImport) -> Cmd<KeyView> {
    core(&state)?.vault.import_key(input).map_err(message)
}

/// Imports a private key file picked by the user. The file is read here, so
/// the webview needs no file system access of its own.
#[tauri::command(async)]
pub fn key_import_file(
    state: State<'_, AppState>,
    path: String,
    passphrase: Option<String>,
) -> Cmd<KeyView> {
    let path = PathBuf::from(path);
    let private_key = std::fs::read_to_string(&path)
        .map_err(|e| format!("cannot read {}: {e}", path.display()))?;
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    core(&state)?
        .vault
        .import_key(KeyImport {
            name,
            private_key,
            passphrase,
        })
        .map_err(message)
}

#[tauri::command(async)]
pub fn key_generate(state: State<'_, AppState>, name: String) -> Cmd<KeyView> {
    core(&state)?.vault.generate_key(name).map_err(message)
}

#[tauri::command(async)]
pub fn key_rename(state: State<'_, AppState>, id: Id, name: String) -> Cmd<KeyView> {
    core(&state)?.vault.rename_key(id, name).map_err(message)
}

#[tauri::command(async)]
pub fn key_delete(state: State<'_, AppState>, id: Id) -> Cmd<()> {
    core(&state)?.vault.delete_key(id).map_err(message)
}

#[tauri::command(async)]
pub fn snippet_save(state: State<'_, AppState>, input: SnippetInput) -> Cmd<Snippet> {
    core(&state)?.vault.save_snippet(input).map_err(message)
}

#[tauri::command(async)]
pub fn snippet_delete(state: State<'_, AppState>, id: Id) -> Cmd<()> {
    core(&state)?.vault.delete_snippet(id).map_err(message)
}

#[tauri::command(async)]
pub fn forward_save(state: State<'_, AppState>, input: ForwardInput) -> Cmd<PortForward> {
    core(&state)?.vault.save_forward(input).map_err(message)
}

#[tauri::command(async)]
pub fn forward_delete(state: State<'_, AppState>, id: Id) -> Cmd<()> {
    let core = core(&state)?;
    core.forwards.stop(id);
    core.vault.delete_forward(id).map_err(message)
}

#[tauri::command(async)]
pub fn known_host_delete(state: State<'_, AppState>, id: Id) -> Cmd<()> {
    core(&state)?.vault.delete_known_host(id).map_err(message)
}

#[tauri::command(async)]
pub fn ssh_config_import(state: State<'_, AppState>) -> Cmd<ImportReport> {
    let config = state.home.join(".ssh").join("config");
    if !config.is_file() {
        return Err(format!("{} does not exist", config.display()));
    }
    let user = std::env::var("USER")
        .or_else(|_| std::env::var("USERNAME"))
        .unwrap_or_else(|_| "root".into());
    ssh_config::import(&core(&state)?.vault, &config, &state.home, &user).map_err(message)
}

// ---- terminals ------------------------------------------------------------

/// Terminal output goes to the frontend as raw bytes (an `ArrayBuffer` in
/// JS), everything else as a small JSON message on the same channel.
fn terminal_sink(channel: Channel<InvokeResponseBody>) -> TerminalSink {
    Arc::new(move |event| {
        let body = match event {
            TerminalEvent::Output(bytes) => InvokeResponseBody::Raw(bytes),
            TerminalEvent::Closed { exit_code, error } => InvokeResponseBody::Json(
                json!({ "type": "closed", "exitCode": exit_code, "error": error }).to_string(),
            ),
        };
        let _ = channel.send(body);
    })
}

#[tauri::command]
pub async fn terminal_open_ssh(
    state: State<'_, AppState>,
    host_id: Id,
    cols: u16,
    rows: u16,
    events: Channel<InvokeResponseBody>,
) -> Cmd<TerminalId> {
    let core = core(&state)?;
    core.terminals
        .open_ssh(
            &core.ssh(),
            host_id,
            TerminalSize { cols, rows },
            terminal_sink(events),
        )
        .await
        .map_err(message)
}

#[tauri::command(async)]
pub fn terminal_open_local(
    state: State<'_, AppState>,
    cols: u16,
    rows: u16,
    events: Channel<InvokeResponseBody>,
) -> Cmd<TerminalId> {
    core(&state)?
        .terminals
        .open_local(
            TerminalSize { cols, rows },
            Some(state.home.clone()),
            terminal_sink(events),
        )
        .map_err(message)
}

#[tauri::command]
pub fn terminal_write(state: State<'_, AppState>, id: TerminalId, data: String) -> Cmd<()> {
    core(&state)?
        .terminals
        .write(id, data.into_bytes())
        .map_err(message)
}

#[tauri::command]
pub fn terminal_resize(
    state: State<'_, AppState>,
    id: TerminalId,
    cols: u16,
    rows: u16,
) -> Cmd<()> {
    core(&state)?
        .terminals
        .resize(id, TerminalSize { cols, rows })
        .map_err(message)
}

#[tauri::command]
pub fn terminal_close(state: State<'_, AppState>, id: TerminalId) -> Cmd<()> {
    core(&state)?.terminals.close(id);
    Ok(())
}

// ---- files ----------------------------------------------------------------

fn progress_sink(channel: Channel<TransferProgress>) -> ProgressSink {
    Arc::new(move |progress| {
        let _ = channel.send(progress);
    })
}

#[tauri::command(async)]
pub fn local_list(path: String) -> Cmd<Vec<FileEntry>> {
    files::list_local(&PathBuf::from(&path)).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command]
pub async fn sftp_open(state: State<'_, AppState>, host_id: Id) -> Cmd<SftpOpened> {
    let core = core(&state)?;
    core.sftp.open(&core.ssh(), host_id).await.map_err(message)
}

#[tauri::command]
pub async fn sftp_close(state: State<'_, AppState>, id: SftpId) -> Cmd<()> {
    core(&state)?.sftp.close(id).await;
    Ok(())
}

#[tauri::command]
pub async fn sftp_list(
    state: State<'_, AppState>,
    id: SftpId,
    path: String,
) -> Cmd<Vec<FileEntry>> {
    core(&state)?.sftp.list(id, &path).await.map_err(message)
}

#[tauri::command]
pub async fn sftp_mkdir(state: State<'_, AppState>, id: SftpId, path: String) -> Cmd<()> {
    core(&state)?
        .sftp
        .create_dir(id, &path)
        .await
        .map_err(message)
}

#[tauri::command]
pub async fn sftp_rename(
    state: State<'_, AppState>,
    id: SftpId,
    from: String,
    to: String,
) -> Cmd<()> {
    core(&state)?
        .sftp
        .rename(id, &from, &to)
        .await
        .map_err(message)
}

#[tauri::command]
pub async fn sftp_remove(state: State<'_, AppState>, id: SftpId, path: String) -> Cmd<()> {
    core(&state)?.sftp.remove(id, &path).await.map_err(message)
}

#[tauri::command]
pub async fn sftp_upload(
    state: State<'_, AppState>,
    id: SftpId,
    transfer_id: TransferId,
    local_path: String,
    remote_dir: String,
    progress: Channel<TransferProgress>,
) -> Cmd<()> {
    core(&state)?
        .sftp
        .upload(
            id,
            transfer_id,
            PathBuf::from(local_path),
            remote_dir,
            progress_sink(progress),
        )
        .await
        .map_err(message)
}

#[tauri::command]
pub async fn sftp_download(
    state: State<'_, AppState>,
    id: SftpId,
    transfer_id: TransferId,
    remote_path: String,
    local_dir: String,
    progress: Channel<TransferProgress>,
) -> Cmd<()> {
    core(&state)?
        .sftp
        .download(
            id,
            transfer_id,
            remote_path,
            PathBuf::from(local_dir),
            progress_sink(progress),
        )
        .await
        .map_err(message)
}

#[tauri::command]
pub fn sftp_cancel(state: State<'_, AppState>, transfer_id: TransferId) -> Cmd<()> {
    core(&state)?.sftp.cancel(transfer_id);
    Ok(())
}

// ---- port forwarding ------------------------------------------------------

#[tauri::command]
pub async fn forward_start(state: State<'_, AppState>, id: Id) -> Cmd<()> {
    let core = core(&state)?;
    core.forwards.start(&core.ssh(), id).await.map_err(message)
}

#[tauri::command]
pub fn forward_stop(state: State<'_, AppState>, id: Id) -> Cmd<()> {
    core(&state)?.forwards.stop(id);
    Ok(())
}

#[tauri::command]
pub fn forward_statuses(state: State<'_, AppState>) -> Cmd<HashMap<Id, ForwardStatus>> {
    Ok(core(&state)?.forwards.statuses())
}
