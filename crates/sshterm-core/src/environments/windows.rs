//! Shells on Windows: cmd, Windows PowerShell 5, every PowerShell 7, each
//! WSL distribution, Git Bash, MSYS2, Cygwin and the developer prompts of
//! Visual Studio. Paths come from the usual places and the registry; the
//! only programs started are `wsl.exe -l -q` and `vswhere.exe`, both quick
//! and both with a time limit.
//!
//! Everything but the gathering ([`discover`]) is plain functions over what
//! was gathered, so that it is tested on every platform with made-up paths.

#![cfg_attr(not(windows), allow(dead_code))]

use serde::Deserialize;

use super::{Found, Group, WslInfo};
use crate::model::EnvVar;

/// What was gathered: folders from the environment, what the registry says,
/// what `wsl.exe` and `vswhere.exe` printed.
#[derive(Debug, Clone, Default)]
pub(crate) struct Gathered {
    /// `%SystemRoot%`, usually `C:\Windows`.
    pub system_root: String,
    /// `%ProgramFiles%` and `%ProgramFiles(x86)%`.
    pub program_files: String,
    pub program_files_x86: String,
    /// `%LOCALAPPDATA%` and `%USERPROFILE%`.
    pub local_app_data: String,
    pub user_profile: String,
    /// `%SystemDrive%`, usually `C:`.
    pub system_drive: String,
    /// PowerShell 7 installations the registry knows: folder and version.
    pub pwsh_registry: Vec<(String, Option<String>)>,
    /// `PowerShellVersion` of Windows PowerShell (`5.1.26100.1`).
    pub powershell_version: Option<String>,
    /// Where Git for Windows and Cygwin are, by the registry.
    pub git_registry: Option<String>,
    pub cygwin_registry: Option<String>,
    /// The distributions `wsl.exe -l -q` named; `None` when it could not say.
    pub wsl_listed: Option<Vec<String>>,
    /// What the registry knows of WSL distributions.
    pub wsl_registry: Vec<WslRegistered>,
    pub visual_studio: Vec<VsInstance>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct WslRegistered {
    pub name: String,
    pub version: Option<u32>,
    pub default: bool,
}

/// One installation of Visual Studio, as `vswhere -format json` says.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VsInstance {
    pub instance_id: String,
    pub installation_path: String,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub catalog: VsCatalog,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VsCatalog {
    #[serde(default)]
    pub product_line_version: String,
}

/// The installations in what `vswhere -all -format json` printed; none
/// when it is not that.
pub fn parse_vswhere(json: &str) -> Vec<VsInstance> {
    serde_json::from_str::<Vec<VsInstance>>(json.trim_start_matches('\u{feff}'))
        .unwrap_or_default()
        .into_iter()
        .filter(|vs| !vs.installation_path.trim().is_empty() && !vs.instance_id.trim().is_empty())
        .collect()
}

/// The distributions `wsl.exe -l -q` lists. It prints UTF-16 (little-endian,
/// sometimes with a byte-order mark), or UTF-8 where `WSL_UTF8=1` is set,
/// with blank lines and stray NULs; none of that is a name.
pub fn wsl_names(output: &[u8]) -> Vec<String> {
    let text = if looks_utf16(output) {
        let units: Vec<u16> = output
            .as_chunks::<2>()
            .0
            .iter()
            .map(|pair| u16::from_le_bytes(*pair))
            .collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(output).into_owned()
    };
    let mut names: Vec<String> = Vec::new();
    for line in text.lines() {
        let name = line.trim_matches(|c: char| c.is_whitespace() || c == '\0' || c == '\u{feff}');
        if !name.is_empty() && !names.iter().any(|known| known == name) {
            names.push(name.to_owned());
        }
    }
    names
}

fn looks_utf16(bytes: &[u8]) -> bool {
    if bytes.starts_with(&[0xFF, 0xFE]) {
        return true;
    }
    // ASCII names in UTF-16LE: every second byte is zero.
    let odd = bytes.iter().skip(1).step_by(2);
    let total = bytes.len() / 2;
    total > 0 && odd.filter(|&&b| b == 0).count() * 2 >= total
}

/// `a\b`, with one backslash between.
fn join(base: &str, rest: &str) -> String {
    format!(
        "{}\\{}",
        base.trim_end_matches(['\\', '/']),
        rest.trim_start_matches(['\\', '/'])
    )
}

/// Distributions Docker Desktop keeps for itself: nothing to work in.
fn docker_desktop(name: &str) -> bool {
    name.eq_ignore_ascii_case("docker-desktop") || name.eq_ignore_ascii_case("docker-desktop-data")
}

/// A PowerShell 7 folder's version, by its name when the registry has
/// none: `7`, `7-preview`.
fn pwsh_version_of(folder: &str) -> Option<String> {
    let name = folder.trim_end_matches('\\').rsplit('\\').next()?;
    name.chars()
        .next()
        .filter(char::is_ascii_digit)
        .map(|_| name.to_owned())
}

/// What is there, in the order of the list: Windows (PowerShell 7 newest
/// first, Windows PowerShell, cmd), WSL, Visual Studio, then Git Bash,
/// MSYS2 and Cygwin. `exists` says whether a file is there.
pub(crate) fn found(g: &Gathered, exists: &dyn Fn(&str) -> bool) -> Vec<Found> {
    let mut out: Vec<Found> = Vec::new();
    let system32 = join(&g.system_root, "System32");
    let local = |key: String,
                 name: String,
                 program: String,
                 args: Vec<&str>,
                 version: Option<String>,
                 found_by: &str| Found {
        key,
        group: Group::Local,
        group_label: None,
        name,
        program,
        args: args.into_iter().map(str::to_owned).collect(),
        cwd: None,
        env: Vec::new(),
        version,
        found_by: found_by.to_owned(),
        first_choice: false,
        hidden_why: None,
        wsl: None,
    };

    // PowerShell 7: the registry's, then the usual folders, each once.
    let mut pwsh: Vec<(String, Option<String>, &str)> = Vec::new();
    for (folder, version) in &g.pwsh_registry {
        let program = join(folder, "pwsh.exe");
        if exists(&program) && !pwsh.iter().any(|(p, ..)| p.eq_ignore_ascii_case(&program)) {
            pwsh.push((
                program,
                version.clone().or_else(|| pwsh_version_of(folder)),
                "registry",
            ));
        }
    }
    for base in [&g.program_files, &g.program_files_x86] {
        if base.is_empty() {
            continue;
        }
        for folder in ["7", "7-preview", "6"] {
            let folder = join(&join(base, "PowerShell"), folder);
            let program = join(&folder, "pwsh.exe");
            if exists(&program) && !pwsh.iter().any(|(p, ..)| p.eq_ignore_ascii_case(&program)) {
                pwsh.push((program, pwsh_version_of(&folder), "%ProgramFiles%"));
            }
        }
    }
    let dotnet_tool = join(&g.user_profile, r".dotnet\tools\pwsh.exe");
    if !g.user_profile.is_empty()
        && exists(&dotnet_tool)
        && !pwsh
            .iter()
            .any(|(p, ..)| p.eq_ignore_ascii_case(&dotnet_tool))
    {
        pwsh.push((dotnet_tool, None, "dotnet tool"));
    }
    // Newest first: it is what new tabs open.
    pwsh.sort_by_key(|b| std::cmp::Reverse(version_key(b.1.as_deref())));
    let twins = pwsh.len() > 1;
    for (program, version, found_by) in pwsh {
        let short = version.as_deref().map(super::probe::short_version);
        let name = match (&short, twins) {
            (Some(v), _) if v.chars().next().is_some_and(|c| c.is_ascii_digit()) => {
                format!("PowerShell {v}")
            }
            (_, true) => format!("PowerShell ({program})"),
            _ => "PowerShell 7".to_owned(),
        };
        out.push(local(
            format!("pwsh:{program}"),
            name,
            program,
            vec!["-NoLogo"],
            version,
            found_by,
        ));
    }

    let powershell = join(&system32, r"WindowsPowerShell\v1.0\powershell.exe");
    if exists(&powershell) {
        let short = g
            .powershell_version
            .as_deref()
            .map(super::probe::short_version);
        let name = format!("Windows PowerShell {}", short.as_deref().unwrap_or("5.1"));
        out.push(local(
            format!("powershell:{powershell}"),
            name,
            powershell,
            vec!["-NoLogo"],
            g.powershell_version.clone(),
            "%SystemRoot%",
        ));
    }
    let cmd = join(&system32, "cmd.exe");
    if exists(&cmd) {
        out.push(local(
            format!("cmd:{cmd}"),
            "Command Prompt".into(),
            cmd.clone(),
            vec![],
            None,
            "%SystemRoot%",
        ));
    }
    if let Some(first) = out.first_mut() {
        first.first_choice = true;
    }

    // WSL: the names wsl.exe gives, in its order, with what the registry
    // adds; the registry's alone when wsl.exe could not say.
    let wsl = join(&system32, "wsl.exe");
    if exists(&wsl) {
        let names: Vec<String> = match &g.wsl_listed {
            Some(listed) => listed.clone(),
            None => g.wsl_registry.iter().map(|d| d.name.clone()).collect(),
        };
        let found_by = if g.wsl_listed.is_some() {
            "wsl.exe --list"
        } else {
            "registry"
        };
        for name in names {
            let known = g
                .wsl_registry
                .iter()
                .find(|d| d.name.eq_ignore_ascii_case(&name));
            out.push(Found {
                key: format!("wsl:{name}"),
                group: Group::Wsl,
                group_label: None,
                name: name.clone(),
                program: wsl.clone(),
                args: vec!["-d".into(), name.clone(), "--cd".into(), "~".into()],
                cwd: None,
                env: Vec::new(),
                version: None,
                found_by: found_by.into(),
                first_choice: false,
                hidden_why: docker_desktop(&name).then(|| "dockerDesktop".to_owned()),
                wsl: Some(WslInfo {
                    version: known.and_then(|d| d.version),
                    default: known.is_some_and(|d| d.default),
                }),
            });
        }
    }

    // Visual Studio: a Developer PowerShell and a Developer Command Prompt
    // for each installation.
    let shell_for_vs = out
        .iter()
        .find(|f| f.key.starts_with("pwsh:") || f.key.starts_with("powershell:"))
        .map(|f| f.program.clone());
    for vs in &g.visual_studio {
        let tools = join(&vs.installation_path, r"Common7\Tools");
        let label = match vs.catalog.product_line_version.trim() {
            "" if vs.display_name.is_empty() => "Visual Studio".to_owned(),
            "" => vs.display_name.clone(),
            year => format!("Visual Studio {year}"),
        };
        let dev_shell = join(&tools, "Microsoft.VisualStudio.DevShell.dll");
        if let Some(shell) = &shell_for_vs
            && exists(&dev_shell)
        {
            let script = format!(
                "&{{Import-Module '{}'; Enter-VsDevShell {} -SkipAutomaticLocation}}",
                dev_shell.replace('\'', "''"),
                vs.instance_id
            );
            out.push(Found {
                key: format!("vs:{}:powershell", vs.instance_id),
                group: Group::VisualStudio,
                group_label: Some(label.clone()),
                name: "Developer PowerShell".into(),
                program: shell.clone(),
                args: vec![
                    "-NoLogo".into(),
                    "-NoExit".into(),
                    "-Command".into(),
                    script,
                ],
                cwd: None,
                env: Vec::new(),
                version: None,
                found_by: "vswhere".into(),
                first_choice: false,
                hidden_why: None,
                wsl: None,
            });
        }
        let dev_cmd = join(&tools, "VsDevCmd.bat");
        if exists(&dev_cmd) && exists(&cmd) {
            out.push(Found {
                key: format!("vs:{}:cmd", vs.instance_id),
                group: Group::VisualStudio,
                group_label: Some(label),
                name: "Developer Command Prompt".into(),
                program: cmd.clone(),
                args: vec!["/k".into(), dev_cmd],
                cwd: None,
                env: Vec::new(),
                version: None,
                found_by: "vswhere".into(),
                first_choice: false,
                hidden_why: None,
                wsl: None,
            });
        }
    }

    // Git Bash, MSYS2, Cygwin: a bash each, as a login shell that stays in
    // the folder it starts in.
    let unix_tool =
        |key: String, name: &str, program: String, env: Vec<(&str, &str)>, found_by: &str| Found {
            key,
            group: Group::UnixTools,
            group_label: None,
            name: name.to_owned(),
            program,
            args: vec!["--login".into(), "-i".into()],
            cwd: None,
            env: env
                .into_iter()
                .map(|(name, value)| EnvVar {
                    name: name.into(),
                    value: value.into(),
                })
                .collect(),
            version: None,
            found_by: found_by.to_owned(),
            first_choice: false,
            hidden_why: None,
            wsl: None,
        };
    let mut git_places: Vec<(String, &str)> = Vec::new();
    if let Some(folder) = &g.git_registry {
        git_places.push((folder.clone(), "registry"));
    }
    for base in [&g.program_files, &g.program_files_x86] {
        if !base.is_empty() {
            git_places.push((join(base, "Git"), "%ProgramFiles%"));
        }
    }
    if !g.local_app_data.is_empty() {
        git_places.push((join(&g.local_app_data, r"Programs\Git"), "%LOCALAPPDATA%"));
    }
    if let Some((bash, found_by)) = git_places
        .iter()
        .map(|(folder, found_by)| (join(folder, r"bin\bash.exe"), *found_by))
        .find(|(bash, _)| exists(bash))
    {
        out.push(unix_tool(
            format!("git:{bash}"),
            "Git Bash",
            bash,
            vec![("CHERE_INVOKING", "1")],
            found_by,
        ));
    }
    let drive = if g.system_drive.is_empty() {
        "C:"
    } else {
        g.system_drive.as_str()
    };
    let msys = join(&join(drive, "msys64"), r"usr\bin\bash.exe");
    if exists(&msys) {
        out.push(unix_tool(
            format!("msys2:{msys}"),
            "MSYS2 UCRT64",
            msys,
            vec![("MSYSTEM", "UCRT64"), ("CHERE_INVOKING", "1")],
            "C:\\msys64",
        ));
    }
    let mut cygwin_places: Vec<(String, &str)> = Vec::new();
    if let Some(root) = &g.cygwin_registry {
        cygwin_places.push((root.clone(), "registry"));
    }
    cygwin_places.push((join(drive, "cygwin64"), "C:\\cygwin64"));
    if let Some((bash, found_by)) = cygwin_places
        .iter()
        .map(|(root, found_by)| (join(root, r"bin\bash.exe"), *found_by))
        .find(|(bash, _)| exists(bash))
    {
        out.push(unix_tool(
            format!("cygwin:{bash}"),
            "Cygwin",
            bash,
            vec![("CHERE_INVOKING", "1")],
            found_by,
        ));
    }
    out
}

/// Sorts versions as numbers (`7.10` after `7.4`); unknown ones last.
fn version_key(version: Option<&str>) -> Vec<u32> {
    version
        .map(|v| {
            v.split(['.', '-'])
                .map_while(|part| part.parse().ok())
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(windows)]
pub(super) fn discover() -> super::Discovery {
    use super::probe;
    use std::time::Duration;

    let var = |name: &str| std::env::var(name).unwrap_or_default();
    let system_root = Some(var("SystemRoot"))
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| r"C:\Windows".into());
    let wsl_exe = join(&join(&system_root, "System32"), "wsl.exe");
    let vswhere = join(
        &var("ProgramFiles(x86)"),
        r"Microsoft Visual Studio\Installer\vswhere.exe",
    );
    // The two programs at once: each is quick, but WSL can be slow to wake.
    let (wsl_listed, visual_studio) = std::thread::scope(|scope| {
        let wsl = scope.spawn(|| {
            if !std::path::Path::new(&wsl_exe).is_file() {
                return None;
            }
            let printed = probe::run(&wsl_exe, &["-l", "-q"], Duration::from_secs(4))?;
            // No distribution: it says so, and fails.
            Some(if printed.success {
                wsl_names(&printed.stdout)
            } else {
                Vec::new()
            })
        });
        let vs = scope.spawn(|| {
            if !std::path::Path::new(&vswhere).is_file() {
                return Vec::new();
            }
            probe::run(
                &vswhere,
                &["-all", "-prerelease", "-format", "json", "-utf8", "-nologo"],
                Duration::from_secs(4),
            )
            .map(|printed| parse_vswhere(&String::from_utf8_lossy(&printed.stdout)))
            .unwrap_or_default()
        });
        (wsl.join().unwrap_or(None), vs.join().unwrap_or_default())
    });
    let registry = registry::read();
    let gathered = Gathered {
        system_root,
        program_files: var("ProgramFiles"),
        program_files_x86: var("ProgramFiles(x86)"),
        local_app_data: var("LOCALAPPDATA"),
        user_profile: var("USERPROFILE"),
        system_drive: var("SystemDrive"),
        pwsh_registry: registry.pwsh,
        powershell_version: registry.powershell_version,
        git_registry: registry.git,
        cygwin_registry: registry.cygwin,
        wsl_listed,
        wsl_registry: registry.wsl,
        visual_studio,
    };
    let exists = |path: &str| std::path::Path::new(path).is_file();
    super::Discovery {
        found: found(&gathered, &exists),
        checked_at: 0,
        login_missing: None,
    }
}

#[cfg(windows)]
mod registry {
    use winreg::RegKey;
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_64KEY};

    use super::WslRegistered;

    #[derive(Default)]
    pub(super) struct Read {
        pub pwsh: Vec<(String, Option<String>)>,
        pub powershell_version: Option<String>,
        pub git: Option<String>,
        pub cygwin: Option<String>,
        pub wsl: Vec<WslRegistered>,
    }

    fn open(root: &RegKey, path: &str) -> Option<RegKey> {
        root.open_subkey_with_flags(path, KEY_READ | KEY_WOW64_64KEY)
            .ok()
    }

    pub(super) fn read() -> Read {
        let mut out = Read::default();
        let machine = &RegKey::predef(HKEY_LOCAL_MACHINE);
        let user = &RegKey::predef(HKEY_CURRENT_USER);
        if let Some(versions) = open(
            machine,
            r"SOFTWARE\Microsoft\PowerShellCore\InstalledVersions",
        ) {
            for name in versions.enum_keys().flatten() {
                let Ok(install) = versions.open_subkey(&name) else {
                    continue;
                };
                let Ok(folder) = install.get_value::<String, _>("InstallLocation") else {
                    continue;
                };
                let version = install.get_value::<String, _>("SemanticVersion").ok();
                out.pwsh.push((folder, version));
            }
        }
        out.powershell_version = open(machine, r"SOFTWARE\Microsoft\PowerShell\3\PowerShellEngine")
            .and_then(|key| key.get_value::<String, _>("PowerShellVersion").ok());
        out.git = [machine, user].into_iter().find_map(|root| {
            open(root, r"SOFTWARE\GitForWindows")?
                .get_value::<String, _>("InstallPath")
                .ok()
        });
        out.cygwin = open(machine, r"SOFTWARE\Cygwin\setup")
            .and_then(|key| key.get_value::<String, _>("rootdir").ok());
        if let Some(lxss) = open(user, r"Software\Microsoft\Windows\CurrentVersion\Lxss") {
            let default = lxss.get_value::<String, _>("DefaultDistribution").ok();
            for id in lxss.enum_keys().flatten() {
                let Ok(distro) = lxss.open_subkey(&id) else {
                    continue;
                };
                let Ok(name) = distro.get_value::<String, _>("DistributionName") else {
                    continue;
                };
                out.wsl.push(WslRegistered {
                    name,
                    version: distro.get_value::<u32, _>("Version").ok(),
                    default: default
                        .as_deref()
                        .is_some_and(|d| d.eq_ignore_ascii_case(&id)),
                });
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn utf16(text: &str, bom: bool) -> Vec<u8> {
        let mut bytes = if bom { vec![0xFF, 0xFE] } else { Vec::new() };
        for unit in text.encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        bytes
    }

    #[test]
    fn wsl_lists_its_distributions_in_utf16_with_blank_lines() {
        let printed = utf16(
            "Ubuntu-24.04\r\nDebian\r\n\r\ndocker-desktop\r\n\0\r\n",
            false,
        );
        assert_eq!(
            wsl_names(&printed),
            ["Ubuntu-24.04", "Debian", "docker-desktop"]
        );
        let printed = utf16("Ubuntu\r\n\r\n", true);
        assert_eq!(wsl_names(&printed), ["Ubuntu"]);
        // With WSL_UTF8=1 it is UTF-8.
        assert_eq!(
            wsl_names(b"Ubuntu\nopenSUSE-Tumbleweed\n\n"),
            ["Ubuntu", "openSUSE-Tumbleweed"]
        );
        // Names beyond ASCII come through.
        assert_eq!(wsl_names(&utf16("Убунту\r\n", true)), ["Убунту"]);
        assert!(wsl_names(&[]).is_empty());
        assert!(wsl_names(&utf16("\r\n\r\n", false)).is_empty());
    }

    #[test]
    fn vswhere_names_each_installation() {
        let json = r#"[
          {"instanceId":"a1b2c3d4","installationPath":"C:\\Program Files\\Microsoft Visual Studio\\2022\\Community",
           "displayName":"Visual Studio Community 2022","catalog":{"productLineVersion":"2022"}},
          {"instanceId":"","installationPath":"C:\\x"}
        ]"#;
        let found = parse_vswhere(json);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].instance_id, "a1b2c3d4");
        assert_eq!(found[0].catalog.product_line_version, "2022");
        assert!(parse_vswhere("").is_empty());
        assert!(parse_vswhere("not json").is_empty());
        assert!(parse_vswhere("\u{feff}[]").is_empty());
    }

    fn windows11() -> (Gathered, Vec<&'static str>) {
        let gathered = Gathered {
            system_root: r"C:\WINDOWS".into(),
            program_files: r"C:\Program Files".into(),
            program_files_x86: r"C:\Program Files (x86)".into(),
            local_app_data: r"C:\Users\dev\AppData\Local".into(),
            user_profile: r"C:\Users\dev".into(),
            system_drive: "C:".into(),
            pwsh_registry: vec![(
                r"C:\Program Files\PowerShell\7\".into(),
                Some("7.4.6".into()),
            )],
            powershell_version: Some("5.1.26100.1".into()),
            git_registry: None,
            cygwin_registry: Some(r"C:\cygwin64".into()),
            wsl_listed: Some(vec![
                "Ubuntu-24.04".into(),
                "Debian".into(),
                "docker-desktop".into(),
            ]),
            wsl_registry: vec![
                WslRegistered {
                    name: "Ubuntu-24.04".into(),
                    version: Some(2),
                    default: true,
                },
                WslRegistered {
                    name: "Debian".into(),
                    version: Some(1),
                    default: false,
                },
            ],
            visual_studio: vec![VsInstance {
                instance_id: "a1b2c3d4".into(),
                installation_path: r"C:\Program Files\Microsoft Visual Studio\2022\Community"
                    .into(),
                display_name: "Visual Studio Community 2022".into(),
                catalog: VsCatalog {
                    product_line_version: "2022".into(),
                },
            }],
        };
        let files = vec![
            r"C:\Program Files\PowerShell\7\pwsh.exe",
            r"C:\Program Files\PowerShell\7-preview\pwsh.exe",
            r"C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe",
            r"C:\WINDOWS\System32\cmd.exe",
            r"C:\WINDOWS\System32\wsl.exe",
            r"C:\Program Files\Microsoft Visual Studio\2022\Community\Common7\Tools\Microsoft.VisualStudio.DevShell.dll",
            r"C:\Program Files\Microsoft Visual Studio\2022\Community\Common7\Tools\VsDevCmd.bat",
            r"C:\Program Files\Git\bin\bash.exe",
            r"C:\msys64\usr\bin\bash.exe",
            r"C:\cygwin64\bin\bash.exe",
        ];
        (gathered, files)
    }

    #[test]
    fn a_windows_computer_offers_each_shell_where_it_is() {
        let (gathered, files) = windows11();
        let found = found(&gathered, &|path| files.contains(&path));
        let names: Vec<(&str, &str)> = found
            .iter()
            .map(|f| (f.name.as_str(), f.program.as_str()))
            .collect();
        assert_eq!(
            names,
            [
                ("PowerShell 7.4", r"C:\Program Files\PowerShell\7\pwsh.exe"),
                (
                    "PowerShell 7-preview",
                    r"C:\Program Files\PowerShell\7-preview\pwsh.exe"
                ),
                (
                    "Windows PowerShell 5.1",
                    r"C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe"
                ),
                ("Command Prompt", r"C:\WINDOWS\System32\cmd.exe"),
                ("Ubuntu-24.04", r"C:\WINDOWS\System32\wsl.exe"),
                ("Debian", r"C:\WINDOWS\System32\wsl.exe"),
                ("docker-desktop", r"C:\WINDOWS\System32\wsl.exe"),
                (
                    "Developer PowerShell",
                    r"C:\Program Files\PowerShell\7\pwsh.exe"
                ),
                ("Developer Command Prompt", r"C:\WINDOWS\System32\cmd.exe"),
                ("Git Bash", r"C:\Program Files\Git\bin\bash.exe"),
                ("MSYS2 UCRT64", r"C:\msys64\usr\bin\bash.exe"),
                ("Cygwin", r"C:\cygwin64\bin\bash.exe"),
            ]
        );
        // PowerShell 7 is what new tabs open.
        assert!(found[0].first_choice);
        assert_eq!(found.iter().filter(|f| f.first_choice).count(), 1);
        let ubuntu = &found[4];
        assert_eq!(ubuntu.group, Group::Wsl);
        assert_eq!(ubuntu.args, ["-d", "Ubuntu-24.04", "--cd", "~"]);
        assert_eq!(
            ubuntu.wsl,
            Some(WslInfo {
                version: Some(2),
                default: true
            })
        );
        assert_eq!(ubuntu.found_by, "wsl.exe --list");
        assert_eq!(found[6].hidden_why.as_deref(), Some("dockerDesktop"));
        let dev = &found[7];
        assert_eq!(dev.group_label.as_deref(), Some("Visual Studio 2022"));
        assert!(dev.args[3].contains("Enter-VsDevShell a1b2c3d4"));
        assert_eq!(found[8].args[0], "/k");
        assert!(found[8].args[1].ends_with(r"Common7\Tools\VsDevCmd.bat"));
        let msys = &found[10];
        assert_eq!(msys.args, ["--login", "-i"]);
        assert!(
            msys.env
                .iter()
                .any(|v| v.name == "MSYSTEM" && v.value == "UCRT64")
        );
        assert_eq!(found[11].found_by, "registry");
    }

    #[test]
    fn a_bare_windows_has_powershell_5_and_cmd() {
        let gathered = Gathered {
            system_root: r"C:\Windows".into(),
            ..Gathered::default()
        };
        let files = [
            r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe",
            r"C:\Windows\System32\cmd.exe",
        ];
        let found = found(&gathered, &|path| files.contains(&path));
        let names: Vec<&str> = found.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, ["Windows PowerShell 5.1", "Command Prompt"]);
        assert!(found[0].first_choice);
    }

    #[test]
    fn without_an_answer_from_wsl_exe_the_registry_names_the_distributions() {
        let (mut gathered, files) = windows11();
        gathered.wsl_listed = None;
        let found = found(&gathered, &|path| files.contains(&path));
        let wsl: Vec<&Found> = found.iter().filter(|f| f.group == Group::Wsl).collect();
        assert_eq!(wsl.len(), 2);
        assert_eq!(wsl[0].found_by, "registry");
        // wsl.exe gone: no distributions, whatever the registry remembers.
        let files: Vec<&str> = files
            .into_iter()
            .filter(|f| !f.ends_with("wsl.exe"))
            .collect();
        let found = super::found(&gathered, &|path| files.contains(&path));
        assert!(found.iter().all(|f| f.group != Group::Wsl));
    }

    #[test]
    fn powershell_versions_sort_as_numbers() {
        assert!(version_key(Some("7.10.0")) > version_key(Some("7.4.6")));
        assert!(version_key(Some("7")) > version_key(None));
        assert_eq!(
            pwsh_version_of(r"C:\Program Files\PowerShell\7-preview\"),
            Some("7-preview".into())
        );
        assert_eq!(pwsh_version_of(r"C:\Tools\pwsh"), None);
    }
}
