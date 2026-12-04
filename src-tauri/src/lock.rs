//! Locking and unlocking the vault from the app: by hand (Lock Now, ⌃⌘L),
//! when the Mac sleeps or its screen locks, and after the set time without
//! use; unlocking with Touch ID or the Mac account password on macOS, and
//! with the vault's own password elsewhere.
//!
//! Every change is told to all windows as a `vault-lock` event carrying a
//! [`VaultLock`].

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, SystemTime};

use serde::Serialize;
use sshterm_core::error::Described;
use sshterm_core::vault::lock::{AutoLock, LockEvent, LockStatus};
use sshterm_core::{Core, Error};
use tauri::{AppHandle, Emitter, Manager};

use crate::AppState;

/// How often the time without use and sleeps are looked at.
const TICK: Duration = Duration::from_secs(5);

/// What the app keeps about locking besides the vault's own state.
pub struct Keeper {
    watch: Mutex<AutoLock>,
    /// A system dialog is up: a second Unlock does not open another.
    unlocking: AtomicBool,
}

impl Default for Keeper {
    fn default() -> Self {
        Self {
            watch: Mutex::new(AutoLock::new(Instant::now(), SystemTime::now())),
            unlocking: AtomicBool::new(false),
        }
    }
}

impl Keeper {
    /// Someone used a window.
    pub fn used(&self) {
        self.watch.lock().unwrap_or_else(|e| e.into_inner()).used();
    }
}

/// The vault's lock as the windows see it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultLock {
    #[serde(flatten)]
    pub status: LockStatus,
    /// "system": the system asks who it is (macOS: Touch ID, the account
    /// password). "password": the vault's own password.
    pub unlock_with: &'static str,
    /// The Mac has Touch ID ready.
    pub touch_id: bool,
    /// The vault has a password of its own (where it unlocks with one).
    pub password_set: bool,
    /// Whether the vault can be locked now: only when there is a way back in.
    pub can_lock: bool,
    /// In a `vault-lock` event: locking closed the sessions and tunnels.
    pub closed_sessions: bool,
}

const UNLOCK_WITH: &str = if cfg!(target_os = "macos") {
    "system"
} else {
    "password"
};

fn touch_id() -> bool {
    #[cfg(target_os = "macos")]
    return crate::mac_auth::touch_id_available();
    #[cfg(not(target_os = "macos"))]
    false
}

/// Whether there is a way to unlock the vault once it is locked.
fn can_unlock(core: &Core) -> bool {
    UNLOCK_WITH == "system" || core.vault.has_unlock_password()
}

pub fn describe(core: &Core) -> VaultLock {
    VaultLock {
        status: core.vault.lock_status(),
        unlock_with: UNLOCK_WITH,
        touch_id: touch_id(),
        password_set: core.vault.has_unlock_password(),
        can_lock: can_unlock(core),
        closed_sessions: false,
    }
}

fn tell(app: &AppHandle, lock: &VaultLock) {
    let _ = app.emit("vault-lock", lock);
    #[cfg(target_os = "macos")]
    crate::tray::refresh(app);
}

/// Locks the vault and says so to every window. Without a way back in (no
/// unlock password where one is needed) it refuses rather than lock the
/// user out. Unless the settings keep them, tunnels stop here and the main
/// window closes its sessions on hearing the event.
pub fn lock(app: &AppHandle, core: &Core, how: LockEvent) -> Result<VaultLock, Described> {
    if !can_unlock(core) {
        return Err(Error::coded(
            "unlockPasswordNotSet",
            "set a password to unlock the vault with first, in Settings, Vault",
            [],
        )
        .describe());
    }
    let was_locked = core.vault.is_locked();
    core.vault.lock(how).map_err(|e| e.describe())?;
    let mut told = describe(core);
    if !was_locked {
        if !core.settings.get().vault.keep_sessions {
            for id in core.forwards.statuses().into_keys() {
                core.forwards.stop(id);
            }
            told.closed_sessions = true;
        }
        tell(app, &told);
    }
    Ok(told)
}

/// Unlocks the vault: on macOS after Touch ID or the account password, which
/// the system asks for (this blocks until it is answered); elsewhere with
/// the vault's own `password`.
pub fn unlock(
    app: &AppHandle,
    core: &Core,
    keeper: &Keeper,
    password: Option<String>,
) -> Result<VaultLock, Described> {
    if !core.vault.is_locked() {
        return Ok(describe(core));
    }
    if keeper.unlocking.swap(true, Ordering::SeqCst) {
        // A dialog is up already; this click changes nothing.
        return Err(Error::Cancelled.describe());
    }
    let result = prove_and_unlock(core, password);
    keeper.unlocking.store(false, Ordering::SeqCst);
    result.map_err(|e| e.describe())?;
    keeper.used();
    let told = describe(core);
    tell(app, &told);
    Ok(told)
}

/// Asks the person at the Mac to prove it is them, saying why (`reason` is a
/// key under `native.unlock`). Touch ID first when the settings and the Mac
/// allow, then the account password.
#[cfg(target_os = "macos")]
fn ask_owner(core: &Core, reason: &str) -> Result<LockEvent, Error> {
    use crate::mac_auth::{self, Proof, Refusal};
    let reason = crate::i18n::t(&format!("native.unlock.{reason}"), &[]);
    let use_password = crate::i18n::t("native.unlock.usePassword", &[]);
    let touch_id = core.settings.get().vault.touch_id;
    match mac_auth::authenticate(&reason, &use_password, touch_id) {
        Ok(Proof::TouchId) => Ok(LockEvent::TouchId),
        Ok(Proof::Password) => Ok(LockEvent::Password),
        Err(Refusal::Cancelled) => Err(Error::Cancelled),
        Err(Refusal::NoPassword) => Err(Error::coded(
            "unlockNoAccountPassword",
            "this Mac account has no password, so the vault cannot ask for one",
            [],
        )),
        Err(Refusal::Failed(code, words)) => Err(Error::coded(
            "unlockFailed",
            format!("the vault could not be unlocked: {words} ({code})"),
            [("reason", words), ("code", code.to_string())],
        )),
    }
}

#[cfg(target_os = "macos")]
fn prove_and_unlock(core: &Core, _password: Option<String>) -> Result<LockStatus, Error> {
    let how = ask_owner(core, "reason")?;
    core.vault.unlock(how)
}

/// Before the secrets leave the vault (an export) or the vault is emptied:
/// whoever sits at an unlocked Mac proves it is its owner. Elsewhere the
/// system has no such question, and nothing is asked.
pub fn confirm_owner(core: &Core, reason: &str) -> Result<(), Described> {
    core.vault.ensure_unlocked().map_err(|e| e.describe())?;
    #[cfg(target_os = "macos")]
    ask_owner(core, reason).map_err(|e| e.describe())?;
    #[cfg(not(target_os = "macos"))]
    let _ = reason;
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn prove_and_unlock(core: &Core, password: Option<String>) -> Result<LockStatus, Error> {
    core.vault
        .unlock_with_password(password.as_deref().unwrap_or_default())
}

/// Sets or removes the vault's own unlock password.
pub fn set_password(
    app: &AppHandle,
    core: &Core,
    password: Option<String>,
) -> Result<VaultLock, Described> {
    core.vault
        .set_unlock_password(password.as_deref())
        .map_err(|e| e.describe())?;
    let told = describe(core);
    tell(app, &told);
    Ok(told)
}

#[cfg(target_os = "macos")]
fn running_core(app: &AppHandle) -> Option<std::sync::Arc<Core>> {
    app.try_state::<AppState>()?.core.as_ref().ok().cloned()
}

/// Locks by hand, from the menu bar.
#[cfg(target_os = "macos")]
pub fn lock_now(app: &AppHandle) {
    if let Some(core) = running_core(app)
        && let Err(e) = lock(app, &core, LockEvent::Manual)
    {
        log::warn!("the vault was not locked: {e}");
    }
}

/// The Mac is going to sleep, or its screen locked.
#[cfg(target_os = "macos")]
pub fn on_sleep(app: &AppHandle) {
    let Some(core) = running_core(app) else {
        return;
    };
    if core.settings.get().vault.lock_on_sleep && !core.vault.is_locked() && can_unlock(&core) {
        let _ = lock(app, &core, LockEvent::Sleep);
    }
}

/// Starts watching for the time without use and for sleeps (on every
/// platform, by the clocks; macOS also tells of sleep and screen lock).
pub fn watch(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let handle = app.clone();
        crate::mac_auth::on_sleep_or_screen_lock(move || on_sleep(&handle));
    }
    let app = app.clone();
    let spawned = std::thread::Builder::new()
        .name("vault-autolock".into())
        .spawn(move || {
            loop {
                std::thread::sleep(TICK);
                let Some(state) = app.try_state::<AppState>() else {
                    continue;
                };
                let Ok(core) = state.core.clone() else {
                    return;
                };
                let settings = core.settings.get().vault;
                let due = state
                    .lock
                    .watch
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .check(Instant::now(), SystemTime::now(), &settings);
                if let Some(how) = due
                    && !core.vault.is_locked()
                    && can_unlock(&core)
                {
                    let _ = lock(&app, &core, how);
                }
            }
        });
    if let Err(e) = spawned {
        log::error!("the vault will not lock by itself: {e}");
    }
}
