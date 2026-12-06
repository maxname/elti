//! The system's Back on a phone with nothing left to go back from (the page
//! decides, src/lib/back.ts): on Android, Elti goes to the background as the
//! system's own Back does from an app's first screen since Android 12,
//! rather than closing and taking its sessions and tunnels with it.

use sshterm_core::error::Described;

#[tauri::command(async)]
pub fn phone_to_background() -> Result<(), Described> {
    #[cfg(target_os = "android")]
    return crate::mobile::android::to_background().map_err(|reason| {
        sshterm_core::Error::coded(
            "phoneBackground",
            "Could not move Elti to the background",
            [("reason", reason)],
        )
        .describe()
    });
    #[cfg(not(target_os = "android"))]
    Err(sshterm_core::Error::Unsupported("Moving to the background").describe())
}
