//! Locking and unlocking the vault from the app: by hand (Lock Now, ⌃⌘L),
//! when the Mac sleeps or its screen locks, when a phone leaves Elti, and
//! after the set time without use; unlocking with Touch ID or the Mac
//! account password on macOS, with Face ID, Touch ID, a fingerprint or the
//! passcode on a phone, and with the vault's own password elsewhere.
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
    /// password; a phone: Face ID, Touch ID or a fingerprint, the passcode).
    /// "password": the vault's own password.
    pub unlock_with: &'static str,
    /// The Mac has Touch ID ready; a phone, Face ID, Touch ID or a fingerprint.
    pub touch_id: bool,
    /// Which, when `touch_id`: "touchId" (a Mac, an iPhone with a home
    /// button), "faceId", "fingerprint" or "face" (Android). The words a
    /// phone shows depend on it.
    pub biometry: Option<&'static str>,
    /// The vault has a password of its own (where it unlocks with one).
    pub password_set: bool,
    /// Whether the vault can be locked now: only when there is a way back in.
    pub can_lock: bool,
    /// In a `vault-lock` event: locking closed the sessions and tunnels.
    pub closed_sessions: bool,
}

const UNLOCK_WITH: &str = if cfg!(any(target_os = "macos", mobile)) {
    "system"
} else {
    "password"
};

fn touch_id() -> bool {
    #[cfg(target_os = "macos")]
    return crate::mac_auth::touch_id_available();
    #[cfg(mobile)]
    return crate::mobile::biometry();
    #[cfg(not(any(target_os = "macos", mobile)))]
    false
}

/// Which biometry `touch_id` is (see `VaultLock::biometry`).
fn biometry(touch_id: bool) -> Option<&'static str> {
    #[cfg(mobile)]
    return crate::mobile::biometry_kind().filter(|_| touch_id);
    #[cfg(not(mobile))]
    touch_id.then_some("touchId")
}

/// Whether there is a way to unlock the vault once it is locked.
fn can_unlock(core: &Core) -> bool {
    UNLOCK_WITH == "system" || core.vault.has_unlock_password()
}

pub fn describe(core: &Core) -> VaultLock {
    let touch_id = touch_id();
    VaultLock {
        status: core.vault.lock_status(),
        unlock_with: UNLOCK_WITH,
        touch_id,
        biometry: biometry(touch_id),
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
    let result = prove_and_unlock(app, core, password);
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

#[cfg(mobile)]
fn ask_owner(app: &AppHandle, core: &Core, reason: &str) -> Result<LockEvent, Error> {
    crate::mobile::ask_owner(app, core, reason)
}

#[cfg(any(target_os = "macos", mobile))]
fn prove_and_unlock(
    app: &AppHandle,
    core: &Core,
    _password: Option<String>,
) -> Result<LockStatus, Error> {
    #[cfg(target_os = "macos")]
    let how = {
        let _ = app;
        ask_owner(core, "reason")?
    };
    #[cfg(mobile)]
    let how = ask_owner(app, core, "reason")?;
    core.vault.unlock(how)
}

/// Before the secrets leave the vault (an export) or the vault is emptied:
/// whoever holds an unlocked Mac or phone proves it is its owner. Elsewhere
/// the system has no such question, and nothing is asked.
pub fn confirm_owner(app: &AppHandle, core: &Core, reason: &str) -> Result<(), Described> {
    core.vault.ensure_unlocked().map_err(|e| e.describe())?;
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        ask_owner(core, reason).map_err(|e| e.describe())?;
    }
    #[cfg(mobile)]
    ask_owner(app, core, reason).map_err(|e| e.describe())?;
    #[cfg(not(any(target_os = "macos", mobile)))]
    let _ = (app, reason);
    Ok(())
}

#[cfg(not(any(target_os = "macos", mobile)))]
fn prove_and_unlock(
    _app: &AppHandle,
    core: &Core,
    password: Option<String>,
) -> Result<LockStatus, Error> {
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

/// The Mac is going to sleep, or its screen locked; a phone left Elti (the
/// home screen, another app, the screen turned off). The same setting says
/// whether the vault locks: on a phone, leaving Elti is when it stops
/// watching who holds it.
#[cfg(any(target_os = "macos", mobile))]
pub fn on_sleep(app: &AppHandle, core: &Core) {
    if core.settings.get().vault.lock_on_sleep && !core.vault.is_locked() && can_unlock(core) {
        let _ = lock(app, core, LockEvent::Sleep);
    }
}

/// Starts watching for the time without use and for sleeps (on every
/// platform, by the clocks; macOS also tells of sleep and screen lock).
pub fn watch(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let handle = app.clone();
        crate::mac_auth::on_sleep_or_screen_lock(move || {
            if let Some(core) = running_core(&handle) {
                on_sleep(&handle, &core);
            }
        });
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
