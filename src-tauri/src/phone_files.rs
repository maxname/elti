//! The phone's local side of SFTP. Downloads stay in a private folder, and
//! a picker can import or export a document without exposing the vault.

use sshterm_core::error::Described;
use tauri::AppHandle;

#[cfg(any(mobile, test))]
fn valid_name(name: &str) -> bool {
    !name.contains(['\\', '\0']) && std::path::Path::new(name).file_name() == Some(name.as_ref())
}

#[cfg(mobile)]
mod native {
    use std::fs::{self, OpenOptions};
    use std::path::PathBuf;
    use tauri::Manager;
    use tauri_plugin_dialog::{DialogExt, FileAccessMode, FilePath, PickerMode};
    use tauri_plugin_fs::FsExt;
    use uuid::Uuid;

    use super::*;

    pub fn folder(app: &AppHandle) -> Result<PathBuf, Described> {
        let root = app
            .path()
            .app_data_dir()
            .map_err(failed)?
            .join("sftp-files");
        fs::create_dir_all(&root).map_err(failed)?;
        Ok(root)
    }

    fn staging(app: &AppHandle, tab: Uuid) -> Result<PathBuf, Described> {
        Ok(app
            .path()
            .app_cache_dir()
            .map_err(failed)?
            .join("sftp-uploads")
            .join(tab.to_string()))
    }

    fn name(path: &FilePath) -> Result<String, Described> {
        #[cfg(target_os = "android")]
        if let FilePath::Url(url) = path
            && url.scheme() == "content"
        {
            return crate::mobile::android::document_name(url.as_str()).map_err(failed);
        }
        path.clone()
            .into_path()
            .ok()
            .and_then(|path| path.file_name()?.to_str().map(str::to_owned))
            .ok_or_else(|| failed("the selected document has no name"))
    }

    pub fn import(
        app: &AppHandle,
        tab: Uuid,
    ) -> Result<Vec<sshterm_core::files::FileEntry>, Described> {
        let Some(picks) = app
            .dialog()
            .file()
            .set_picker_mode(PickerMode::Document)
            .set_file_access_mode(FileAccessMode::Scoped)
            .blocking_pick_files()
        else {
            return Ok(Vec::new());
        };
        let batch = staging(app, tab)?.join(Uuid::new_v4().to_string());
        let result = picks
            .into_iter()
            .map(|path| {
                let name = name(&path)?;
                if !valid_name(&name) {
                    return Err(failed("the selected document has an invalid name"));
                }
                let dir = batch.join(Uuid::new_v4().to_string());
                fs::create_dir_all(&dir).map_err(failed)?;
                let result = (|| {
                    let mut options = tauri_plugin_fs::OpenOptions::new();
                    options.read(true);
                    let mut source = app.fs().open(path.clone(), options).map_err(failed)?;
                    let mut target = OpenOptions::new()
                        .create_new(true)
                        .write(true)
                        .open(dir.join(name))
                        .map_err(failed)?;
                    std::io::copy(&mut source, &mut target).map_err(failed)?;
                    sshterm_core::files::list_local(&dir)
                        .map_err(|error| error.describe())?
                        .pop()
                        .ok_or_else(|| failed("the copy could not be opened"))
                })();
                #[cfg(target_os = "ios")]
                let _ = app.fs().stop_accessing_security_scoped_resource(path);
                result
            })
            .collect::<Result<Vec<_>, _>>();
        if result.as_ref().is_err() {
            let _ = fs::remove_dir_all(batch);
        }
        result
    }

    pub fn cleanup(app: &AppHandle, tab: Uuid) {
        if let Ok(path) = staging(app, tab) {
            let _ = fs::remove_dir_all(path);
        }
    }

    pub fn export(app: &AppHandle, path: String) -> Result<(), Described> {
        let root = folder(app)?.canonicalize().map_err(failed)?;
        let file = PathBuf::from(path).canonicalize().map_err(failed)?;
        if !file.starts_with(&root) || !file.is_file() {
            return Err(failed("choose a file from Elti’s downloads"));
        }
        #[cfg(target_os = "android")]
        {
            let Some(name) = file.file_name().and_then(|name| name.to_str()) else {
                return Err(failed("the file has no name"));
            };
            let Some(target) = app.dialog().file().set_file_name(name).blocking_save_file() else {
                return Ok(());
            };
            let mut options = tauri_plugin_fs::OpenOptions::new();
            options.write(true).truncate(true).create(true);
            let mut out = app.fs().open(target, options).map_err(failed)?;
            let mut input = fs::File::open(file).map_err(failed)?;
            std::io::copy(&mut input, &mut out).map_err(failed)?;
            Ok(())
        }
        #[cfg(target_os = "ios")]
        return export_ios(app, file);
    }

    /// `bytes` to a document the user names with the system's dialog,
    /// offered as `name`: Android's save dialog, which gives back a
    /// content URI only the fs plugin can write; on iOS, a file of Elti's
    /// cache handed to the document picker as a copy. False when the dialog
    /// was cancelled (Android; iOS says nothing back).
    pub fn save(app: &AppHandle, name: &str, bytes: &[u8]) -> Result<bool, Described> {
        if !valid_name(name) {
            return Err(failed("the document has an invalid name"));
        }
        #[cfg(target_os = "android")]
        {
            let Some(target) = app.dialog().file().set_file_name(name).blocking_save_file() else {
                return Ok(false);
            };
            let mut options = tauri_plugin_fs::OpenOptions::new();
            options.write(true).truncate(true).create(true);
            let mut out = app.fs().open(target, options).map_err(failed)?;
            std::io::Write::write_all(&mut out, bytes).map_err(failed)?;
            Ok(true)
        }
        #[cfg(target_os = "ios")]
        {
            let dir = app
                .path()
                .app_cache_dir()
                .map_err(failed)?
                .join("exports")
                .join(Uuid::new_v4().to_string());
            fs::create_dir_all(&dir).map_err(failed)?;
            let file = dir.join(name);
            fs::write(&file, bytes).map_err(failed)?;
            export_ios(app, file)?;
            Ok(true)
        }
    }

    #[cfg(target_os = "ios")]
    fn export_ios(app: &AppHandle, file: PathBuf) -> Result<(), Described> {
        use objc2::MainThreadMarker;
        use objc2_foundation::{NSArray, NSString, NSURL};
        use objc2_ui_kit::{UIDocumentPickerViewController, UIViewController};

        let window = app
            .get_webview_window(crate::window_chrome::MAIN)
            .ok_or_else(|| failed("the main window is closed"))?;
        window
            .with_webview(move |webview| {
                let Some(main) = MainThreadMarker::new() else {
                    return;
                };
                // SAFETY: Tauri provides its live UIViewController to this callback on the main thread.
                let Some(controller) = (unsafe {
                    webview
                        .view_controller()
                        .cast::<UIViewController>()
                        .as_ref()
                }) else {
                    return;
                };
                let url = NSURL::fileURLWithPath(&NSString::from_str(&file.to_string_lossy()));
                let urls = NSArray::from_slice(&[&*url]);
                let picker = UIDocumentPickerViewController::initForExportingURLs_asCopy(
                    main.alloc(),
                    &urls,
                    true,
                );
                controller.presentViewController_animated_completion(&picker, true, None);
            })
            .map_err(failed)
    }

    fn failed(error: impl std::fmt::Display) -> Described {
        sshterm_core::Error::coded(
            "phoneFileAccess",
            "Could not access a phone file",
            [("reason", error.to_string())],
        )
        .describe()
    }
}

#[cfg(desktop)]
fn unsupported() -> Described {
    sshterm_core::Error::Unsupported("Phone files").describe()
}

#[tauri::command(async)]
pub fn phone_files_root(app: AppHandle) -> Result<String, Described> {
    #[cfg(mobile)]
    return native::folder(&app).map(|path| path.to_string_lossy().into_owned());
    #[cfg(desktop)]
    {
        let _ = app;
        Err(unsupported())
    }
}

#[tauri::command(async)]
pub fn phone_files_import(
    app: AppHandle,
    tab: uuid::Uuid,
) -> Result<Vec<sshterm_core::files::FileEntry>, Described> {
    #[cfg(mobile)]
    return native::import(&app, tab);
    #[cfg(desktop)]
    {
        let _ = (app, tab);
        Err(unsupported())
    }
}

#[tauri::command(async)]
pub fn phone_files_export(app: AppHandle, path: String) -> Result<(), Described> {
    #[cfg(mobile)]
    return native::export(&app, path);
    #[cfg(desktop)]
    {
        let _ = (app, path);
        Err(unsupported())
    }
}

/// The journal's commands (a session's, as its Journal page shows them) to a
/// document on the phone, CSV or JSON as `name` ends: the system's save
/// dialog chooses where. False when it was cancelled.
#[tauri::command(async)]
pub fn phone_journal_export(
    app: AppHandle,
    entries: Vec<sshterm_core::journal::Entry>,
    name: String,
) -> Result<bool, Described> {
    let bytes = sshterm_core::journal::render(&entries, std::path::Path::new(&name))
        .map_err(|error| error.describe())?;
    #[cfg(mobile)]
    return native::save(&app, &name, &bytes);
    #[cfg(desktop)]
    {
        let _ = (app, bytes);
        Err(unsupported())
    }
}

#[tauri::command(async)]
pub fn phone_files_cleanup(app: AppHandle, tab: uuid::Uuid) {
    #[cfg(mobile)]
    native::cleanup(&app, tab);
    #[cfg(desktop)]
    let _ = (app, tab);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_picker_name_is_a_single_file_name() {
        for name in ["docs.pdf", "日本語.txt", ".env"] {
            assert!(valid_name(name));
        }
        for name in [
            "",
            ".",
            "..",
            "dir/file",
            "dir\\file",
            "/file",
            "file/",
            "file\0",
        ] {
            assert!(!valid_name(name));
        }
    }
}
