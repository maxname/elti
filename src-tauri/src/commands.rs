//! The commands the frontend can invoke. Each one is a thin adapter: unpack
//! arguments, call the core, turn the error into one the frontend can say.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use serde::Serialize;
use serde_json::json;
use sshterm_core::Error;
use sshterm_core::authorized_keys::Installed;
use sshterm_core::environments::EnvironmentList;
use sshterm_core::error::Described;
use sshterm_core::files::{self, FileEntry};
use sshterm_core::forward::ForwardStatus;
use sshterm_core::known_hosts_import::{self, KnownHostCandidate, KnownHostPick, KnownHostsReport};
use sshterm_core::model::*;
use sshterm_core::settings::Settings;
use sshterm_core::sftp::{
    BatchClash, Collision, OnExisting, ProgressSink, SftpId, SftpOpened, TransferId,
    TransferProgress,
};
use sshterm_core::ssh::progress::Attempts;
use sshterm_core::ssh::{Progress, ProgressEvent, StepKind};
use sshterm_core::ssh_config::{self, ImportCandidate, ImportChoice, ImportReport};
use sshterm_core::sync::transport::{CloudFolder, Storage};
use sshterm_core::sync::{Inspection, PairingAsk, PairingStart, SyncStatus};
use sshterm_core::terminal::{TerminalEvent, TerminalId, TerminalSink, TerminalSize};
use sshterm_core::vault::backup::ImportSummary;
use sshterm_core::vault::lock::LockEvent;
use sshterm_core::{Capabilities, Core};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, State, WebviewWindow};
use uuid::Uuid;

use crate::AppState;
use crate::cli_install;
use crate::lock::{self, VaultLock};
use crate::prompts::Answer;
use crate::settings_window;
use crate::sync::SyncHandle;

/// Errors cross the IPC boundary as a code the frontend translates, its
/// values and the English message (`sshterm_core::error::Described`).
type Cmd<T> = Result<T, Described>;

fn message(error: Error) -> Described {
    error.describe()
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
    vault_error: Option<Described>,
    /// The system's preferred languages, most wanted first, for the
    /// "System" language setting.
    system_languages: Vec<String>,
}

#[tauri::command]
pub fn app_info(state: State<'_, AppState>) -> AppInfo {
    AppInfo {
        version: env!("CARGO_PKG_VERSION"),
        capabilities: sshterm_core::capabilities(),
        home: state.home.to_string_lossy().into_owned(),
        vault_error: state.core.as_ref().err().cloned(),
        system_languages: crate::i18n::system_languages(),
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

// ---- settings -------------------------------------------------------------

#[tauri::command]
pub fn settings_get(state: State<'_, AppState>) -> Cmd<Settings> {
    Ok(core(&state)?.settings.get())
}

/// Keeps new settings and tells every window, which apply them at once.
#[tauri::command(async)]
pub fn settings_set(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: Settings,
) -> Cmd<Settings> {
    let core = core(&state)?;
    let previous = core.settings.get();
    let before = previous.general.appearance;
    // Open at login is the system's to keep: asked of it first, and not kept
    // as changed when it says no.
    let wanted_login = settings.general.open_at_login;
    let login_refused = (wanted_login != previous.general.open_at_login)
        .then(|| crate::login_item::apply(&app, wanted_login).err())
        .flatten();
    let mut settings = settings;
    if login_refused.is_some() {
        settings.general.open_at_login = previous.general.open_at_login;
    }
    let kept = core.settings.set(settings).map_err(message)?;
    crate::apply_language(&app, kept.general.language);
    if kept.general.appearance != before {
        crate::apply_appearance(&app, kept.general.appearance);
    }
    let _ = app.emit("settings-changed", &kept);
    #[cfg(desktop)]
    crate::tray::refresh(&app);
    match login_refused {
        // The rest is kept; the window hears what was not, and the setting as it is.
        Some(refused) => Err(refused),
        None => Ok(kept),
    }
}

// ---- environments -------------------------------------------------------

/// Every environment profile: what was found on this computer, looked for
/// again when `again` (Refresh), and the user's own.
#[tauri::command]
pub async fn environments_list(state: State<'_, AppState>, again: bool) -> Cmd<EnvironmentList> {
    core(&state)?.environments(again).await.map_err(message)
}

#[tauri::command]
pub fn profile_save(state: State<'_, AppState>, input: ProfileInput) -> Cmd<Id> {
    core(&state)?.vault.save_profile(input).map_err(message)
}

/// Hides or shows a profile; `found_key` names a found one that has no
/// record yet.
#[tauri::command]
pub fn profile_hide(
    state: State<'_, AppState>,
    id: Id,
    found_key: Option<String>,
    hidden: bool,
) -> Cmd<()> {
    core(&state)?
        .vault
        .hide_profile(id, found_key, hidden)
        .map_err(message)
}

#[tauri::command]
pub fn profile_delete(state: State<'_, AppState>, id: Id) -> Cmd<()> {
    core(&state)?.vault.delete_profile(id).map_err(message)
}

/// The profile new local tabs open; `None` for the one found first.
#[tauri::command]
pub fn profile_set_default(state: State<'_, AppState>, id: Option<Id>) -> Cmd<()> {
    core(&state)?.vault.set_default_profile(id).map_err(message)
}

/// Starts the stopped container a profile follows (Start and Reopen).
#[tauri::command]
pub async fn container_start(state: State<'_, AppState>, profile: Id) -> Cmd<()> {
    core(&state)?
        .start_container(profile)
        .await
        .map_err(message)
}

/// Does something to the container a profile follows: shuts it down,
/// restarts it, stops it by force (what its engine offers).
#[tauri::command]
pub async fn container_action(
    state: State<'_, AppState>,
    profile: Id,
    action: sshterm_core::containers::ContainerAction,
) -> Cmd<()> {
    core(&state)?
        .container_action(profile, action)
        .await
        .map_err(message)
}

/// Asks a host again for the containers its engines do not tell of by
/// themselves, while they are on the screen; nothing without a connection
/// open to it.
#[tauri::command]
pub fn container_look_again(state: State<'_, AppState>, host: Id) -> Cmd<()> {
    core(&state)?.look_again_on_host(host).map_err(message)
}

/// Looks for containers on one saved host (Look on <host>, Look Again):
/// over an open session, or a connection of its own.
#[tauri::command]
pub fn container_look_host(state: State<'_, AppState>, host: Id) -> Cmd<()> {
    core(&state)?.look_on_host(host).map_err(message)
}

/// Look on Hosts: every saved host, at most four at a time. How far it got
/// comes with the list (`sweep`), announced as `environments-changed`.
#[tauri::command]
pub fn container_look_hosts(state: State<'_, AppState>) -> Cmd<()> {
    core(&state)?.look_on_hosts().map_err(message)
}

/// Stops Look on Hosts (Cancel).
#[tauri::command]
pub fn container_look_cancel(state: State<'_, AppState>) -> Cmd<()> {
    core(&state)?.cancel_look_on_hosts();
    Ok(())
}

/// Opens Docker Desktop, from the note that says it is not running.
#[tauri::command]
pub fn docker_desktop_open() -> Cmd<()> {
    #[cfg(desktop)]
    {
        sshterm_core::containers::open_docker_desktop().map_err(message)
    }
    #[cfg(mobile)]
    {
        Err(message(sshterm_core::Error::Unsupported("Docker Desktop")))
    }
}

/// The main window's open sessions changed, or the vault did: the menu bar
/// item (the icon in the system tray on Windows) and its panel show them.
/// Nothing to do where there is neither.
#[tauri::command]
pub fn tray_update(app: AppHandle, sessions: Vec<serde_json::Value>) {
    #[cfg(desktop)]
    crate::tray::set_sessions(
        &app,
        sessions
            .into_iter()
            .filter_map(|s| serde_json::from_value(s).ok())
            .collect(),
    );
    #[cfg(mobile)]
    let _ = (app, sessions);
}

/// The sessions open in the main window, for the menu bar item's panel.
#[tauri::command]
pub fn tray_sessions() -> Vec<crate::menu_text::Session> {
    #[cfg(any(target_os = "macos", windows))]
    return crate::tray::sessions();
    #[cfg(not(any(target_os = "macos", windows)))]
    Vec::new()
}

/// Something chosen in the menu bar item's panel: the panel goes, and it is
/// done (`tab`, `host` with an id; `open`, `forwards`, `settings`, `quit`).
/// Async: opening the Settings window from a command that holds the main
/// thread can hang on Windows.
#[tauri::command]
pub async fn tray_panel_act(app: AppHandle, action: String, id: Option<String>) {
    #[cfg(any(target_os = "macos", windows))]
    {
        crate::tray_panel::hide(&app);
        crate::tray::act(&app, &action, id.as_deref().unwrap_or_default());
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    let _ = (app, action, id);
}

/// Esc in the menu bar item's panel.
#[tauri::command]
pub fn tray_panel_hide(app: AppHandle) {
    #[cfg(any(target_os = "macos", windows))]
    crate::tray_panel::hide(&app);
    #[cfg(not(any(target_os = "macos", windows)))]
    let _ = app;
}

/// How tall the menu bar item's panel's page is, in CSS pixels.
#[tauri::command]
pub fn tray_panel_resize(app: AppHandle, height: f64) {
    #[cfg(any(target_os = "macos", windows))]
    crate::tray_panel::resize(&app, height);
    #[cfg(not(any(target_os = "macos", windows)))]
    let _ = (app, height);
}

/// Quits Elti: the yes to Quit Elti? in the main window, and what a window
/// offers when the vault could not be opened, so that it can be opened again
/// once the cause is fixed. Sessions close on the way out.
#[tauri::command]
pub fn app_quit(app: AppHandle) {
    crate::quit::handle(&app, crate::quit::Path::Confirmed);
    app.exit(0);
}

/// Creating a window from a command that blocks the main thread can hang on
/// Windows: this one is async.
#[tauri::command]
pub async fn settings_open(app: AppHandle) -> Cmd<()> {
    settings_window::open(&app).map_err(|e| Described::plain(e.to_string()))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultLocation {
    file: String,
    /// Where the key that opens the file is: "keychain" (macOS, iOS),
    /// "credentialManager", "secretService" (Linux), "androidKeystore", or
    /// "keyFile" (development builds, beside the vault).
    key_kept: &'static str,
}

#[tauri::command]
pub fn vault_location(state: State<'_, AppState>) -> Cmd<VaultLocation> {
    let key_kept = if cfg!(debug_assertions) {
        "keyFile"
    } else if cfg!(windows) {
        "credentialManager"
    } else if cfg!(target_os = "android") {
        "androidKeystore"
    } else if cfg!(target_os = "linux") {
        "secretService"
    } else {
        "keychain"
    };
    Ok(VaultLocation {
        file: core(&state)?.vault.file().to_string_lossy().into_owned(),
        key_kept,
    })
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

#[tauri::command]
pub fn agent_access_get(
    state: State<'_, AppState>,
    host: Id,
) -> Cmd<sshterm_core::agent_access::Access> {
    core(&state)?.vault.agent_access(host).map_err(message)
}

#[tauri::command(async)]
pub fn agent_access_grant(
    state: State<'_, AppState>,
    host: Id,
    minutes: u32,
    recording_folder: Option<PathBuf>,
) -> Cmd<sshterm_core::agent_access::Access> {
    core(&state)?
        .vault
        .grant_agent_access(host, minutes, recording_folder)
        .map_err(message)
}

#[tauri::command(async)]
pub fn agent_access_revoke(
    state: State<'_, AppState>,
    host: Id,
) -> Cmd<sshterm_core::agent_access::Access> {
    core(&state)?
        .vault
        .revoke_agent_access(host)
        .map_err(message)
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
/// the webview needs no file system access of its own. With `keep_in_file`
/// the vault keeps only where the key is, and reads it from there each time;
/// with `save_passphrase` false the passphrase is checked and not kept.
#[tauri::command(async)]
pub fn key_import_file(
    state: State<'_, AppState>,
    path: String,
    passphrase: Option<String>,
    save_passphrase: Option<bool>,
    keep_in_file: Option<bool>,
) -> Cmd<KeyView> {
    let path = PathBuf::from(path);
    let private_key = std::fs::read_to_string(&path)
        .map_err(|e| file_error("cannotReadFile", "read", &path, e))?;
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
            save_passphrase: save_passphrase.unwrap_or(true),
            file: keep_in_file
                .unwrap_or(false)
                .then(|| path.display().to_string()),
        })
        .map_err(message)
}

/// Generates a key pair: Ed25519 unless asked for RSA 4096, encrypted with
/// the passphrase when there is one, which the vault keeps unless
/// `save_passphrase` is false. Making an RSA key takes a moment, so this runs
/// off the main thread like every async command.
#[tauri::command(async)]
pub fn key_generate(
    state: State<'_, AppState>,
    name: String,
    kind: Option<KeyKind>,
    passphrase: Option<String>,
    save_passphrase: Option<bool>,
) -> Cmd<KeyView> {
    core(&state)?
        .vault
        .new_key(KeyGenerate {
            name,
            kind: kind.unwrap_or_default(),
            passphrase,
            save_passphrase: save_passphrase.unwrap_or(true),
        })
        .map_err(message)
}

#[tauri::command(async)]
pub fn key_rename(state: State<'_, AppState>, id: Id, name: String) -> Cmd<KeyView> {
    core(&state)?.vault.rename_key(id, name).map_err(message)
}

#[tauri::command(async)]
pub fn key_delete(state: State<'_, AppState>, id: Id) -> Cmd<()> {
    core(&state)?.vault.delete_key(id).map_err(message)
}

/// Signs in to the host and adds the key's public half to `authorized_keys`
/// there. Questions about the host key or a password come as prompts.
#[tauri::command]
pub async fn key_install(state: State<'_, AppState>, key_id: Id, host_id: Id) -> Cmd<Installed> {
    core(&state)?
        .install_key(key_id, host_id)
        .await
        .map_err(message)
}

/// Writes a vault key out the way `ssh-keygen` leaves a pair: the private key
/// at `path`, readable by the user alone, and the public key beside it with
/// `.pub` added. The path comes from a save panel, which asked before
/// replacing a file.
#[tauri::command(async)]
pub fn key_export(state: State<'_, AppState>, id: Id, path: String) -> Cmd<()> {
    let key = core(&state)?
        .vault
        .key(id)
        .ok_or_else(|| message(Error::NotFound("key")))?;
    let private_key = key.private_text().map_err(message)?;
    export_pair(&private_key, &key.public_key, &path)
}

/// The two files of a key pair: `path` and `path`.pub, each ending in a line break.
fn export_pair(private_key: &str, public_key: &str, path: &str) -> Cmd<()> {
    let private = PathBuf::from(path);
    let public = PathBuf::from(format!("{path}.pub"));
    let mut private_text = private_key.to_string();
    if !private_text.ends_with('\n') {
        private_text.push('\n');
    }
    write_private(&private, private_text.as_bytes())
        .map_err(|e| file_error("cannotWriteFile", "write", &private, e))?;
    std::fs::write(&public, format!("{}\n", public_key.trim_end()))
        .map_err(|e| file_error("cannotWriteFile", "write", &public, e))?;
    Ok(())
}

/// "cannot read /path: reason", with the reason said in its own words.
fn file_error(
    code: &'static str,
    verb: &str,
    path: &std::path::Path,
    error: std::io::Error,
) -> Described {
    let path = path.display().to_string();
    let reason = error.to_string();
    Error::coded(
        code,
        format!("cannot {verb} {path}: {reason}"),
        [("path", path), ("reason", reason)],
    )
    .because(&Error::Io(error))
    .describe()
}

/// A file only its owner can read, made so before anything is written to it.
fn write_private(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        options.mode(0o600);
        let mut file = options.open(path)?;
        // A file that was there already keeps its old mode through open().
        file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
        file.write_all(bytes)
    }
    #[cfg(not(unix))]
    {
        options.open(path)?.write_all(bytes)
    }
}

#[tauri::command(async)]
pub fn snippet_save(state: State<'_, AppState>, input: SnippetInput) -> Cmd<Snippet> {
    core(&state)?.vault.save_snippet(input).map_err(message)
}

/// Notes that a snippet was just started, on these hosts or (with none) in a
/// local terminal.
#[tauri::command(async)]
pub fn snippet_ran(state: State<'_, AppState>, id: Id, host_ids: Vec<Id>) -> Cmd<Snippet> {
    core(&state)?
        .vault
        .record_snippet_run(id, host_ids)
        .map_err(message)
}

#[tauri::command(async)]
pub fn snippet_ran_with_parameters(
    state: State<'_, AppState>,
    id: Id,
    host_ids: Vec<Id>,
    values: sshterm_core::snippets::Values,
) -> Cmd<Snippet> {
    core(&state)?
        .vault
        .record_snippet_parameters(id, host_ids, Some(values))
        .map_err(message)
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
pub fn ssh_config_import(
    state: State<'_, AppState>,
    choice: Option<ImportChoice>,
) -> Cmd<ImportReport> {
    let config = ssh_config_path(&state)?;
    let vault = &core(&state)?.vault;
    match choice {
        Some(choice) => {
            ssh_config::import_chosen(vault, &config, &state.home, &local_user(), &choice)
        }
        None => ssh_config::import(vault, &config, &state.home, &local_user()),
    }
    .map_err(message)
}

/// What importing `~/.ssh/config` would do with each of its entries.
#[tauri::command(async)]
pub fn ssh_config_preview(state: State<'_, AppState>) -> Cmd<Vec<ImportCandidate>> {
    let config = ssh_config_path(&state)?;
    ssh_config::preview(&core(&state)?.vault, &config, &state.home, &local_user()).map_err(message)
}

fn ssh_config_path(state: &State<'_, AppState>) -> Cmd<PathBuf> {
    let config = state.home.join(".ssh").join("config");
    if config.is_file() {
        Ok(config)
    } else {
        let path = config.display().to_string();
        Err(Error::coded(
            "sshConfigMissing",
            format!("{path} does not exist"),
            [("path", path)],
        )
        .describe())
    }
}

/// What importing `~/.ssh/known_hosts` would do with each of its entries.
#[tauri::command(async)]
pub fn known_hosts_preview(state: State<'_, AppState>) -> Cmd<Vec<KnownHostCandidate>> {
    known_hosts_import::preview(&core(&state)?.vault, &known_hosts_path(&state)).map_err(message)
}

/// Adds the picked keys of `~/.ssh/known_hosts` to the vault; the file is only read.
#[tauri::command(async)]
pub fn known_hosts_import(
    state: State<'_, AppState>,
    picks: Vec<KnownHostPick>,
) -> Cmd<KnownHostsReport> {
    known_hosts_import::import(&core(&state)?.vault, &known_hosts_path(&state), &picks)
        .map_err(message)
}

fn known_hosts_path(state: &State<'_, AppState>) -> PathBuf {
    state.home.join(".ssh").join("known_hosts")
}

/// The user a config entry without `User` signs in as, as OpenSSH would.
fn local_user() -> String {
    std::env::var("USER")
        .or_else(|_| std::env::var("USERNAME"))
        .unwrap_or_else(|_| "root".into())
}

// ---- vault lock and backup -------------------------------------------------

#[tauri::command]
pub fn vault_lock_status(state: State<'_, AppState>) -> Cmd<VaultLock> {
    Ok(lock::describe(&*core(&state)?))
}

#[tauri::command(async)]
pub fn vault_lock(app: AppHandle, state: State<'_, AppState>) -> Cmd<VaultLock> {
    lock::lock(&app, &*core(&state)?, LockEvent::Manual)
}

/// On macOS the system asks for Touch ID or the account password, on a
/// phone for Face ID, Touch ID, a fingerprint or the passcode, and this
/// returns once it is answered; elsewhere `password` is the vault's own.
#[tauri::command(async)]
pub fn vault_unlock(
    app: AppHandle,
    state: State<'_, AppState>,
    password: Option<String>,
) -> Cmd<VaultLock> {
    lock::unlock(&app, &*core(&state)?, &state.lock, password)
}

/// A window was used: the time without use starts again.
#[tauri::command]
pub fn vault_touch(state: State<'_, AppState>) {
    state.lock.used();
}

/// Sets the vault's own unlock password, or with `null` removes it.
#[tauri::command(async)]
pub fn vault_unlock_password(
    app: AppHandle,
    state: State<'_, AppState>,
    password: Option<String>,
) -> Cmd<VaultLock> {
    lock::set_password(&app, &*core(&state)?, password)
}

/// Writes everything in the vault to `path`, encrypted with `password`. The
/// path comes from a save panel, which asked before replacing a file.
#[tauri::command(async)]
pub fn vault_export(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    password: String,
) -> Cmd<()> {
    let core = core(&state)?;
    // Refused before the owner is asked: a short password is the user's to fix first.
    sshterm_core::vault::password::require_export_password(&password).map_err(message)?;
    lock::confirm_owner(&app, &core, "exportReason")?;
    let sealed = core.vault.export(&password).map_err(message)?;
    let path = PathBuf::from(path);
    write_private(&path, &sealed).map_err(|e| file_error("cannotWriteFile", "write", &path, e))
}

/// Adds what an export at `path` holds to the vault.
#[tauri::command(async)]
pub fn vault_import(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    password: String,
) -> Cmd<ImportSummary> {
    let path = PathBuf::from(path);
    let file = read_export(&path)?;
    let core = core(&state)?;
    let summary = core.vault.import(&file, &password).map_err(message)?;
    let _ = app.emit("vault-changed", ());
    #[cfg(desktop)]
    crate::tray::refresh(&app);
    Ok(summary)
}

/// An export is small; a file that is not one is not read whole to find out.
fn read_export(path: &std::path::Path) -> Cmd<Vec<u8>> {
    use std::io::Read;
    const MAX: u64 = 64 * 1024 * 1024;
    let cannot = |e| file_error("cannotReadFile", "read", path, e);
    let mut file = std::fs::File::open(path).map_err(cannot)?;
    let mut head = [0u8; 8];
    let size = file.metadata().map_err(cannot)?.len();
    let whole_head = match file.read_exact(&mut head) {
        Ok(()) => true,
        Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => false,
        Err(e) => return Err(cannot(e)),
    };
    if !whole_head || &head[..7] != b"ELTIBAK" || size > MAX {
        // The core words it: not an export.
        return Err(message(
            sshterm_core::vault::backup::open("", b"").unwrap_err(),
        ));
    }
    let mut bytes = head.to_vec();
    file.read_to_end(&mut bytes).map_err(cannot)?;
    Ok(bytes)
}

/// Removes every host, key, snippet, rule and known host key. Tunnels stop
/// (their rules are gone); open sessions stay connected.
#[tauri::command(async)]
pub fn vault_erase(app: AppHandle, state: State<'_, AppState>) -> Cmd<()> {
    let core = core(&state)?;
    lock::confirm_owner(&app, &core, "eraseReason")?;
    core.vault.erase().map_err(message)?;
    crate::sync::vault_erased(&app);
    for id in core.forwards.statuses().into_keys() {
        core.forwards.stop(id);
    }
    let _ = app.emit("vault-changed", ());
    #[cfg(desktop)]
    crate::tray::refresh(&app);
    Ok(())
}

// ---- terminals ------------------------------------------------------------

/// Terminal output goes to the frontend as raw bytes (an `ArrayBuffer` in
/// JS), everything else as a small JSON message on the same channel.
fn terminal_sink(channel: Channel<InvokeResponseBody>) -> TerminalSink {
    Arc::new(move |event| {
        let body = match event {
            TerminalEvent::Output(bytes) => InvokeResponseBody::Raw(bytes),
            TerminalEvent::Closed {
                exit_code,
                error,
                without_status,
                signal,
            } => InvokeResponseBody::Json(
                json!({
                    "type": "closed",
                    "exitCode": exit_code,
                    "error": error,
                    "withoutStatus": without_status,
                    "signal": signal,
                })
                .to_string(),
            ),
            TerminalEvent::Note(note) => {
                InvokeResponseBody::Json(json!({ "type": "note", "note": note }).to_string())
            }
            TerminalEvent::Journal(entry) => {
                InvokeResponseBody::Json(json!({ "type": "journal", "entry": entry }).to_string())
            }
            TerminalEvent::Process { program, cwd } => InvokeResponseBody::Json(
                json!({
                    "type": "process",
                    "program": program,
                    "cwd": cwd.map(|cwd| cwd.display().to_string()),
                })
                .to_string(),
            ),
        };
        let _ = channel.send(body);
    })
}

/// Connections being made, by the id the app gave each attempt.
pub(crate) fn attempts() -> &'static Arc<Attempts> {
    static ATTEMPTS: std::sync::OnceLock<Arc<Attempts>> = std::sync::OnceLock::new();
    ATTEMPTS.get_or_init(Arc::default)
}

/// Gives up on a connection that is still being made (`attempt` as given to
/// `terminal_open_ssh` or `sftp_open`): its command returns `cancelled` at
/// once, its questions are withdrawn and its socket is closed.
#[tauri::command]
pub fn connect_cancel(attempt: Uuid) {
    attempts().cancel(attempt);
}

/// The steps of connecting, and later how quickly the server answers, go to
/// the terminal's channel as JSON beside its output (`{"type": "steps", …}`).
fn terminal_progress(channel: Channel<InvokeResponseBody>) -> Arc<Progress> {
    Progress::new(
        StepKind::Shell,
        Arc::new(move |event| {
            if let Ok(json) = serde_json::to_string(&event) {
                let _ = channel.send(InvokeResponseBody::Json(json));
            }
        }),
    )
}

/// `record_folder`: record the terminal from its first byte to an
/// asciinema file there. `session`: the tmux or screen session to attach
/// to, on a host with one (`None`: the default one).
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn terminal_open_ssh(
    state: State<'_, AppState>,
    host_id: Id,
    cols: u16,
    rows: u16,
    events: Channel<InvokeResponseBody>,
    attempt: Option<Uuid>,
    record_folder: Option<PathBuf>,
    session: Option<String>,
) -> Cmd<TerminalId> {
    let core = core(&state)?;
    let progress = terminal_progress(events.clone());
    let _attempt = attempt.map(|id| attempts().begin(id, &progress));
    let ctx = core.ssh().with_progress(progress.clone());
    let host = core
        .vault
        .host(host_id)
        .ok_or_else(|| message(Error::NotFound("host")))?;
    if host.transport != sshterm_core::transport::Transport::Ssh {
        let opening = core.terminals.open_plain(
            &host,
            TerminalSize { cols, rows },
            terminal_sink(events),
            record_folder,
        );
        return progress
            .watch_or(opening, |id| core.terminals.close(id))
            .await
            .map_err(message);
    }
    let integrate = core.settings.get().terminal.shell_integration;
    let opening = core.terminals.open_ssh_session(
        &ctx,
        host_id,
        TerminalSize { cols, rows },
        terminal_sink(events),
        integrate,
        session,
        record_folder,
    );
    let terminals = core.terminals.clone();
    progress
        .watch_or(opening, |id| terminals.close(id))
        .await
        .map_err(message)
}

/// Opens a terminal on a direct SSH target that has no vault host record.
#[tauri::command]
pub async fn terminal_open_quick_ssh(
    state: State<'_, AppState>,
    target: sshterm_core::model::QuickSshTarget,
    cols: u16,
    rows: u16,
    events: Channel<InvokeResponseBody>,
    attempt: Uuid,
) -> Cmd<TerminalId> {
    let core = core(&state)?;
    let progress = terminal_progress(events.clone());
    let _attempt = attempts().begin(attempt, &progress);
    let ctx = core.ssh().with_progress(progress.clone());
    let terminals = core.terminals.clone();
    let key_id = core.settings.get().new_host.key_id;
    let opening = terminals.open_quick_ssh(
        &ctx,
        &target,
        key_id,
        TerminalSize { cols, rows },
        terminal_sink(events),
    );
    progress
        .watch_or(opening, |id| terminals.close(id))
        .await
        .map_err(message)
}

/// The tmux or screen sessions on a host (Host › Persistent session), for
/// the inspector.
#[tauri::command]
pub async fn persistent_sessions(
    state: State<'_, AppState>,
    host_id: Id,
) -> Cmd<Vec<sshterm_core::terminal::persistent::RemoteSession>> {
    core(&state)?
        .persistent_sessions(host_id)
        .await
        .map_err(message)
}

/// Whether the clients of Mosh and Eternal Terminal are on this computer,
/// for what the host editor says under the choice.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistentTools {
    mosh: bool,
    et: bool,
    /// Whether this device can run them at all (not a phone).
    supported: bool,
}

#[tauri::command(async)]
pub fn persistent_tools() -> PersistentTools {
    use sshterm_core::terminal::persistent::find_local;
    let supported = cfg!(not(any(target_os = "ios", target_os = "android")));
    let path = std::env::var_os("PATH");
    PersistentTools {
        mosh: supported && find_local("mosh-client", path.clone()).is_some(),
        et: supported && find_local("et", path).is_some(),
        supported,
    }
}

/// Opens a local terminal with a profile (`None`: the one new tabs open).
#[tauri::command]
pub async fn terminal_open_local(
    state: State<'_, AppState>,
    profile: Option<Id>,
    cols: u16,
    rows: u16,
    events: Channel<InvokeResponseBody>,
) -> Cmd<TerminalId> {
    let core = core(&state)?;
    core.open_environment(
        profile,
        &state.home,
        TerminalSize { cols, rows },
        terminal_sink(events),
    )
    .await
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

/// The Git branch the folder `path` on this computer is on, for a local
/// tab's name: read from the repository's `HEAD`, never by running `git`.
#[tauri::command]
pub fn git_head(path: String) -> Option<sshterm_core::git::GitHead> {
    sshterm_core::git::head_cached(std::path::Path::new(&path))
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
    files::list_local(&PathBuf::from(&path)).map_err(|e| {
        Error::coded(
            "atPath",
            format!("{path}: {e}"),
            [("path", path.clone()), ("reason", e.to_string())],
        )
        .because(&e)
        .describe()
    })
}

/// For each of `names`, the entry in the local folder `path` it would land
/// on: the same name, or one that folder's file system takes as the same
/// (other case, other Unicode normal form), found out by asking it.
#[tauri::command(async)]
pub fn local_clashes(path: String, names: Vec<String>) -> Cmd<Vec<Option<FileEntry>>> {
    files::local_clashes(&PathBuf::from(&path), &names).map_err(|e| {
        Error::coded(
            "atPath",
            format!("{path}: {e}"),
            [("path", path.clone()), ("reason", e.to_string())],
        )
        .because(&e)
        .describe()
    })
}

/// The steps of connecting are reported to `progress` as they go.
#[tauri::command]
pub async fn sftp_open(
    state: State<'_, AppState>,
    host_id: Id,
    progress: Channel<ProgressEvent>,
    attempt: Option<Uuid>,
) -> Cmd<SftpOpened> {
    let core = core(&state)?;
    let channel = progress;
    let progress = Progress::new(
        StepKind::Files,
        Arc::new(move |event| {
            let _ = channel.send(event);
        }),
    );
    let _attempt = attempt.map(|id| attempts().begin(id, &progress));
    let ctx = core.ssh().with_progress(progress.clone());
    let sftp = core.sftp.clone();
    progress
        .watch_or(core.sftp.open(&ctx, host_id), move |opened| {
            tauri::async_runtime::spawn(async move { sftp.close(opened.id).await });
        })
        .await
        .map_err(message)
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

/// Sets the read, write and run bits of a file on the server.
#[tauri::command]
pub async fn sftp_chmod(
    state: State<'_, AppState>,
    id: SftpId,
    path: String,
    mode: u32,
) -> Cmd<()> {
    core(&state)?
        .sftp
        .set_permissions(id, &path, mode)
        .await
        .map_err(message)
}

#[tauri::command]
pub async fn sftp_remove(state: State<'_, AppState>, id: SftpId, path: String) -> Cmd<()> {
    core(&state)?.sftp.remove(id, &path).await.map_err(message)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn sftp_upload(
    state: State<'_, AppState>,
    id: SftpId,
    transfer_id: TransferId,
    local_path: String,
    remote_dir: String,
    resume_from: Option<TransferId>,
    progress: Channel<TransferProgress>,
    on_existing: Option<OnExisting>,
) -> Cmd<()> {
    core(&state)?
        .sftp
        .upload_with(
            id,
            transfer_id,
            PathBuf::from(local_path),
            remote_dir,
            resume_from,
            on_existing.unwrap_or_default(),
            progress_sink(progress),
        )
        .await
        .map_err(message)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn sftp_download(
    state: State<'_, AppState>,
    id: SftpId,
    transfer_id: TransferId,
    remote_path: String,
    local_dir: String,
    resume_from: Option<TransferId>,
    progress: Channel<TransferProgress>,
    on_existing: Option<OnExisting>,
    collisions: Option<HashMap<String, Collision>>,
) -> Cmd<()> {
    core(&state)?
        .sftp
        .download_settled(
            id,
            transfer_id,
            remote_path,
            PathBuf::from(local_dir),
            resume_from,
            on_existing.unwrap_or_default(),
            collisions.unwrap_or_default(),
            progress_sink(progress),
        )
        .await
        .map_err(message)
}

/// Files of a download of `remote_paths` into `local_dir` that would land
/// on the same name here as an earlier one of them (README and Readme on a
/// disk that does not tell case apart).
#[tauri::command]
pub async fn sftp_download_clashes(
    state: State<'_, AppState>,
    id: SftpId,
    remote_paths: Vec<String>,
    local_dir: String,
) -> Cmd<Vec<BatchClash>> {
    core(&state)?
        .sftp
        .download_clashes(id, &remote_paths, &PathBuf::from(local_dir))
        .await
        .map_err(message)
}

/// Deletes the `.part` a stopped transfer left behind.
#[tauri::command]
pub async fn sftp_discard(state: State<'_, AppState>, transfer_id: TransferId) -> Cmd<()> {
    core(&state)?
        .sftp
        .discard(transfer_id)
        .await
        .map_err(message)
}

/// Free space for this user on the file system that holds `path`; `None`
/// when the server cannot say (no `statvfs@openssh.com`).
#[tauri::command]
pub async fn sftp_space(state: State<'_, AppState>, id: SftpId, path: String) -> Cmd<Option<u64>> {
    core(&state)?
        .sftp
        .available_space(id, &path)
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

// ---- a snippet run on several hosts --------------------------------------

/// Runs under way, by the id the app gave each.
fn runs() -> &'static Arc<sshterm_core::exec::Runs> {
    static RUNS: std::sync::OnceLock<Arc<sshterm_core::exec::Runs>> = std::sync::OnceLock::new();
    RUNS.get_or_init(Arc::default)
}

/// Runs `command` on every host at once, each over a connection of its own,
/// without a terminal. What happens goes to `events` as it happens, ending
/// with `{"type": "done"}`; the command returns then. `run` names the run
/// for `exec_stop`. Questions of connecting come as sheets, one at a time.
#[tauri::command]
pub async fn exec_run(
    state: State<'_, AppState>,
    run: Uuid,
    host_ids: Vec<Id>,
    command: String,
    events: Channel<sshterm_core::exec::RunEvent>,
) -> Cmd<()> {
    let core = core(&state)?;
    sshterm_core::exec::check_command(&command).map_err(message)?;
    let guard = runs().begin(run);
    let sink: sshterm_core::exec::RunSink = Arc::new(move |event| {
        let _ = events.send(event);
    });
    sshterm_core::exec::run_on_hosts(&core.ssh(), &host_ids, &command, &guard.stop, sink).await;
    Ok(())
}

#[tauri::command]
pub async fn recipe_run(
    state: State<'_, AppState>,
    request: sshterm_core::snippets::RecipeRequest,
    events: Channel<sshterm_core::snippets::RecipeEvent>,
) -> Cmd<()> {
    let core = core(&state)?;
    let guard = runs().begin(request.run_id);
    let sink: sshterm_core::snippets::RecipeSink = Arc::new(move |event| {
        let _ = events.send(event);
    });
    sshterm_core::snippets::run_recipe(&core.ssh(), request, &guard.stop, sink)
        .await
        .map_err(message)
}

/// Stops a run: connections being made are given up on, their questions
/// withdrawn, and commands under way are cut off.
#[tauri::command]
pub fn exec_stop(run: Uuid) {
    runs().stop(run);
}

/// Snap Layouts for the main window, from the Maximize button the page
/// draws on Windows (window_chrome.rs); elsewhere nothing.
#[tauri::command]
pub fn window_snap_layouts(window: WebviewWindow) {
    crate::window_chrome::snap_layouts(&window);
}

/// The system menu of the window that asks (Restore, Move, Size, Minimize,
/// Maximize, Close), at a point of its page in CSS pixels: a right click on
/// the title bar the page draws on Windows, or Alt+Space. Elsewhere nothing.
#[tauri::command]
pub fn window_system_menu(window: WebviewWindow, x: f64, y: f64) {
    crate::window_chrome::system_menu(&window, x, y);
}

// ---- Sync (Settings › Sync; the engine is in sync.rs) ----------------------------

#[tauri::command]
pub fn sync_status(state: State<'_, SyncHandle>) -> Cmd<SyncStatus> {
    Ok(state.engine()?.status())
}

/// Folders of cloud drives found on this device, to offer first.
#[tauri::command]
pub fn sync_cloud_folders() -> Vec<CloudFolder> {
    sshterm_core::sync::transport::cloud_folders()
}

#[tauri::command]
pub async fn sync_inspect(state: State<'_, SyncHandle>, storage: Storage) -> Cmd<Inspection> {
    state
        .engine()?
        .inspect(&storage)
        .await
        .map_err(|e| e.describe())
}

#[tauri::command]
pub async fn sync_start(
    state: State<'_, SyncHandle>,
    storage: Storage,
    name: String,
) -> Cmd<Vec<String>> {
    state
        .engine()?
        .start(storage, &name)
        .await
        .map_err(|e| e.describe())
}

#[tauri::command]
pub async fn sync_join_phrase(
    state: State<'_, SyncHandle>,
    storage: Storage,
    name: String,
    phrase: String,
) -> Cmd<()> {
    state
        .engine()?
        .join_with_phrase(storage, &name, &phrase)
        .await
        .map_err(|e| e.describe())
}

#[tauri::command]
pub async fn sync_pair_begin(
    state: State<'_, SyncHandle>,
    storage: Storage,
    name: String,
) -> Cmd<PairingStart> {
    state
        .engine()?
        .pair_begin(storage, &name)
        .await
        .map_err(|e| e.describe())
}

/// Resolves once the other device says yes; `cancelled` after
/// [`sync_pair_cancel`].
#[tauri::command]
pub async fn sync_pair_wait(state: State<'_, SyncHandle>) -> Cmd<()> {
    state.engine()?.pair_wait().await.map_err(|e| e.describe())
}

#[tauri::command]
pub async fn sync_pair_cancel(state: State<'_, SyncHandle>) -> Cmd<()> {
    state.engine()?.pair_cancel().await;
    Ok(())
}

#[tauri::command]
pub async fn sync_pair_lookup(state: State<'_, SyncHandle>, code: String) -> Cmd<PairingAsk> {
    state
        .engine()?
        .pair_lookup(&code)
        .await
        .map_err(|e| e.describe())
}

/// The vault's passwords and keys go to the new device: whoever says yes
/// proves they own this one first, as for an export.
#[tauri::command]
pub async fn sync_pair_approve(
    app: AppHandle,
    state: State<'_, AppState>,
    sync: State<'_, SyncHandle>,
) -> Cmd<()> {
    let core = core(&state)?;
    let engine = sync.engine()?;
    let confirm = {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            lock::confirm_owner(&app, &core, "syncApproveReason")
        })
    };
    confirm
        .await
        .map_err(|e| Described::plain(e.to_string()))??;
    engine.pair_approve().await.map_err(|e| e.describe())
}

#[tauri::command]
pub async fn sync_now(state: State<'_, SyncHandle>) -> Cmd<SyncStatus> {
    Ok(state.engine()?.sync_now().await)
}

#[tauri::command]
pub async fn sync_rename(state: State<'_, SyncHandle>, name: String) -> Cmd<SyncStatus> {
    state
        .engine()?
        .rename_device(&name)
        .await
        .map_err(|e| e.describe())
}

/// Removing a device changes the key everywhere: whoever does it proves
/// they own this one first, as for adding a device.
#[tauri::command]
pub async fn sync_remove_device(
    app: AppHandle,
    state: State<'_, AppState>,
    sync: State<'_, SyncHandle>,
    id: Uuid,
) -> Cmd<SyncStatus> {
    let core = core(&state)?;
    let engine = sync.engine()?;
    let confirm = {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            lock::confirm_owner(&app, &core, "syncRemoveReason")
        })
    };
    confirm
        .await
        .map_err(|e| Described::plain(e.to_string()))??;
    engine.remove_device(id).await.map_err(|e| e.describe())
}

#[tauri::command]
pub async fn sync_new_phrase(
    app: AppHandle,
    state: State<'_, AppState>,
    sync: State<'_, SyncHandle>,
) -> Cmd<Vec<String>> {
    let core = core(&state)?;
    let engine = sync.engine()?;
    let confirm = {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            lock::confirm_owner(&app, &core, "syncPhraseReason")
        })
    };
    confirm
        .await
        .map_err(|e| Described::plain(e.to_string()))??;
    engine.new_recovery_phrase().await.map_err(|e| e.describe())
}

#[tauri::command]
pub async fn sync_clear_conflicts(state: State<'_, SyncHandle>) -> Cmd<SyncStatus> {
    state
        .engine()?
        .clear_conflicts()
        .await
        .map_err(|e| e.describe())
}

#[tauri::command]
pub async fn sync_turn_off(state: State<'_, SyncHandle>) -> Cmd<SyncStatus> {
    state.engine()?.turn_off().await.map_err(|e| e.describe())
}

#[cfg(test)]
mod tests {
    use super::{export_pair, read_export};

    #[test]
    fn only_an_export_is_read_whole() {
        let dir = std::env::temp_dir().join(format!("elti-read-export-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = |name: &str, bytes: &[u8]| {
            let path = dir.join(name);
            std::fs::write(&path, bytes).unwrap();
            path
        };
        let code = |path: &std::path::Path| read_export(path).unwrap_err().code;
        assert_eq!(code(&file("short", b"ELTI")), "backupNotElti");
        assert_eq!(code(&file("empty", b"")), "backupNotElti");
        assert_eq!(code(&file("other", b"{\"hosts\": []}")), "backupNotElti");
        assert_eq!(code(&dir.join("missing")), "cannotReadFile");
        let export = b"ELTIBAK\x01 and the rest of it";
        assert_eq!(read_export(&file("export", export)).unwrap(), export);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn an_exported_pair_is_two_files_and_the_private_one_is_private() {
        let dir = std::env::temp_dir().join(format!("elti-export-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("deploy");
        // A file that was there, readable by anyone, is replaced and closed up.
        std::fs::write(&path, "old").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        }

        let path_text = path.to_str().unwrap();
        export_pair(
            "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----",
            "ssh-ed25519 AAAA deploy",
            path_text,
        )
        .unwrap();

        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n"
        );
        assert_eq!(
            std::fs::read_to_string(dir.join("deploy.pub")).unwrap(),
            "ssh-ed25519 AAAA deploy\n"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[tauri::command(async)]
pub fn client_import_preview(
    state: State<'_, AppState>,
    location: sshterm_core::client_import::Location,
) -> Cmd<sshterm_core::client_import::Preview> {
    sshterm_core::client_import::preview(
        &core(&state)?.vault,
        &location,
        &local_user(),
        &state.home,
    )
    .map_err(message)
}

#[tauri::command(async)]
pub fn client_import_apply(
    state: State<'_, AppState>,
    location: sshterm_core::client_import::Location,
    choice: sshterm_core::client_import::Choice,
) -> Cmd<sshterm_core::client_import::Report> {
    sshterm_core::client_import::apply(
        &core(&state)?.vault,
        &location,
        &local_user(),
        &state.home,
        choice,
    )
    .map_err(message)
}

#[tauri::command(async)]
pub fn known_agent_sockets() -> Vec<String> {
    sshterm_core::ssh::known_agent_sockets()
}

#[tauri::command(async)]
pub fn key_certificate(
    state: State<'_, AppState>,
    id: Id,
    certificate: Option<String>,
) -> Cmd<KeyView> {
    core(&state)?
        .vault
        .certify_key(id, certificate)
        .map_err(message)
}

/// Read a user-picked certificate, not private key material, into the sheet for review.
#[tauri::command(async)]
pub fn read_certificate(path: String) -> Cmd<String> {
    use std::io::Read;
    let path = PathBuf::from(path);
    let invalid = || {
        message(Error::coded(
            "keyCertificate",
            "expected an OpenSSH user certificate",
            [],
        ))
    };
    let cannot = |error| file_error("cannotReadFile", "read", &path, error);
    if !path.metadata().map_err(cannot)?.is_file() {
        return Err(invalid());
    }
    let mut text = String::new();
    std::fs::File::open(&path)
        .map_err(cannot)?
        .take(262145)
        .read_to_string(&mut text)
        .map_err(cannot)?;
    if text.len() > 262144
        || !text
            .split_whitespace()
            .next()
            .is_some_and(|algorithm| algorithm.ends_with("-cert-v01@openssh.com"))
    {
        return Err(invalid());
    }
    Ok(text)
}

#[tauri::command]
pub async fn host_monitor(
    state: State<'_, AppState>,
    id: Id,
) -> Cmd<Option<sshterm_core::monitor::Sample>> {
    Ok(core(&state)?.monitor_host(id).await)
}

#[tauri::command(async)]
pub fn cast_start(
    state: State<'_, AppState>,
    id: Id,
    folder: PathBuf,
    size: TerminalSize,
    input: bool,
) -> Cmd<()> {
    core(&state)?
        .terminals
        .start_recording(id, &folder, size, input)
        .map_err(message)
}
#[tauri::command]
pub fn cast_stop(state: State<'_, AppState>, id: Id) -> Cmd<()> {
    core(&state)?.terminals.stop_recording(id);
    Ok(())
}
#[tauri::command]
pub fn cast_active(state: State<'_, AppState>, id: Id) -> Cmd<bool> {
    Ok(core(&state)?.terminals.is_recording(id))
}
#[tauri::command(async)]
pub fn cast_read(path: PathBuf) -> Cmd<sshterm_core::recording::Playback> {
    sshterm_core::recording::read(&path).map_err(message)
}
#[tauri::command(async)]
pub fn cast_export(path: PathBuf, destination: PathBuf) -> Cmd<()> {
    sshterm_core::recording::export(&path, &destination).map_err(message)
}

/// The commands of a terminal's journal, written to `destination` as CSV
/// or JSON by its extension.
#[tauri::command(async)]
pub fn journal_export(entries: Vec<sshterm_core::journal::Entry>, destination: PathBuf) -> Cmd<()> {
    sshterm_core::journal::export(&entries, &destination).map_err(message)
}

#[tauri::command(async)]
pub fn serial_ports() -> Cmd<Vec<String>> {
    #[cfg(any(target_os = "macos", target_os = "linux", windows))]
    {
        sshterm_core::terminal::serial_ports().map_err(message)
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
    {
        Ok(Vec::new())
    }
}
#[tauri::command]
pub fn terminal_break(state: State<'_, AppState>, id: TerminalId) -> Cmd<()> {
    core(&state)?.terminals.send_break(id).map_err(message)
}

/// The native selector is the authority for the path: the renderer cannot
/// point this command at an arbitrary file. Cancellation changes nothing.
#[tauri::command(async)]
pub fn theme_pick(app: AppHandle) -> Cmd<Option<serde_json::Value>> {
    use std::io::Read;
    use tauri_plugin_dialog::DialogExt;
    let Some(file) = app
        .dialog()
        .file()
        .add_filter("Terminal", &["itermcolors", "json", "yaml", "yml"])
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let invalid = || {
        message(Error::coded(
            "themeFile",
            "choose a supported theme file up to 512 KiB",
            [],
        ))
    };
    let path = file.into_path().map_err(|_| invalid())?;
    if !path.is_file() {
        return Err(invalid());
    }
    let mut text = String::new();
    std::fs::File::open(&path)
        .and_then(|f| f.take(524289).read_to_string(&mut text))
        .map_err(|e| file_error("cannotReadFile", "read", &path, e))?;
    if text.len() > 524288 {
        return Err(invalid());
    }
    Ok(Some(
        json!({"name":path.file_name().and_then(|s|s.to_str()),"text":text}),
    ))
}
#[tauri::command(async)]
pub fn theme_export(app: AppHandle, text: String) -> Cmd<()> {
    use tauri_plugin_dialog::DialogExt;
    let invalid = || message(Error::coded("themeFile", "invalid theme file", []));
    if text.len() > 524288 {
        return Err(invalid());
    }
    let Some(file) = app
        .dialog()
        .file()
        .add_filter("JSON", &["json"])
        .set_file_name("theme.json")
        .blocking_save_file()
    else {
        return Ok(());
    };
    let path = file.into_path().map_err(|_| invalid())?;
    std::fs::write(&path, text).map_err(|e| file_error("cannotWriteFile", "write", &path, e))
}

// ---- Kubernetes -----------------------------------------------------------

#[tauri::command]
pub async fn kube_contexts(state: State<'_, AppState>) -> Cmd<serde_json::Value> {
    core(&state)?.vault.ensure_unlocked()?;
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let list = sshterm_core::kubernetes::contexts().await?;
        Ok(serde_json::to_value(list).map_err(Error::from)?)
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    Err(sshterm_core::kubernetes::unsupported().describe())
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn kube_event(events: &Channel<InvokeResponseBody>, event: impl Serialize) {
    if let Ok(json) = serde_json::to_string(&event) {
        let _ = events.send(InvokeResponseBody::Json(json));
    }
}

#[tauri::command]
pub async fn kube_watch(
    state: State<'_, AppState>,
    context: String,
    namespace: String,
    attempt: Id,
    events: Channel<InvokeResponseBody>,
) -> Cmd<()> {
    core(&state)?.vault.ensure_unlocked()?;
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let progress = Progress::new(StepKind::Shell, Arc::new(|_| {}));
        let _attempt = attempts().begin(attempt, &progress);
        Ok(progress
            .watch(sshterm_core::kubernetes::watch(
                &context,
                &namespace,
                |event| kube_event(&events, event),
            ))
            .await?)
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = (context, namespace, attempt, events);
        Err(sshterm_core::kubernetes::unsupported().describe())
    }
}

#[tauri::command]
pub async fn kube_logs(
    state: State<'_, AppState>,
    target: sshterm_core::kubernetes::PodTarget,
    previous: bool,
    attempt: Id,
    events: Channel<InvokeResponseBody>,
) -> Cmd<()> {
    core(&state)?.vault.ensure_unlocked()?;
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let progress = Progress::new(StepKind::Shell, Arc::new(|_| {}));
        let _attempt = attempts().begin(attempt, &progress);
        Ok(progress
            .watch(sshterm_core::kubernetes::logs(
                &target,
                previous,
                |event| match event {
                    sshterm_core::kubernetes::LogEvent::Ready => {
                        kube_event(&events, json!({"type": "ready"}))
                    }
                    sshterm_core::kubernetes::LogEvent::Output { bytes } => {
                        let _ = events.send(InvokeResponseBody::Raw(bytes));
                    }
                },
            ))
            .await?)
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = (target, previous, attempt, events);
        Err(sshterm_core::kubernetes::unsupported().describe())
    }
}

#[tauri::command]
pub async fn terminal_open_kube(
    state: State<'_, AppState>,
    target: sshterm_core::kubernetes::PodTarget,
    cols: u16,
    rows: u16,
    events: Channel<InvokeResponseBody>,
    attempt: Id,
) -> Cmd<TerminalId> {
    let core = core(&state)?;
    core.vault.ensure_unlocked()?;
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let progress = Progress::new(StepKind::Shell, Arc::new(|_| {}));
        let _attempt = attempts().begin(attempt, &progress);
        let manager = core.terminals.clone();
        let size = TerminalSize { cols, rows };
        Ok(progress
            .watch_or(
                manager.open_kubernetes(&target, size, terminal_sink(events)),
                |id| manager.close(id),
            )
            .await?)
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let _ = (target, cols, rows, events, attempt);
        Err(sshterm_core::kubernetes::unsupported().describe())
    }
}
