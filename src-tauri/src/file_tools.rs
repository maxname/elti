//! Adapters between SFTP working copies and locally installed tools.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use serde::Serialize;
use sshterm_core::error::{Described, Error, Result};
use sshterm_core::model::Id;
use sshterm_core::settings::{FileDiff, FileEditor};
use sshterm_core::sftp::SftpId;
use sshterm_core::sftp::editor::{CompareSource, Comparison, EditAction, EditEvent};
use sshterm_core::ssh::{Progress, StepKind};
use tauri::{AppHandle, State, ipc::Channel};
use tauri_plugin_opener::OpenerExt;
use tokio::process::Command;

use crate::AppState;

type Cmd<T> = Result<T, Described>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Available {
    vs_code: bool,
    zed: bool,
    sublime: bool,
}

#[tauri::command(async)]
pub fn file_tools_available() -> Available {
    Available {
        vs_code: find_tool(Tool::Code).is_some(),
        zed: find_tool(Tool::Zed).is_some(),
        sublime: find_tool(Tool::Sublime).is_some(),
    }
}

#[tauri::command]
pub async fn file_edit_open(
    app: AppHandle,
    state: State<'_, AppState>,
    id: SftpId,
    path: String,
    watch_id: Id,
    events: Channel<EditEvent>,
) -> Cmd<()> {
    let core = state.core.clone()?;
    let settings = core.settings.get().files;
    let editor = settings.editor;
    core.sftp
        .edit_file(
            id,
            path,
            watch_id,
            editor == FileEditor::System,
            move |file| match editor {
                FileEditor::System => app
                    .opener()
                    .open_path(file.to_string_lossy(), None::<String>)
                    .map_err(|error| {
                        Error::coded(
                            "fileToolLaunch",
                            format!("the system editor could not open the file: {error}"),
                            [("reason", error.to_string())],
                        )
                    }),
                FileEditor::VsCode => Tool::Code.launch(&[file.as_os_str().to_owned()]),
                FileEditor::Zed => Tool::Zed.launch(&[file.as_os_str().to_owned()]),
                FileEditor::Sublime => Tool::Sublime.launch(&[file.as_os_str().to_owned()]),
                FileEditor::Custom => custom(&settings.editor_command, &[("{file}", file)]),
            },
            std::sync::Arc::new(move |event| {
                let _ = events.send(event);
            }),
        )
        .await?;
    Ok(())
}

#[tauri::command]
pub async fn file_edit_action(
    state: State<'_, AppState>,
    id: SftpId,
    watch_id: Id,
    action: EditAction,
) -> Cmd<()> {
    let core = state.core.clone()?;
    if matches!(action, EditAction::Retry) {
        core.sftp.retry_edit(&core.ssh(), id, watch_id).await?;
    } else {
        core.sftp.edit_action(id, watch_id, action)?;
    }
    Ok(())
}

#[tauri::command]
pub fn file_edit_stop(state: State<'_, AppState>, id: SftpId, watch_id: Id) -> Cmd<()> {
    state.core.clone()?.sftp.stop_edit(id, watch_id);
    Ok(())
}

#[tauri::command]
pub async fn file_compare(
    state: State<'_, AppState>,
    id: SftpId,
    path: String,
    other: CompareSource,
    attempt: Id,
) -> Cmd<Option<Comparison>> {
    let core = state.core.clone()?;
    let settings = core.settings.get().files;
    let launch =
        (settings.diff != FileDiff::Builtin).then_some(move |left: &Path, right: &Path| {
            if settings.diff == FileDiff::VsCode {
                Tool::Code.launch(&["--diff".into(), left.into(), right.into()])
            } else {
                custom(
                    &settings.diff_command,
                    &[("{left}", left), ("{right}", right)],
                )
            }
        });
    let progress = Progress::new(StepKind::Files, std::sync::Arc::new(|_| {}));
    let _attempt = crate::commands::attempts().begin(attempt, &progress);
    Ok(progress
        .watch(core.sftp.compare_files(id, &path, other, launch))
        .await?)
}

#[derive(Clone, Copy)]
enum Tool {
    Code,
    Zed,
    Sublime,
}

impl Tool {
    fn names(self) -> &'static [&'static str] {
        let windows = cfg!(windows);
        match self {
            Self::Code if windows => &["Code.exe"],
            Self::Zed if windows => &["zed.exe"],
            Self::Sublime if windows => &["subl.exe", "sublime_text.exe"],
            Self::Code => &["code"],
            Self::Zed => &["zed", "zeditor"],
            Self::Sublime => &["subl", "sublime_text"],
        }
    }

    fn launch(self, args: &[OsString]) -> Result<()> {
        let executable = find_tool(self).ok_or_else(tool_missing)?;
        spawn(&executable, args)
    }

    fn installed_paths(self) -> Vec<PathBuf> {
        #[cfg(target_os = "macos")]
        {
            let path = match self {
                Self::Code => "Visual Studio Code.app/Contents/Resources/app/bin/code",
                Self::Zed => "Zed.app/Contents/MacOS/cli",
                Self::Sublime => "Sublime Text.app/Contents/SharedSupport/bin/subl",
            };
            let mut candidates = vec![Path::new("/Applications").join(path)];
            if let Some(home) = std::env::var_os("HOME") {
                candidates.push(Path::new(&home).join("Applications").join(path));
            }
            candidates
        }
        #[cfg(windows)]
        {
            let locations: &[(&str, &str)] = match self {
                Self::Code => &[
                    ("LOCALAPPDATA", r"Programs\Microsoft VS Code\Code.exe"),
                    ("ProgramFiles", r"Microsoft VS Code\Code.exe"),
                ],
                Self::Zed => &[
                    ("LOCALAPPDATA", r"Programs\Zed\zed.exe"),
                    ("LOCALAPPDATA", r"Programs\Zed\Zed.exe"),
                    ("ProgramFiles", r"Zed\zed.exe"),
                ],
                Self::Sublime => &[
                    ("ProgramFiles", r"Sublime Text\subl.exe"),
                    ("ProgramFiles", r"Sublime Text 3\subl.exe"),
                ],
            };
            locations
                .iter()
                .filter_map(|(root, path)| {
                    std::env::var_os(root).map(|base| Path::new(&base).join(path))
                })
                .collect()
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        {
            let names = match self {
                Self::Code => &["/usr/bin/code", "/snap/bin/code"][..],
                Self::Zed => &["/usr/bin/zeditor", "/usr/local/bin/zed"][..],
                Self::Sublime => &["/usr/bin/subl", "/opt/sublime_text/sublime_text"][..],
            };
            let mut candidates: Vec<_> = names.iter().map(PathBuf::from).collect();
            if let Some(home) = std::env::var_os("HOME") {
                candidates.extend(
                    self.names()
                        .iter()
                        .map(|name| Path::new(&home).join(".local/bin").join(name)),
                );
            }
            candidates
        }
    }
}

fn find_tool(tool: Tool) -> Option<PathBuf> {
    tool.names()
        .iter()
        .find_map(|name| executable(Path::new(name)))
        .or_else(|| {
            tool.installed_paths()
                .into_iter()
                .find(|path| runnable(path))
        })
}

fn executable(request: &Path) -> Option<PathBuf> {
    let names = if cfg!(windows) && request.extension().is_none() {
        vec![request.with_extension("exe")]
    } else {
        vec![request.to_owned()]
    };
    if request.components().count() > 1 {
        return names
            .into_iter()
            .find(|path| path.is_absolute() && runnable(path));
    }
    let path_var = std::env::var_os("PATH")?;
    std::env::split_paths(&path_var)
        .filter(|dir| dir.is_absolute())
        .flat_map(|dir| names.iter().map(move |name| dir.join(name)))
        .find(|path| runnable(path))
}

fn runnable(path: &Path) -> bool {
    if cfg!(windows)
        && !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
    {
        return false;
    }
    let Ok(meta) = path.metadata() else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o111 == 0 {
            return false;
        }
    }
    meta.is_file()
}

fn parse_command(command: &str, paths: &[(&str, &Path)]) -> Result<(String, Vec<OsString>)> {
    let mut parts = shlex::split(command).into_iter().flatten();
    let name = parts
        .next()
        .filter(|name| !name.is_empty())
        .ok_or_else(|| {
            Error::coded(
                "fileToolCommand",
                "enter an executable and its arguments",
                [],
            )
        })?;
    let mut used = vec![false; paths.len()];
    let mut args = Vec::new();
    for arg in parts {
        if let Some((index, (_, path))) = paths.iter().enumerate().find(|(_, (key, _))| *key == arg)
        {
            used[index] = true;
            args.push(path.as_os_str().to_owned());
        } else {
            args.push(arg.into());
        }
    }
    args.extend(paths.iter().zip(used).filter_map(|((_, path), used)| {
        if used {
            None
        } else {
            Some(path.as_os_str().to_owned())
        }
    }));
    Ok((name, args))
}

fn custom(command: &str, paths: &[(&str, &Path)]) -> Result<()> {
    let (name, args) = parse_command(command, paths)?;
    let executable = executable(Path::new(&name)).ok_or_else(tool_missing)?;
    spawn(&executable, &args)
}

fn tool_missing() -> Error {
    Error::coded(
        "fileToolMissing",
        "the selected tool could not be found",
        [],
    )
}

fn spawn(executable: &Path, args: &[OsString]) -> Result<()> {
    let mut command = Command::new(executable);
    command
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = command.spawn().map_err(|error| {
        Error::coded(
            "fileToolLaunch",
            format!("the selected tool could not start: {error}"),
            [("reason", error.to_string())],
        )
        .because(&error.into())
    })?;
    tauri::async_runtime::spawn(async move {
        let _ = child.wait().await;
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passes_paths_as_arguments_without_shell_expansion() {
        let left = Path::new("/tmp/a file;$(whoami)");
        let right = Path::new("/tmp/second file");
        let (tool, args) = parse_command(
            r#""/example/My Tool" --compare {right}"#,
            &[("{left}", left), ("{right}", right)],
        )
        .unwrap();
        assert_eq!(tool, "/example/My Tool");
        assert_eq!(
            args,
            [OsString::from("--compare"), right.into(), left.into()]
        );
        assert!(parse_command("'unclosed", &[]).is_err());
    }
}
