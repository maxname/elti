//! Environment profiles in the vault: those of the user's own, what the user
//! changed about the found ones, and which one new local tabs open.

use super::{Vault, upsert};
use crate::environments::{self, CarryOver, found_id};
use crate::error::{Error, Result};
use crate::model::*;

/// The profiles as kept: the records, the default and whether the setting
/// of before has been carried over.
#[derive(Debug, Clone, Default)]
pub struct KeptProfiles {
    pub profiles: Vec<Profile>,
    pub default_profile: Option<Id>,
    pub local_shell_migrated: bool,
}

impl Vault {
    pub fn profiles(&self) -> KeptProfiles {
        let data = self.data();
        KeptProfiles {
            profiles: data.profiles.clone(),
            default_profile: data.default_profile,
            local_shell_migrated: data.local_shell_migrated,
        }
    }

    /// Saves a profile from the sheet, or what the user changed about a
    /// found one (its name, whether it is hidden, whether the menus offer
    /// it). A command needs a program, arguments that close their quotes
    /// and variables with names; a container profile names its engine and
    /// container. Returns the profile's id.
    pub fn save_profile(&self, input: ProfileInput) -> Result<Id> {
        let source = input.source.clone().ok_or(Error::NotFound("profile"))?;
        let (id, name, source) = match source {
            ProfileSource::Found { key } => {
                let key = key.trim().to_owned();
                if key.is_empty() {
                    return Err(Error::NotFound("profile"));
                }
                (
                    found_id(&key),
                    input.name.trim().to_owned(),
                    ProfileSource::Found { key },
                )
            }
            ProfileSource::Command {
                program,
                args,
                cwd,
                env,
            } => {
                let name = input.name.trim().to_owned();
                if name.is_empty() {
                    return Err(Error::coded(
                        "required.profileName",
                        "profile name is required",
                        [],
                    ));
                }
                let program = program.trim().to_owned();
                if program.is_empty() {
                    return Err(Error::coded("required.command", "command is required", []));
                }
                environments::split_args(&args, cfg!(windows))?;
                // Rows left blank in the sheet are not variables.
                let env: Vec<EnvVar> = env
                    .into_iter()
                    .filter(|var| !(var.name.trim().is_empty() && var.value.is_empty()))
                    .map(|var| EnvVar {
                        name: var.name.trim().to_owned(),
                        value: var.value,
                    })
                    .collect();
                environments::validate_env(&env)?;
                let source = ProfileSource::Command {
                    program,
                    args: args.trim().to_owned(),
                    cwd: cwd.trim().to_owned(),
                    env,
                };
                (input.id.unwrap_or_else(Id::new_v4), name, source)
            }
            ProfileSource::Container {
                engine,
                target,
                shell,
                user,
                root,
                cwd,
            } => {
                let (engine, target) = (engine.trim().to_owned(), target.trim().to_owned());
                if engine.is_empty() || target.is_empty() {
                    return Err(Error::coded(
                        "required.container",
                        "which container is required",
                        [],
                    ));
                }
                let shell = match shell {
                    ContainerShell::Other { command } => {
                        let command = command.trim().to_owned();
                        if command.is_empty() {
                            return Err(Error::coded(
                                "required.shellCommand",
                                "the shell to run is required",
                                [],
                            ));
                        }
                        // Split for the container's Linux, not for this computer.
                        environments::split_args(&command, false)?;
                        ContainerShell::Other { command }
                    }
                    shell => shell,
                };
                let source = ProfileSource::Container {
                    engine,
                    target,
                    shell,
                    user: user.trim().to_owned(),
                    root,
                    cwd: cwd.trim().to_owned(),
                };
                // A found container's profile keeps the id it was found
                // under; another for the same container gets one of its own.
                (
                    input.id.unwrap_or_else(Id::new_v4),
                    input.name.trim().to_owned(),
                    source,
                )
            }
        };
        self.mutate(|data| {
            let before = data.profiles.iter().find(|p| p.id == id);
            // A found one and one of the user's own never share an id. A
            // found container, once changed, is a container profile.
            if let Some(before) = before
                && std::mem::discriminant(&before.source) != std::mem::discriminant(&source)
                && !matches!(
                    (&before.source, &source),
                    (ProfileSource::Found { key }, ProfileSource::Container { .. })
                        if key.starts_with(crate::containers::KEY_PREFIX)
                )
            {
                return Err(Error::NotFound("profile"));
            }
            let profile = Profile {
                id,
                name,
                source,
                hidden: input.hidden,
                in_menu: input.in_menu,
                last_opened_at: before.and_then(|p| p.last_opened_at),
                updated_at: now_ms(),
            };
            upsert(&mut data.profiles, profile, |p| p.id);
            if input.make_default {
                data.default_profile = Some(id);
            }
            Ok(id)
        })
    }

    /// Hides or shows a profile; a found one gets a record for it.
    pub fn hide_profile(&self, id: Id, found_key: Option<String>, hidden: bool) -> Result<()> {
        self.mutate(|data| {
            let profile = profile_record(data, id, found_key)?;
            profile.hidden = Some(hidden);
            profile.updated_at = now_ms();
            Ok(())
        })
    }

    /// Deletes a profile of the user's own; for a found one, forgets what
    /// the user changed about it (it is listed as found again).
    pub fn delete_profile(&self, id: Id) -> Result<()> {
        self.mutate(|data| {
            let at = data
                .profiles
                .iter()
                .position(|p| p.id == id)
                .ok_or(Error::NotFound("profile"))?;
            let gone = data.profiles.remove(at);
            if data.default_profile == Some(id) {
                data.default_profile = None;
            }
            // Only one's own travel in exports, so only they need a
            // tombstone; a found one keeps its id and may be changed again.
            if matches!(gone.source, ProfileSource::Command { .. }) {
                data.tombstones.insert(id, now_ms());
            }
            Ok(())
        })
    }

    /// Makes a profile the one new local tabs open; `None` goes back to the
    /// one found first.
    pub fn set_default_profile(&self, id: Option<Id>) -> Result<()> {
        // A found one need not have a record: it is checked when listed.
        self.mutate(|data| {
            data.default_profile = id;
            Ok(())
        })
    }

    /// Notes that a profile was just opened. A found one gets a record for
    /// it. Opening is not an edit, so `updated_at` stays.
    pub fn record_profile_opened(&self, id: Id, found_key: Option<String>) -> Result<()> {
        self.mutate(|data| {
            let profile = profile_record(data, id, found_key)?;
            profile.last_opened_at = Some(now_ms());
            Ok(())
        })
    }

    /// Carries the shell chosen in Settings › General before there were
    /// profiles over to the default profile, once. Returns whether it did
    /// anything to carry over (the setting can be cleared then).
    pub fn carry_over_local_shell(
        &self,
        shell: &str,
        discovery: &environments::Discovery,
    ) -> Result<bool> {
        if self.data().local_shell_migrated {
            return Ok(false);
        }
        let carry = environments::carry_over(shell, discovery);
        self.mutate(|data| {
            data.local_shell_migrated = true;
            match carry {
                CarryOver::Nothing => return Ok(false),
                // A default chosen since (in another way) stays.
                _ if data.default_profile.is_some() => {}
                CarryOver::Found(id) => data.default_profile = Some(id),
                CarryOver::Custom(profile) => {
                    data.default_profile = Some(profile.id);
                    data.profiles.push(profile);
                }
            }
            Ok(true)
        })
    }
}

/// The record of profile `id`; for a found one (`found_key`) made when
/// there is none yet.
fn profile_record(data: &mut VaultData, id: Id, found_key: Option<String>) -> Result<&mut Profile> {
    if !data.profiles.iter().any(|p| p.id == id) {
        let key = found_key
            .filter(|key| found_id(key) == id)
            .ok_or(Error::NotFound("profile"))?;
        data.profiles.push(Profile {
            id,
            name: String::new(),
            source: ProfileSource::Found { key },
            hidden: None,
            in_menu: true,
            last_opened_at: None,
            updated_at: now_ms(),
        });
    }
    data.profiles
        .iter_mut()
        .find(|p| p.id == id)
        .ok_or(Error::NotFound("profile"))
}

#[cfg(test)]
mod tests {
    use super::super::keystore::MemoryKeyStore;
    use super::*;
    use crate::environments::{Discovery, Found, Group};

    fn new_vault() -> (Vault, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("sshterm-profiles-{}", Id::new_v4()));
        (Vault::open(&dir, &MemoryKeyStore::default()).unwrap(), dir)
    }

    fn command(name: &str, program: &str) -> ProfileInput {
        ProfileInput {
            id: None,
            name: name.into(),
            source: Some(ProfileSource::Command {
                program: program.into(),
                args: " --login ".into(),
                cwd: " ~/projects/acme-api ".into(),
                env: vec![
                    EnvVar {
                        name: " DATABASE_URL ".into(),
                        value: "postgres://acme@localhost:5432/acme?sslmode=disable".into(),
                    },
                    EnvVar {
                        name: "".into(),
                        value: "".into(),
                    },
                    EnvVar {
                        name: "ПРИВЕТ".into(),
                        value: "мир 🙂".into(),
                    },
                ],
            }),
            hidden: None,
            in_menu: true,
            make_default: false,
        }
    }

    fn zsh() -> Discovery {
        Discovery {
            found: vec![Found {
                key: "shell:/bin/zsh".into(),
                group: Group::Local,
                group_label: None,
                name: "zsh".into(),
                program: "/bin/zsh".into(),
                args: vec!["-l".into()],
                cwd: None,
                env: Vec::new(),
                version: None,
                found_by: "$SHELL".into(),
                first_choice: true,
                hidden_why: None,
                wsl: None,
            }],
            checked_at: 1,
            login_missing: None,
        }
    }

    #[test]
    fn a_profile_of_ones_own_is_kept_as_entered_and_checked() {
        let (vault, dir) = new_vault();
        let id = vault
            .save_profile(command(" acme-api ", " /bin/zsh "))
            .unwrap();
        let kept = vault.profiles();
        let profile = &kept.profiles[0];
        assert_eq!(profile.id, id);
        assert_eq!(profile.name, "acme-api");
        match &profile.source {
            ProfileSource::Command {
                program,
                args,
                cwd,
                env,
            } => {
                assert_eq!(program, "/bin/zsh");
                assert_eq!(args, "--login");
                assert_eq!(cwd, "~/projects/acme-api");
                // The blank row is dropped; "=" and Unicode in values are kept.
                assert_eq!(env.len(), 2);
                assert_eq!(env[0].name, "DATABASE_URL");
                assert!(env[0].value.contains("sslmode=disable"));
                assert_eq!(env[1].value, "мир 🙂");
            }
            other => panic!("{other:?}"),
        }

        let code = |input: ProfileInput| vault.save_profile(input).unwrap_err().describe().code;
        assert_eq!(code(command("", "/bin/zsh")), "required.profileName");
        assert_eq!(code(command("x", "  ")), "required.command");
        let mut bad = command("x", "/bin/zsh");
        if let Some(ProfileSource::Command { env, .. }) = &mut bad.source {
            env[0].name = "A=B".into();
        }
        assert_eq!(code(bad), "envNameInvalid");
        let mut bad = command("x", "/bin/zsh");
        if let Some(ProfileSource::Command { args, .. }) = &mut bad.source {
            *args = "-c 'oops".into();
        }
        assert_eq!(code(bad), "argsUnclosedQuote");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_found_profile_keeps_only_what_was_changed() {
        let (vault, dir) = new_vault();
        let key = "shell:/bin/zsh".to_owned();
        let id = found_id(&key);
        vault.record_profile_opened(id, Some(key.clone())).unwrap();
        assert!(vault.profiles().profiles[0].last_opened_at.is_some());
        vault
            .save_profile(ProfileInput {
                id: Some(id),
                name: "Z shell".into(),
                source: Some(ProfileSource::Found { key: key.clone() }),
                hidden: None,
                in_menu: false,
                make_default: true,
            })
            .unwrap();
        let kept = vault.profiles();
        assert_eq!(kept.profiles.len(), 1);
        assert_eq!(kept.profiles[0].name, "Z shell");
        assert!(
            kept.profiles[0].last_opened_at.is_some(),
            "opening is history, not part of the edit"
        );
        assert_eq!(kept.default_profile, Some(id));
        vault.hide_profile(id, None, true).unwrap();
        assert_eq!(vault.profiles().profiles[0].hidden, Some(true));
        // A key that is not the id's is not taken.
        assert!(vault.hide_profile(Id::new_v4(), Some(key), true).is_err());
        // Forgetting it goes back to how it was found, and to the default found first.
        vault.delete_profile(id).unwrap();
        let kept = vault.profiles();
        assert!(kept.profiles.is_empty());
        assert_eq!(kept.default_profile, None);
        // Found ones do not travel in exports: no tombstone for an id that comes back.
        assert!(!vault.data().tombstones.contains_key(&id));
        let own = vault.save_profile(command("acme", "/bin/zsh")).unwrap();
        vault.delete_profile(own).unwrap();
        assert!(vault.data().tombstones.contains_key(&own));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_container_profile_follows_its_service_and_takes_over_the_found_record() {
        let (vault, dir) = new_vault();
        let key = crate::containers::container_key("docker:desktop-linux", "compose:acme-api/api");
        let id = found_id(&key);
        // Opened once: a found record.
        vault.record_profile_opened(id, Some(key.clone())).unwrap();
        let container = |shell: ContainerShell| ProfileInput {
            id: Some(id),
            name: " API ".into(),
            source: Some(ProfileSource::Container {
                engine: " docker:desktop-linux ".into(),
                target: "compose:acme-api/api".into(),
                shell,
                user: " node ".into(),
                root: false,
                cwd: " /app ".into(),
            }),
            hidden: None,
            in_menu: true,
            make_default: false,
        };
        // Edited: the record becomes a container profile, and keeps when it was opened.
        assert_eq!(
            vault
                .save_profile(container(ContainerShell::BashThenSh))
                .unwrap(),
            id
        );
        let kept = vault.profiles();
        assert_eq!(kept.profiles.len(), 1);
        let profile = &kept.profiles[0];
        assert_eq!(profile.name, "API");
        assert!(profile.last_opened_at.is_some());
        match &profile.source {
            ProfileSource::Container {
                engine, user, cwd, ..
            } => {
                assert_eq!(engine, "docker:desktop-linux");
                assert_eq!(user, "node");
                assert_eq!(cwd, "/app");
            }
            other => panic!("{other:?}"),
        }
        // Another shell of one's own needs a command that splits.
        let code = |shell| {
            vault
                .save_profile(container(shell))
                .unwrap_err()
                .describe()
                .code
        };
        assert_eq!(
            code(ContainerShell::Other {
                command: "  ".into()
            }),
            "required.shellCommand"
        );
        assert_eq!(
            code(ContainerShell::Other {
                command: "zsh -c 'x".into()
            }),
            "argsUnclosedQuote"
        );
        let mut nowhere = container(ContainerShell::Sh);
        nowhere.source = Some(ProfileSource::Container {
            engine: String::new(),
            target: "name:redis".into(),
            shell: ContainerShell::Sh,
            user: String::new(),
            root: true,
            cwd: String::new(),
        });
        assert_eq!(
            vault.save_profile(nowhere).unwrap_err().describe().code,
            "required.container"
        );
        // Forgotten: no tombstone, as it never travels.
        vault.delete_profile(id).unwrap();
        assert!(vault.data().tombstones.is_empty());
        // A shell's found record cannot become a container profile.
        let shell = found_id("shell:/bin/zsh");
        vault
            .record_profile_opened(shell, Some("shell:/bin/zsh".into()))
            .unwrap();
        let mut stolen = container(ContainerShell::Sh);
        stolen.id = Some(shell);
        assert!(vault.save_profile(stolen).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_default_is_one_of_the_profiles_kept_or_found() {
        let (vault, dir) = new_vault();
        let id = vault.save_profile(command("acme", "/bin/zsh")).unwrap();
        vault.set_default_profile(Some(id)).unwrap();
        assert_eq!(vault.profiles().default_profile, Some(id));
        // A found one need not have a record to be the default.
        vault
            .set_default_profile(Some(found_id("shell:/bin/zsh")))
            .unwrap();
        vault.set_default_profile(None).unwrap();
        assert_eq!(vault.profiles().default_profile, None);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_shell_of_settings_is_carried_over_once() {
        let (vault, dir) = new_vault();
        assert!(vault.carry_over_local_shell("/bin/zsh", &zsh()).unwrap());
        let kept = vault.profiles();
        assert!(kept.local_shell_migrated);
        assert_eq!(kept.default_profile, Some(found_id("shell:/bin/zsh")));
        // Once only: a later setting does not move it.
        assert!(!vault.carry_over_local_shell("/opt/x/fish", &zsh()).unwrap());
        assert_eq!(
            vault.profiles().default_profile,
            Some(found_id("shell:/bin/zsh"))
        );
        let _ = std::fs::remove_dir_all(dir);

        // A shell that was not found becomes a profile of the user's own.
        let (vault, dir) = new_vault();
        assert!(vault.carry_over_local_shell("/opt/x/fish", &zsh()).unwrap());
        let kept = vault.profiles();
        assert_eq!(kept.profiles.len(), 1);
        assert_eq!(kept.profiles[0].name, "fish");
        assert_eq!(kept.default_profile, Some(kept.profiles[0].id));
        let _ = std::fs::remove_dir_all(dir);

        // No shell chosen: nothing to carry, and nothing is asked again.
        let (vault, dir) = new_vault();
        assert!(!vault.carry_over_local_shell("", &zsh()).unwrap());
        assert!(vault.profiles().local_shell_migrated);
        assert_eq!(vault.profiles().default_profile, None);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_vault_of_version_1_opens_without_profiles_and_is_saved_as_current_version() {
        let dir = std::env::temp_dir().join(format!("sshterm-profiles-{}", Id::new_v4()));
        let keystore = MemoryKeyStore::default();
        let vault = Vault::open(&dir, &keystore).unwrap();
        // What an Elti from before profiles wrote.
        let old = br#"{"version":1,"groups":[],"hosts":[],"keys":[],"snippets":[],"forwards":[],"knownHosts":[],"tombstones":{}}"#;
        let sealed = super::super::crypto::seal(&vault.key, old).unwrap();
        super::super::write_private(vault.file(), &sealed).unwrap();
        drop(vault);

        let vault = Vault::open(&dir, &keystore).unwrap();
        let kept = vault.profiles();
        assert!(kept.profiles.is_empty());
        assert_eq!(kept.default_profile, None);
        assert!(
            !kept.local_shell_migrated,
            "the setting of before is still to be carried over"
        );
        vault
            .set_default_profile(Some(found_id("shell:/bin/zsh")))
            .unwrap();
        let data = super::super::read_data(vault.file(), &vault.key).unwrap();
        assert_eq!(data.version, super::super::VAULT_VERSION);
        assert_eq!(data.default_profile, Some(found_id("shell:/bin/zsh")));
        let _ = std::fs::remove_dir_all(dir);
    }
}
