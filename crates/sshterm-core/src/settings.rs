//! Preferences that are not secret: how terminals look and behave, how
//! connections are kept up, and what a new host starts with.
//!
//! They live in a plain JSON file beside the vault, so that the `elti`
//! command line connects the way the app does. A file that is missing, or
//! that cannot be read, means the defaults; a value out of range is brought
//! back into it rather than refused.

use std::path::{Path, PathBuf};
use std::sync::RwLock;

use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::model::Id;
use crate::vault::write_private;

const SETTINGS_FILE: &str = "settings.json";

/// The format the settings are written in now. A file without the field is
/// from before formats were counted (1).
///
/// 2: the terminal's colours follow the appearance unless a set is chosen,
/// and the old default ("ember", written whether chosen or not) reads as
/// following it.
pub const SETTINGS_VERSION: u32 = 2;

/// The terminal colours that follow the appearance: Ember on dark, Paper on
/// light. The default.
pub const MATCH_APPEARANCE: &str = "match";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    /// The format of the file they were read from; see `SETTINGS_VERSION`.
    #[serde(default = "before_versions")]
    pub version: u32,
    pub general: GeneralSettings,
    pub terminal: TerminalSettings,
    pub connections: ConnectionSettings,
    pub new_host: NewHostDefaults,
    pub vault: VaultSettings,
    pub files: FilesSettings,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            version: SETTINGS_VERSION,
            general: GeneralSettings::default(),
            terminal: TerminalSettings::default(),
            connections: ConnectionSettings::default(),
            new_host: NewHostDefaults::default(),
            vault: VaultSettings::default(),
            files: FilesSettings::default(),
        }
    }
}

fn before_versions() -> u32 {
    1
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FilesSettings {
    pub editor: FileEditor,
    pub editor_command: String,
    pub diff: FileDiff,
    pub diff_command: String,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FileEditor {
    #[default]
    System,
    VsCode,
    Zed,
    Sublime,
    Custom,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FileDiff {
    #[default]
    Builtin,
    VsCode,
    Custom,
}

/// How the app sits on the desktop, and the language it speaks. Only the
/// macOS shell has a use for the menu bar and keep-running settings so far.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct GeneralSettings {
    /// The language of the interface: the system's, or one chosen.
    pub language: Language,
    /// Dark or light: the system's, or one chosen.
    pub appearance: Appearance,
    /// Elti's item in the menu bar, with the tunnels.
    pub menu_bar: bool,
    /// Closing the window hides it instead of quitting, so that tunnels and
    /// sessions go on.
    pub keep_running: bool,
    /// The tabs open when Elti last quit, with their panes and how they
    /// shared the room, come back when it starts; otherwise it starts on the
    /// hosts.
    pub reopen_tabs: bool,
    /// Elti starts when the user logs in to the computer. The system keeps
    /// the truth of it (a login item); this is what was last asked for.
    pub open_at_login: bool,
    /// The program a new local terminal runs, as a path; empty for the
    /// user's login shell.
    pub local_shell: String,
    /// Closing a tab that has a session open asks first.
    pub ask_before_closing_tab: bool,
    /// Quitting while sessions are open asks first.
    pub ask_before_quitting: bool,
    /// Elti looks for a newer version once a day, and when it starts.
    pub check_updates: bool,
    /// How large the whole interface is drawn on a computer, in percent:
    /// from `UI_SCALE_MIN` to `UI_SCALE_MAX` in steps of `UI_SCALE_STEP`.
    /// A phone follows the system's text size and does not read it.
    pub ui_scale: u16,
}

/// The interface scales the settings keep, in percent (src/lib/uiScale.ts has the same).
pub const UI_SCALE_MIN: u16 = 90;
pub const UI_SCALE_MAX: u16 = 125;
pub const UI_SCALE_STEP: u16 = 5;
pub const UI_SCALE_DEFAULT: u16 = 100;

/// `percent` as a scale the settings keep: within the limits, on a step.
pub fn ui_scale(percent: u16) -> u16 {
    let within = percent.clamp(UI_SCALE_MIN, UI_SCALE_MAX);
    // To the nearest step; a half goes up.
    (within + UI_SCALE_STEP / 2) / UI_SCALE_STEP * UI_SCALE_STEP
}

impl Default for GeneralSettings {
    fn default() -> Self {
        Self {
            language: Language::System,
            appearance: Appearance::System,
            menu_bar: true,
            keep_running: true,
            reopen_tabs: true,
            open_at_login: false,
            local_shell: String::new(),
            ask_before_closing_tab: true,
            ask_before_quitting: true,
            check_updates: true,
            ui_scale: UI_SCALE_DEFAULT,
        }
    }
}

/// The language setting. Written as "system", "en", "ru" or "zh-Hans"; a value this
/// version does not know (from a later one) reads as "system" rather than
/// spoiling the rest of the file.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(from = "String", into = "String")]
pub enum Language {
    #[default]
    System,
    English,
    Russian,
    /// Simplified Chinese. Traditional Chinese is not written yet: a system
    /// that prefers it gets the next language it names, or English.
    ChineseSimplified,
}

impl Language {
    /// The languages the interface is written in, as the setting names them.
    pub const AVAILABLE: [Language; 3] = [
        Language::English,
        Language::Russian,
        Language::ChineseSimplified,
    ];

    pub fn code(self) -> &'static str {
        match self {
            Language::System => "system",
            Language::English => "en",
            Language::Russian => "ru",
            Language::ChineseSimplified => "zh-Hans",
        }
    }

    /// The language to speak: the one chosen, or for "system" the first of
    /// the system's preferred languages (BCP 47 tags such as "ru-RU", most
    /// wanted first) that the app is written in; English when there is none.
    pub fn resolve<S: AsRef<str>>(self, preferred: &[S]) -> Language {
        if self != Language::System {
            return self;
        }
        preferred
            .iter()
            .find_map(|tag| Self::spoken(tag.as_ref()))
            .unwrap_or(Language::English)
    }

    /// The language the app speaks for one BCP 47 tag ("ru-RU", "zh_CN",
    /// "zh-Hans-HK"), if any. Chinese is Simplified for "zh" alone, the
    /// "Hans" script and the mainland, Singapore and Malaysia; "Hant",
    /// Taiwan, Hong Kong and Macau write Traditional, which the app does not.
    /// Any other Chinese tag (another region, or "zh-Latn", pinyin) gets
    /// Simplified.
    fn spoken(tag: &str) -> Option<Language> {
        let lower = tag.to_ascii_lowercase();
        let mut parts = lower.split(['-', '_', '.', '@']);
        let primary = parts.next().unwrap_or_default();
        if primary == "zh" {
            for part in parts {
                match part {
                    "hans" | "cn" | "sg" | "my" => return Some(Language::ChineseSimplified),
                    "hant" | "tw" | "hk" | "mo" => return None,
                    _ => {}
                }
            }
            return Some(Language::ChineseSimplified);
        }
        Self::AVAILABLE.into_iter().find(|l| l.code() == primary)
    }
}

impl From<String> for Language {
    fn from(code: String) -> Self {
        match code.as_str() {
            "en" => Language::English,
            "ru" => Language::Russian,
            "zh-Hans" => Language::ChineseSimplified,
            _ => Language::System,
        }
    }
}

impl From<Language> for String {
    fn from(language: Language) -> Self {
        language.code().to_owned()
    }
}

/// The appearance setting. Written as "system", "dark" or "light"; a value
/// this version does not know reads as "system", as with the language.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(from = "String", into = "String")]
pub enum Appearance {
    /// Dark or light as the system is, and changing when it does.
    #[default]
    System,
    Dark,
    Light,
}

impl Appearance {
    pub fn code(self) -> &'static str {
        match self {
            Appearance::System => "system",
            Appearance::Dark => "dark",
            Appearance::Light => "light",
        }
    }
}

impl From<String> for Appearance {
    fn from(code: String) -> Self {
        match code.as_str() {
            "dark" => Appearance::Dark,
            "light" => Appearance::Light,
            _ => Appearance::System,
        }
    }
}

impl From<Appearance> for String {
    fn from(appearance: Appearance) -> Self {
        appearance.code().to_owned()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Palette {
    pub name: String,
    pub foreground: String,
    pub background: String,
    pub ansi: [String; 16],
    pub cursor: Option<String>,
    pub selection: Option<String>,
}
impl Palette {
    fn valid(&self) -> bool {
        fn colour(s: &str) -> bool {
            s.len() == 7
                && s.starts_with('#')
                && s.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
        }
        !self.name.trim().is_empty()
            && self.name.chars().count() <= 128
            && self.ansi.iter().all(|s| colour(s))
            && colour(&self.foreground)
            && colour(&self.background)
            && self.cursor.as_deref().is_none_or(colour)
            && self.selection.as_deref().is_none_or(colour)
    }
}

/// The identifiers shown by the mobile terminal, in their initial order.
const DEFAULT_MOBILE_KEYS: [&str; 15] = [
    "esc", "tab", "ctrl", "alt", "left", "down", "up", "right", "|", "/", "~", "-", "_", ":",
    "paste",
];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TerminalSettings {
    /// Which face: the app knows the names. One it does not know means its own.
    pub font: String,
    /// In points.
    pub font_size: u8,
    /// Which set of colours: `MATCH_APPEARANCE` follows the appearance, any
    /// other is a set chosen, kept in both appearances. The app knows the
    /// names, as with `font`.
    pub colours: String,
    pub themes: std::collections::BTreeMap<String, Palette>,
    pub theme_overrides: std::collections::BTreeMap<String, String>,
    pub cursor: CursorShape,
    pub cursor_blink: bool,
    /// Lines kept above the screen, for each session.
    pub scrollback: u32,
    /// On a Mac: Option sends Meta (Esc and the key) instead of typing the
    /// character the keyboard layout puts there.
    pub option_is_meta: bool,
    /// Several lines pasted into a shell that would run each one as it
    /// arrives wait for a yes.
    pub ask_before_multiline_paste: bool,
    /// Visible keys, in order, in the row above the mobile keyboard.
    pub mobile_keys: Vec<String>,
    pub copy_on_select: bool,
    /// Sequences such as `->` and `!=` drawn as the font joins them, for a
    /// font that has them.
    pub ligatures: bool,
    /// What the terminal bell does.
    pub bell: Bell,
    /// How the screen is drawn. Not in the Settings window: for support, to
    /// force one where the app's own choice goes wrong (src/lib/renderer.ts).
    pub renderer: Renderer,
    /// What a terminal tab's name is made of, besides the host or profile.
    pub tab_shows: TabShows,
    /// Whether a terminal on a host starts the user's bash, zsh or fish with
    /// Elti's hooks, which tell the folder, the command and the Git branch
    /// (`terminal::integration`). Each host can turn it off for itself.
    pub shell_integration: bool,
}

/// What a terminal tab's name shows, each where it is known: the folder the
/// shell is in, the program running, the Git branch, and the environment
/// (the host or the profile).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TabShows {
    pub folder: bool,
    pub program: bool,
    pub branch: bool,
    pub environment: bool,
}

impl Default for TabShows {
    fn default() -> Self {
        Self {
            folder: true,
            program: true,
            branch: true,
            environment: true,
        }
    }
}

impl Default for TerminalSettings {
    fn default() -> Self {
        Self {
            font: "jetbrains-mono".into(),
            font_size: 13,
            colours: MATCH_APPEARANCE.into(),
            themes: Default::default(),
            theme_overrides: Default::default(),
            cursor: CursorShape::Block,
            cursor_blink: false,
            scrollback: 10_000,
            option_is_meta: false,
            ask_before_multiline_paste: true,
            mobile_keys: DEFAULT_MOBILE_KEYS.map(String::from).to_vec(),
            copy_on_select: false,
            ligatures: false,
            bell: Bell::Flash,
            renderer: Renderer::Auto,
            tab_shows: TabShows::default(),
            shell_integration: true,
        }
    }
}

/// The terminal bell. Written as "flash" or "off"; a value this version does
/// not know reads as "flash", the default.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(from = "String", into = "String")]
pub enum Bell {
    /// The session's tab flashes once.
    #[default]
    Flash,
    /// Nothing happens.
    Off,
}

impl From<String> for Bell {
    fn from(code: String) -> Self {
        match code.as_str() {
            "off" => Bell::Off,
            _ => Bell::Flash,
        }
    }
}

impl From<Bell> for String {
    fn from(bell: Bell) -> Self {
        match bell {
            Bell::Flash => "flash",
            Bell::Off => "off",
        }
        .to_owned()
    }
}

/// How the terminal screen is drawn. Written as "auto", "webgl" or "dom"; a
/// value this version does not know reads as "auto", the default.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(from = "String", into = "String")]
pub enum Renderer {
    /// WebGL where it draws right on this device, the browser's own text
    /// (DOM) elsewhere; the app finds out and remembers.
    #[default]
    Auto,
    /// WebGL always, as long as the device can make a context at all.
    Webgl,
    /// The browser's own text, never WebGL.
    Dom,
}

impl From<String> for Renderer {
    fn from(code: String) -> Self {
        match code.as_str() {
            "webgl" => Renderer::Webgl,
            "dom" => Renderer::Dom,
            _ => Renderer::Auto,
        }
    }
}

impl From<Renderer> for String {
    fn from(renderer: Renderer) -> Self {
        match renderer {
            Renderer::Auto => "auto",
            Renderer::Webgl => "webgl",
            Renderer::Dom => "dom",
        }
        .to_owned()
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CursorShape {
    #[default]
    Block,
    Bar,
    Underline,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ConnectionSettings {
    /// Whether to ask the server for a reply when nothing else has been heard.
    pub keep_alive: bool,
    pub keep_alive_seconds: u32,
    /// Unanswered keep-alives after which the connection counts as lost.
    pub keep_alive_max: u32,
    /// Whether a terminal tries again by itself after its connection is lost.
    pub reconnect: bool,
    pub reconnect_attempts: u32,
    /// How long to wait for the server to answer at all.
    pub connect_timeout_seconds: u32,
    /// Whether the keys held by the SSH agent are offered when signing in.
    pub use_agent: bool,
    /// Whether a host may have the SSH agent of this computer forwarded to
    /// it, where the host turns it on.
    pub agent_forwarding: AgentForwarding,
    /// What happens when a host shows a key Known Hosts has no key of.
    pub new_host_key: NewHostKey,
}

/// Agent forwarding across all hosts. Written as "perHost" or "never"; a
/// value this version does not know reads as "never", the safer one.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(from = "String", into = "String")]
pub enum AgentForwarding {
    /// Off, unless a host turns it on for itself.
    #[default]
    PerHost,
    /// Off for every host, whatever the host says.
    Never,
}

impl From<String> for AgentForwarding {
    fn from(code: String) -> Self {
        match code.as_str() {
            "perHost" => AgentForwarding::PerHost,
            _ => AgentForwarding::Never,
        }
    }
}

impl From<AgentForwarding> for String {
    fn from(value: AgentForwarding) -> Self {
        match value {
            AgentForwarding::PerHost => "perHost",
            AgentForwarding::Never => "never",
        }
        .to_owned()
    }
}

/// A host seen for the first time. Written as "ask", "trust" or "refuse"; a
/// value this version does not know reads as "ask".
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(from = "String", into = "String")]
pub enum NewHostKey {
    /// Show its key and ask.
    #[default]
    Ask,
    /// Save its key and connect, without asking (where the vault can be
    /// written; the `elti` command line cannot, and refuses instead).
    Trust,
    /// Do not connect: only keys already in Known Hosts are accepted.
    Refuse,
}

impl From<String> for NewHostKey {
    fn from(code: String) -> Self {
        match code.as_str() {
            "trust" => NewHostKey::Trust,
            "refuse" => NewHostKey::Refuse,
            _ => NewHostKey::Ask,
        }
    }
}

impl From<NewHostKey> for String {
    fn from(value: NewHostKey) -> Self {
        match value {
            NewHostKey::Ask => "ask",
            NewHostKey::Trust => "trust",
            NewHostKey::Refuse => "refuse",
        }
        .to_owned()
    }
}

impl Default for ConnectionSettings {
    fn default() -> Self {
        Self {
            keep_alive: true,
            keep_alive_seconds: 30,
            keep_alive_max: 3,
            reconnect: true,
            reconnect_attempts: 5,
            connect_timeout_seconds: 15,
            use_agent: true,
            agent_forwarding: AgentForwarding::PerHost,
            new_host_key: NewHostKey::Ask,
        }
    }
}

/// What the form for a new host is filled with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct NewHostDefaults {
    /// Empty: the field starts empty.
    pub user: String,
    pub port: u16,
    pub key_id: Option<Id>,
}

impl Default for NewHostDefaults {
    fn default() -> Self {
        Self {
            user: String::new(),
            port: 22,
            key_id: None,
        }
    }
}

/// When the app locks the vault by itself, how it is unlocked, and what
/// carries on while it is locked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct VaultSettings {
    /// When the computer sleeps or its screen locks.
    pub lock_on_sleep: bool,
    /// After `idle_minutes` without use of the app.
    pub lock_when_idle: bool,
    pub idle_minutes: u32,
    /// On a Mac with Touch ID: offer it before the account password.
    pub touch_id: bool,
    /// Sessions and tunnels that are open go on while the vault is locked;
    /// otherwise locking closes them.
    pub keep_sessions: bool,
}

impl Default for VaultSettings {
    fn default() -> Self {
        Self {
            lock_on_sleep: true,
            lock_when_idle: true,
            idle_minutes: 15,
            touch_id: true,
            keep_sessions: true,
        }
    }
}

impl Settings {
    /// Settings read from a file of an earlier format, as this version reads
    /// them. A file of a later format is taken as it is: what this version
    /// does not know of it was dropped when it was read.
    pub fn migrated(mut self) -> Self {
        if self.version < 2 && self.terminal.colours == "ember" {
            // Ember was the default and was written whether chosen or not: it
            // follows the appearance now. Any other set was chosen and stays.
            self.terminal.colours = MATCH_APPEARANCE.into();
        }
        self.version = self.version.max(SETTINGS_VERSION);
        self
    }

    /// The same settings with every number in its range.
    pub fn normalised(mut self) -> Self {
        let t = &mut self.terminal;
        t.themes
            .retain(|id, p| id.starts_with("custom:") && p.valid());
        let mut seen = std::collections::HashSet::new();
        t.mobile_keys.retain(|key| {
            DEFAULT_MOBILE_KEYS
                .iter()
                .find(|&&known| known == key)
                .is_some_and(|known| seen.insert(*known))
        });
        t.font_size = t.font_size.clamp(9, 28);
        t.scrollback = t.scrollback.min(100_000);
        if t.font.trim().is_empty() {
            t.font = TerminalSettings::default().font;
        }
        if t.colours.trim().is_empty() {
            t.colours = TerminalSettings::default().colours;
        }

        // A shell is a path; a name with only spaces is none, and the
        // login shell is used.
        self.general.local_shell = self.general.local_shell.trim().to_owned();
        self.general.ui_scale = ui_scale(self.general.ui_scale);

        let c = &mut self.connections;
        c.keep_alive_seconds = c.keep_alive_seconds.clamp(5, 600);
        c.keep_alive_max = c.keep_alive_max.clamp(1, 20);
        c.reconnect_attempts = c.reconnect_attempts.clamp(1, 20);
        c.connect_timeout_seconds = c.connect_timeout_seconds.clamp(3, 120);

        let n = &mut self.new_host;
        n.user = n.user.trim().to_owned();
        if n.port == 0 {
            n.port = 22;
        }

        // From a minute to a day.
        self.vault.idle_minutes = self.vault.idle_minutes.clamp(1, 24 * 60);
        self
    }
}

/// The settings file of one data directory, and what it holds now.
pub struct SettingsStore {
    file: PathBuf,
    current: RwLock<Settings>,
    /// A store opened beside the app that owns the file only reads it, and
    /// reads it again every time, to follow what is changed there.
    read_only: bool,
}

impl SettingsStore {
    /// The settings in `dir`. Nothing is written until they are changed.
    pub fn open(dir: &Path) -> Self {
        let file = dir.join(SETTINGS_FILE);
        let current = RwLock::new(read(&file));
        Self {
            file,
            current,
            read_only: false,
        }
    }

    /// The settings in `dir`, for a process that may not change them.
    pub fn open_read_only(dir: &Path) -> Self {
        Self {
            read_only: true,
            ..Self::open(dir)
        }
    }

    pub fn get(&self) -> Settings {
        if self.read_only {
            return read(&self.file);
        }
        self.current
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// Writes new settings, brought into range, and returns them as kept.
    pub fn set(&self, settings: Settings) -> Result<Settings> {
        if self.read_only {
            return Err(Error::ReadOnly);
        }
        // What the app hands over is of this version, whatever it says.
        let settings = Settings {
            version: SETTINGS_VERSION,
            ..settings
        }
        .normalised();
        let json = serde_json::to_vec_pretty(&settings).map_err(|e| {
            Error::coded(
                "settingsNotWritten",
                format!("the settings could not be written: {e}"),
                [("reason", e.to_string())],
            )
        })?;
        write_private(&self.file, &json)?;
        *self.current.write().unwrap_or_else(|e| e.into_inner()) = settings.clone();
        Ok(settings)
    }
}

fn read(file: &Path) -> Settings {
    match std::fs::read(file) {
        Ok(bytes) => match serde_json::from_slice::<Settings>(&bytes) {
            Ok(settings) => settings.migrated().normalised(),
            Err(e) => {
                log::warn!(
                    "{} could not be read, using the defaults: {e}",
                    file.display()
                );
                Settings::default()
            }
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Settings::default(),
        Err(e) => {
            log::warn!(
                "{} could not be read, using the defaults: {e}",
                file.display()
            );
            Settings::default()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("elti-settings-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_missing_file_means_the_defaults() {
        let dir = scratch();
        let store = SettingsStore::open(&dir);
        assert_eq!(store.get(), Settings::default());
        assert!(
            !dir.join(SETTINGS_FILE).exists(),
            "nothing is written until a change"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_interface_scale_is_kept_within_its_limits_on_a_step() {
        assert_eq!(Settings::default().general.ui_scale, 100);
        for (asked, kept) in [
            (0, 90),
            (89, 90),
            (90, 90),
            (92, 90),
            (93, 95),
            (100, 100),
            (112, 110),
            (113, 115),
            (125, 125),
            (126, 125),
            (u16::MAX, 125),
        ] {
            assert_eq!(ui_scale(asked), kept, "{asked}");
            let mut settings = Settings::default();
            settings.general.ui_scale = asked;
            assert_eq!(settings.normalised().general.ui_scale, kept, "{asked}");
        }
        // A file from before the setting reads as 100 %.
        let old: Settings = serde_json::from_str(r#"{"general":{"menuBar":false}}"#).unwrap();
        assert_eq!(old.general.ui_scale, 100);
    }

    #[test]
    fn mobile_keys_preserve_order_and_drop_unknown_and_duplicate_entries() {
        let dir = scratch();
        let store = SettingsStore::open(&dir);
        let mut settings: Settings =
            serde_json::from_str(r#"{"terminal":{"fontSize":18}}"#).unwrap();
        assert_eq!(settings.terminal.mobile_keys, DEFAULT_MOBILE_KEYS);

        settings.terminal.mobile_keys = ["paste", "/", "future", "paste", "ctrl"]
            .map(String::from)
            .to_vec();
        let saved = store.set(settings).unwrap();
        assert_eq!(saved.terminal.mobile_keys, ["paste", "/", "ctrl"]);
        assert_eq!(SettingsStore::open(&dir).get(), saved);

        let mut empty = saved;
        empty.terminal.mobile_keys.clear();
        assert!(store.set(empty).unwrap().terminal.mobile_keys.is_empty());
        assert!(
            SettingsStore::open(&dir)
                .get()
                .terminal
                .mobile_keys
                .is_empty()
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_change_is_kept_in_range_and_read_back() {
        let dir = scratch();
        let store = SettingsStore::open(&dir);
        let mut wanted = Settings::default();
        wanted.terminal.font_size = 99;
        wanted.connections.keep_alive_seconds = 1;
        wanted.connections.reconnect = false;
        wanted.new_host.user = "  deploy ".into();
        wanted.new_host.port = 0;

        let kept = store.set(wanted).unwrap();
        assert_eq!(kept.terminal.font_size, 28);
        assert_eq!(kept.connections.keep_alive_seconds, 5);
        assert!(!kept.connections.reconnect);
        assert_eq!(kept.new_host.user, "deploy");
        assert_eq!(kept.new_host.port, 22);

        assert_eq!(SettingsStore::open(&dir).get(), kept);
        assert_eq!(SettingsStore::open_read_only(&dir).get(), kept);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_file_from_another_version_keeps_what_it_knows() {
        let dir = scratch();
        std::fs::write(
            dir.join(SETTINGS_FILE),
            r#"{ "terminal": { "fontSize": 15, "someday": true }, "later": 1 }"#,
        )
        .unwrap();
        let settings = SettingsStore::open(&dir).get();
        assert_eq!(settings.terminal.font_size, 15);
        assert_eq!(settings.terminal.scrollback, 10_000);
        assert_eq!(settings.connections, ConnectionSettings::default());

        std::fs::write(dir.join(SETTINGS_FILE), "not json").unwrap();
        assert_eq!(SettingsStore::open(&dir).get(), Settings::default());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_language_is_the_systems_until_one_is_chosen() {
        let dir = scratch();
        // A file from before the setting existed.
        std::fs::write(
            dir.join(SETTINGS_FILE),
            r#"{ "general": { "menuBar": false } }"#,
        )
        .unwrap();
        let settings = SettingsStore::open(&dir).get();
        assert_eq!(settings.general.language, Language::System);
        assert!(!settings.general.menu_bar, "what it knew is kept");

        let store = SettingsStore::open(&dir);
        let mut chosen = settings.clone();
        chosen.general.language = Language::Russian;
        store.set(chosen).unwrap();
        let written = std::fs::read_to_string(dir.join(SETTINGS_FILE)).unwrap();
        assert!(written.contains(r#""language": "ru""#), "{written}");
        assert_eq!(
            SettingsStore::open(&dir).get().general.language,
            Language::Russian
        );

        // One from a later version, with a language this one has not got.
        std::fs::write(
            dir.join(SETTINGS_FILE),
            r#"{ "general": { "language": "de", "keepRunning": false } }"#,
        )
        .unwrap();
        let settings = SettingsStore::open(&dir).get();
        assert_eq!(settings.general.language, Language::System);
        assert!(!settings.general.keep_running);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_appearance_is_the_systems_until_one_is_chosen() {
        let dir = scratch();
        // A file from before the setting existed.
        std::fs::write(
            dir.join(SETTINGS_FILE),
            r#"{ "general": { "language": "ru" } }"#,
        )
        .unwrap();
        let settings = SettingsStore::open(&dir).get();
        assert_eq!(settings.general.appearance, Appearance::System);
        assert_eq!(settings.general.language, Language::Russian);

        let store = SettingsStore::open(&dir);
        for (appearance, code) in [
            (Appearance::Light, "light"),
            (Appearance::Dark, "dark"),
            (Appearance::System, "system"),
        ] {
            let mut chosen = settings.clone();
            chosen.general.appearance = appearance;
            assert_eq!(store.set(chosen).unwrap().general.appearance, appearance);
            let written = std::fs::read_to_string(dir.join(SETTINGS_FILE)).unwrap();
            assert!(
                written.contains(&format!(r#""appearance": "{code}""#)),
                "{written}"
            );
            assert_eq!(
                SettingsStore::open(&dir).get().general.appearance,
                appearance
            );
        }

        // One from a later version with an appearance this one has not got,
        // or one spelt by hand: the system's, and the rest is kept.
        for odd in ["sepia", "", "LIGHT", " dark"] {
            std::fs::write(
                dir.join(SETTINGS_FILE),
                format!(r#"{{ "general": {{ "appearance": "{odd}", "keepRunning": false }} }}"#),
            )
            .unwrap();
            let settings = SettingsStore::open(&dir).get();
            assert_eq!(settings.general.appearance, Appearance::System, "{odd:?}");
            assert!(!settings.general.keep_running, "{odd:?}");
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn terminal_colours_follow_the_appearance_unless_a_set_was_chosen() {
        let dir = scratch();
        // A new install: nothing written, and the colours follow the appearance.
        assert_eq!(
            SettingsStore::open(&dir).get().terminal.colours,
            MATCH_APPEARANCE
        );

        // Files from before: no choice at all, and the old default, which was
        // written whether chosen or not, follow the appearance; a set picked
        // by hand stays. What else the file says is kept.
        for (terminal, expected) in [
            (r#"{ "fontSize": 15 }"#, MATCH_APPEARANCE),
            (
                r#"{ "fontSize": 15, "colours": "ember" }"#,
                MATCH_APPEARANCE,
            ),
            (r#"{ "fontSize": 15, "colours": "" }"#, MATCH_APPEARANCE),
            (r#"{ "fontSize": 15, "colours": "slate" }"#, "slate"),
            (r#"{ "fontSize": 15, "colours": "moss" }"#, "moss"),
            (r#"{ "fontSize": 15, "colours": "paper" }"#, "paper"),
        ] {
            std::fs::write(
                dir.join(SETTINGS_FILE),
                format!(r#"{{ "terminal": {terminal}, "general": {{ "keepRunning": false }} }}"#),
            )
            .unwrap();
            let settings = SettingsStore::open(&dir).get();
            assert_eq!(settings.terminal.colours, expected, "{terminal}");
            assert_eq!(settings.terminal.font_size, 15, "{terminal}");
            assert!(!settings.general.keep_running, "{terminal}");
            assert_eq!(settings.version, SETTINGS_VERSION);
            assert_eq!(
                SettingsStore::open_read_only(&dir).get().terminal.colours,
                expected,
                "the command line reads it the same way"
            );
        }

        // Ember picked by hand now is kept as Ember, read again and again.
        let store = SettingsStore::open(&dir);
        let mut chosen = store.get();
        chosen.terminal.colours = "ember".into();
        // Whatever version the page sends back, what it sends is of this one.
        chosen.version = 1;
        let kept = store.set(chosen).unwrap();
        assert_eq!(kept.terminal.colours, "ember");
        let written = std::fs::read_to_string(dir.join(SETTINGS_FILE)).unwrap();
        assert!(written.contains(r#""version": 2"#), "{written}");
        assert!(written.contains(r#""colours": "ember""#), "{written}");
        assert_eq!(SettingsStore::open(&dir).get().terminal.colours, "ember");
        assert_eq!(SettingsStore::open(&dir).get().terminal.colours, "ember");

        // And back to following the appearance.
        let mut following = kept.clone();
        following.terminal.colours = MATCH_APPEARANCE.into();
        store.set(following).unwrap();
        assert_eq!(
            SettingsStore::open(&dir).get().terminal.colours,
            MATCH_APPEARANCE
        );

        // A file from a later version is not taken for an old one.
        std::fs::write(
            dir.join(SETTINGS_FILE),
            r#"{ "version": 3, "terminal": { "colours": "ember" } }"#,
        )
        .unwrap();
        assert_eq!(SettingsStore::open(&dir).get().terminal.colours, "ember");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn vault_lock_settings_start_as_drawn_and_stay_in_range() {
        let dir = scratch();
        // A file from before the lock existed: everything as on the board.
        std::fs::write(
            dir.join(SETTINGS_FILE),
            r#"{ "general": { "menuBar": false } }"#,
        )
        .unwrap();
        let settings = SettingsStore::open(&dir).get();
        assert_eq!(settings.vault, VaultSettings::default());
        assert!(settings.vault.lock_on_sleep && settings.vault.lock_when_idle);
        assert_eq!(settings.vault.idle_minutes, 15);
        assert!(settings.vault.touch_id && settings.vault.keep_sessions);

        let store = SettingsStore::open(&dir);
        let mut wanted = settings.clone();
        wanted.vault.idle_minutes = 0;
        wanted.vault.keep_sessions = false;
        let kept = store.set(wanted.clone()).unwrap();
        assert_eq!(kept.vault.idle_minutes, 1);
        assert!(!kept.vault.keep_sessions);
        wanted.vault.idle_minutes = 100_000;
        assert_eq!(store.set(wanted).unwrap().vault.idle_minutes, 24 * 60);
        let written = std::fs::read_to_string(dir.join(SETTINGS_FILE)).unwrap();
        assert!(written.contains(r#""idleMinutes": 1440"#), "{written}");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_system_language_is_the_first_preferred_one_the_app_speaks() {
        use Language::*;
        assert_eq!(System.resolve(&["ru-RU", "en-US"]), Russian);
        assert_eq!(System.resolve(&["de-DE", "ru_RU", "en"]), Russian);
        assert_eq!(System.resolve(&["en-GB", "ru-RU"]), English);
        assert_eq!(System.resolve(&["fr-FR"]), English);
        assert_eq!(System.resolve::<&str>(&[]), English);
        assert_eq!(English.resolve(&["ru-RU"]), English);
        assert_eq!(Russian.resolve(&["en-US"]), Russian);
        assert_eq!(ChineseSimplified.resolve(&["en-US"]), ChineseSimplified);
    }

    #[test]
    fn simplified_chinese_is_chosen_and_traditional_passed_over() {
        use Language::*;
        for tag in [
            "zh",
            "zh-CN",
            "zh_CN",
            "zh-SG",
            "zh-MY",
            "zh-Hans",
            "zh-Hans-CN",
            "zh-Hans-HK",
            "zh_CN.UTF-8",
            "ZH-hans",
        ] {
            assert_eq!(System.resolve(&[tag, "ru-RU"]), ChineseSimplified, "{tag}");
        }
        for tag in [
            "zh-TW",
            "zh-HK",
            "zh-MO",
            "zh-Hant",
            "zh-Hant-TW",
            "zh_TW",
            "zh-Hant-CN",
        ] {
            assert_eq!(System.resolve(&[tag]), English, "{tag}");
            assert_eq!(
                System.resolve(&[tag, "ru-RU"]),
                Russian,
                "{tag}, then Russian"
            );
        }
        // The setting is read back as it is written.
        assert_eq!(Language::from("zh-Hans".to_owned()), ChineseSimplified);
        assert_eq!(String::from(ChineseSimplified), "zh-Hans");
        assert_eq!(Language::from("zh-Hant".to_owned()), System);
    }

    #[test]
    fn new_settings_start_as_drawn_and_old_files_read_with_them() {
        let dir = scratch();
        // A file from before these settings existed.
        std::fs::write(
            dir.join(SETTINGS_FILE),
            r#"{ "general": { "menuBar": false }, "terminal": { "fontSize": 15 }, "connections": { "useAgent": false } }"#,
        )
        .unwrap();
        let settings = SettingsStore::open(&dir).get();
        assert!(!settings.general.menu_bar, "what it knew is kept");
        assert!(settings.general.reopen_tabs);
        assert!(!settings.general.open_at_login);
        assert_eq!(settings.general.local_shell, "");
        assert!(settings.general.ask_before_closing_tab && settings.general.ask_before_quitting);
        assert!(!settings.terminal.ligatures);
        assert_eq!(settings.terminal.bell, Bell::Flash);
        assert_eq!(settings.terminal.renderer, Renderer::Auto);
        assert_eq!(
            settings.connections.agent_forwarding,
            AgentForwarding::PerHost
        );
        assert_eq!(settings.connections.new_host_key, NewHostKey::Ask);
        assert!(!settings.connections.use_agent);

        // Each is written under its own name and read back.
        let store = SettingsStore::open(&dir);
        let mut chosen = settings.clone();
        chosen.general.reopen_tabs = false;
        chosen.general.open_at_login = true;
        chosen.general.local_shell = "  /bin/bash ".into();
        chosen.general.ask_before_closing_tab = false;
        chosen.general.ask_before_quitting = false;
        chosen.terminal.ligatures = true;
        chosen.terminal.bell = Bell::Off;
        chosen.terminal.renderer = Renderer::Dom;
        chosen.connections.agent_forwarding = AgentForwarding::Never;
        chosen.connections.new_host_key = NewHostKey::Refuse;
        let kept = store.set(chosen).unwrap();
        assert_eq!(kept.general.local_shell, "/bin/bash", "trimmed");
        let written = std::fs::read_to_string(dir.join(SETTINGS_FILE)).unwrap();
        for wanted in [
            r#""reopenTabs": false"#,
            r#""openAtLogin": true"#,
            r#""localShell": "/bin/bash""#,
            r#""askBeforeClosingTab": false"#,
            r#""askBeforeQuitting": false"#,
            r#""ligatures": true"#,
            r#""bell": "off""#,
            r#""renderer": "dom""#,
            r#""agentForwarding": "never""#,
            r#""newHostKey": "refuse""#,
        ] {
            assert!(written.contains(wanted), "{wanted} in {written}");
        }
        assert_eq!(SettingsStore::open(&dir).get(), kept);
        assert_eq!(SettingsStore::open_read_only(&dir).get(), kept);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn unknown_choices_read_as_the_safe_ones() {
        let dir = scratch();
        // Values from a later version, or spelt by hand.
        for (bell, forwarding, new_key) in [
            ("chime", "always", "maybe"),
            ("", "", ""),
            ("OFF", "PerHost", "Trust"),
        ] {
            std::fs::write(
                dir.join(SETTINGS_FILE),
                format!(
                    r#"{{ "terminal": {{ "bell": "{bell}", "renderer": "{bell}", "fontSize": 15 }}, "connections": {{ "agentForwarding": "{forwarding}", "newHostKey": "{new_key}", "useAgent": false }} }}"#
                ),
            )
            .unwrap();
            let settings = SettingsStore::open(&dir).get();
            assert_eq!(settings.terminal.bell, Bell::Flash, "{bell:?}");
            // The screen is drawn as the app finds best.
            assert_eq!(settings.terminal.renderer, Renderer::Auto, "{bell:?}");
            // Forwarding the agent is never turned on by a value not understood.
            assert_eq!(
                settings.connections.agent_forwarding,
                AgentForwarding::Never,
                "{forwarding:?}"
            );
            // Nor is a host trusted without asking.
            assert_eq!(
                settings.connections.new_host_key,
                NewHostKey::Ask,
                "{new_key:?}"
            );
            assert_eq!(settings.terminal.font_size, 15);
            assert!(!settings.connections.use_agent);
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_read_only_store_follows_the_file_and_refuses_changes() {
        let dir = scratch();
        let reader = SettingsStore::open_read_only(&dir);
        let writer = SettingsStore::open(&dir);
        let mut changed = Settings::default();
        changed.connections.use_agent = false;
        writer.set(changed.clone()).unwrap();

        assert_eq!(reader.get(), changed);
        assert!(matches!(reader.set(changed), Err(Error::ReadOnly)));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn updates_are_looked_for_until_turned_off() {
        let dir = scratch();
        // A file from before the setting existed.
        std::fs::write(
            dir.join(SETTINGS_FILE),
            r#"{ "general": { "keepRunning": false } }"#,
        )
        .unwrap();
        let store = SettingsStore::open(&dir);
        assert!(store.get().general.check_updates);

        let mut off = store.get();
        off.general.check_updates = false;
        store.set(off).unwrap();
        let written = std::fs::read_to_string(dir.join(SETTINGS_FILE)).unwrap();
        assert!(written.contains(r#""checkUpdates": false"#), "{written}");
        assert!(!SettingsStore::open(&dir).get().general.check_updates);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
