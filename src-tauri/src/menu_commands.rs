//! The View and Help menus of the macOS menu bar, as the main window says
//! them. The commands, their names in the language shown and their keys are
//! the frontend's (src/lib/commands.ts over src/lib/shortcuts.ts): it hands
//! the list over once it is up and again when the language changes
//! (`menu_commands`), and the shell keeps no list of its own to fall behind.
//! A click on an item goes back as its id (`menu`, to the window in front),
//! and the frontend does what the id names.
//!
//! What comes from a page is checked before it becomes a menu: ids of the
//! commands' own kind, titles of a sane length, accelerators the menu bar
//! can read. Tauri drops an accelerator it cannot read without a word, which
//! would leave an item without its key and nobody the wiser; here it is
//! logged, and the test at the bottom reads the very list the frontend sends
//! (menu_commands.fixture.json, which src/lib/commands.test.ts keeps equal to
//! what the frontend builds).
//!
//! Kept apart from the code that builds the system menu (`menu.rs`, macOS
//! only), so that it is tested on every platform.

// Off macOS only the tests read the list: there is no menu bar to put it in.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use std::sync::Mutex;

use serde::Deserialize;
use tauri::AppHandle;

/// Ids of the commands start with this, so that the menu's handler can tell
/// them from the shell's own items and send them to the window in front.
pub const PREFIX: &str = "cmd:";

/// More than any menu of ours will hold; a page gone wrong is cut here.
const MAX_ITEMS: usize = 48;
const MAX_TITLE: usize = 80;

/// One line of a menu.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Entry {
    /// A command of the frontend's, with the key that also runs it.
    Item {
        id: String,
        label: String,
        #[serde(default)]
        accelerator: Option<String>,
    },
    Separator,
    /// The system's own Enter Full Screen, which it renames as the window goes in and out.
    FullScreen {
        label: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Section {
    pub title: String,
    pub items: Vec<Entry>,
}

/// The two menus the frontend fills.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Spec {
    pub view: Section,
    pub help: Section,
}

static CURRENT: Mutex<Option<Spec>> = Mutex::new(None);

/// The menus last handed over, checked; none until the main window is up.
pub fn current() -> Option<Spec> {
    CURRENT.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Keeps `spec`, checked, for the menu bar; false when it is what was kept already.
pub fn keep(spec: Spec) -> bool {
    let spec = checked(spec);
    let mut current = CURRENT.lock().unwrap_or_else(|e| e.into_inner());
    if current.as_ref() == Some(&spec) {
        return false;
    }
    *current = Some(spec);
    true
}

/// Whether a menu item's id is a command of the frontend's.
pub fn is_command(id: &str) -> bool {
    id.strip_prefix(PREFIX).is_some_and(|name| {
        !name.is_empty() && name.len() <= 40 && name.chars().all(|c| c.is_ascii_alphanumeric())
    })
}

/// A title as the menu shows it: one line, of a length a menu can hold.
fn title(text: &str) -> String {
    let line: String = text
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_TITLE)
        .collect();
    line.trim().to_owned()
}

const MODIFIERS: &[&str] = &["Cmd", "Ctrl", "Alt", "Shift", "CmdOrCtrl"];
/// Keys by their `KeyboardEvent.code`, which is what src/lib/shortcuts.ts
/// names them by and what the menu bar reads (muda's accelerator parser).
const NAMED_KEYS: &[&str] = &[
    "Equal",
    "Minus",
    "Comma",
    "Period",
    "Slash",
    "Backslash",
    "Semicolon",
    "Quote",
    "Backquote",
    "BracketLeft",
    "BracketRight",
    "Tab",
    "Enter",
    "Escape",
    "Space",
    "Backspace",
    "Delete",
    "Home",
    "End",
    "PageUp",
    "PageDown",
    "ArrowLeft",
    "ArrowRight",
    "ArrowUp",
    "ArrowDown",
];

fn is_key(key: &str) -> bool {
    let one = |prefix: &str, fits: fn(char) -> bool| {
        key.strip_prefix(prefix).is_some_and(|rest| {
            let mut chars = rest.chars();
            matches!((chars.next(), chars.next()), (Some(c), None) if fits(c))
        })
    };
    let function = key
        .strip_prefix('F')
        .and_then(|n| n.parse::<u8>().ok())
        .is_some_and(|n| (1..=24).contains(&n) && key.len() <= 3);
    one("Key", |c| c.is_ascii_uppercase())
        || one("Digit", |c| c.is_ascii_digit())
        || function
        || NAMED_KEYS.contains(&key)
}

/// Whether the menu bar can read `accelerator`: held keys, each once, then
/// one key by its code ("Cmd+Shift+KeyD"). A key alone is not one: a menu
/// would take a letter from every field.
pub fn is_accelerator(accelerator: &str) -> bool {
    let mut parts: Vec<&str> = accelerator.split('+').collect();
    let Some(key) = parts.pop() else {
        return false;
    };
    let mut seen: Vec<&str> = Vec::new();
    for held in &parts {
        if !MODIFIERS.contains(held) || seen.contains(held) {
            return false;
        }
        seen.push(held);
    }
    // Shift alone types a capital.
    let holds = parts.iter().any(|held| *held != "Shift");
    holds && is_key(key)
}

fn checked_section(section: Section, seen: &mut Vec<String>) -> Section {
    let mut items: Vec<Entry> = Vec::new();
    let mut full_screen = false;
    for entry in section.items.into_iter().take(MAX_ITEMS) {
        match entry {
            Entry::Item {
                id,
                label,
                accelerator,
            } => {
                let label = title(&label);
                if !is_command(&id) || label.is_empty() || seen.contains(&id) {
                    log::warn!("a menu item of the page's was left out: {id:?}");
                    continue;
                }
                let accelerator = accelerator.filter(|keys| {
                    let good = is_accelerator(keys) && !seen.contains(keys);
                    if !good {
                        log::warn!("the menu item {id} goes without its keys: {keys:?}");
                    }
                    good
                });
                seen.push(id.clone());
                seen.extend(accelerator.clone());
                items.push(Entry::Item {
                    id,
                    label,
                    accelerator,
                });
            }
            // No line at the top, and no two in a row.
            Entry::Separator => {
                if !matches!(items.last(), None | Some(Entry::Separator)) {
                    items.push(Entry::Separator);
                }
            }
            Entry::FullScreen { label } => {
                let label = title(&label);
                if !full_screen && !label.is_empty() {
                    full_screen = true;
                    items.push(Entry::FullScreen { label });
                }
            }
        }
    }
    // Nor a line at the bottom.
    if items.last() == Some(&Entry::Separator) {
        items.pop();
    }
    Section {
        title: title(&section.title),
        items,
    }
}

/// `spec` as the menu bar may show it: what cannot be an item is left out,
/// keys the menu bar cannot read (or that an item above has) are dropped
/// from their item, which stays.
pub fn checked(spec: Spec) -> Spec {
    // Ids and accelerators both: an id twice would run one command from two
    // items, an accelerator twice would only ever reach the first.
    let mut seen = Vec::new();
    let view = checked_section(spec.view, &mut seen);
    let help = checked_section(spec.help, &mut seen);
    Spec { view, help }
}

/// Whether the system's Enter Full Screen is in the View menu (then the
/// Window menu leaves it out).
pub fn has_full_screen(spec: &Spec) -> bool {
    spec.view
        .items
        .iter()
        .any(|entry| matches!(entry, Entry::FullScreen { .. }))
}

/// The main window hands over the View and Help menus: now, and when the
/// language changes. Only a Mac has a menu bar to put them in.
#[tauri::command]
pub fn menu_commands(app: AppHandle, spec: Spec) {
    #[cfg(target_os = "macos")]
    if keep(spec) {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Err(e) = crate::menu::build(&handle) {
                log::error!("the menu bar could not be rebuilt: {e}");
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, spec);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What the frontend hands over on a Mac, in English: src/lib/commands.test.ts
    /// fails when this file is not what `menuSpec` builds.
    const FIXTURE: &str = include_str!("menu_commands.fixture.json");

    fn fixture() -> Spec {
        serde_json::from_str(FIXTURE).expect("the fixture is not a menu spec")
    }

    fn item(section: &Section, id: &str) -> (String, Option<String>) {
        section
            .items
            .iter()
            .find_map(|entry| match entry {
                Entry::Item {
                    id: this,
                    label,
                    accelerator,
                } if this == id => Some((label.clone(), accelerator.clone())),
                _ => None,
            })
            .unwrap_or_else(|| panic!("{id} is not in the {} menu", section.title))
    }

    #[test]
    fn the_frontends_list_passes_the_check_whole() {
        let spec = fixture();
        assert_eq!(checked(spec.clone()), spec, "the check changed the list");
        for section in [&spec.view, &spec.help] {
            assert!(!section.title.is_empty());
            for entry in &section.items {
                if let Entry::Item {
                    id, accelerator, ..
                } = entry
                {
                    assert!(is_command(id), "{id}");
                    if let Some(keys) = accelerator {
                        assert!(is_accelerator(keys), "{id}: {keys}");
                    }
                }
            }
        }
    }

    #[test]
    fn the_view_menu_has_its_items_and_their_keys() {
        let spec = fixture();
        assert_eq!(spec.view.title, "View");
        let keys = |id: &str| item(&spec.view, id).1;
        assert_eq!(
            item(&spec.view, "cmd:splitRight"),
            ("Split Right".into(), Some("Cmd+KeyD".into()))
        );
        assert_eq!(keys("cmd:splitDown").as_deref(), Some("Cmd+Shift+KeyD"));
        assert_eq!(
            keys("cmd:nextTab").as_deref(),
            Some("Cmd+Shift+BracketRight")
        );
        assert_eq!(
            keys("cmd:previousTab").as_deref(),
            Some("Cmd+Shift+BracketLeft")
        );
        // No key of its own: the list opens from the menu, the strip and the palette.
        assert_eq!(keys("cmd:allTabs"), None);
        assert_eq!(keys("cmd:find").as_deref(), Some("Cmd+KeyF"));
        assert_eq!(keys("cmd:clearTerminal").as_deref(), Some("Cmd+Alt+KeyK"));
        assert_eq!(keys("cmd:palette").as_deref(), Some("Cmd+KeyK"));
        // The terminal's text without Shift, the whole interface with it.
        assert_eq!(keys("cmd:fontBigger").as_deref(), Some("Cmd+Equal"));
        assert_eq!(keys("cmd:fontSmaller").as_deref(), Some("Cmd+Minus"));
        assert_eq!(keys("cmd:fontReset").as_deref(), Some("Cmd+Digit0"));
        assert_eq!(keys("cmd:zoomIn").as_deref(), Some("Cmd+Shift+Equal"));
        assert_eq!(keys("cmd:zoomOut").as_deref(), Some("Cmd+Shift+Minus"));
        assert_eq!(keys("cmd:zoomReset").as_deref(), Some("Cmd+Shift+Digit0"));
        assert!(has_full_screen(&spec));
    }

    #[test]
    fn the_help_menu_has_the_shortcuts_the_docs_and_the_issues() {
        let spec = fixture();
        assert_eq!(spec.help.title, "Help");
        assert_eq!(item(&spec.help, "cmd:shortcuts").0, "Keyboard Shortcuts");
        assert_eq!(item(&spec.help, "cmd:docs").0, "Elti Documentation");
        assert_eq!(item(&spec.help, "cmd:reportIssue").0, "Report an Issue…");
    }

    #[test]
    fn no_two_items_share_an_id_or_keys() {
        let spec = fixture();
        let mut ids = Vec::new();
        let mut keys = Vec::new();
        for entry in spec.view.items.iter().chain(&spec.help.items) {
            if let Entry::Item {
                id, accelerator, ..
            } = entry
            {
                assert!(!ids.contains(id), "{id} twice");
                ids.push(id.clone());
                if let Some(accelerator) = accelerator {
                    assert!(!keys.contains(accelerator), "{accelerator} twice");
                    keys.push(accelerator.clone());
                }
            }
        }
        // Nor the keys of the menus the shell builds itself (menu.rs).
        let own = include_str!("menu.rs");
        for taken in ["CmdOrCtrl+T", "CmdOrCtrl+W", "CmdOrCtrl+,", "CmdOrCtrl+Q"] {
            assert!(own.contains(taken), "menu.rs no longer has {taken}");
        }
        for taken in [
            "Cmd+KeyT",
            "Cmd+KeyW",
            "Cmd+Comma",
            "Cmd+KeyQ",
            "Cmd+Shift+KeyE",
        ] {
            assert!(!keys.iter().any(|k| k == taken), "{taken} is the shell's");
        }
    }

    #[test]
    fn accelerators_are_held_keys_and_one_key_by_its_code() {
        for good in [
            "Cmd+KeyD",
            "Cmd+Shift+KeyD",
            "Cmd+Alt+KeyK",
            "Cmd+Ctrl+KeyL",
            "CmdOrCtrl+Equal",
            "Cmd+Shift+Digit0",
            "Cmd+Shift+BracketRight",
            "Ctrl+Tab",
            "Cmd+F5",
        ] {
            assert!(is_accelerator(good), "{good}");
        }
        for bad in [
            "",
            "KeyD",
            "Shift+KeyD",
            "Cmd+",
            "Cmd+Cmd+KeyD",
            "Cmd+D",
            "Cmd+Keyd",
            "Cmd+KeyDD",
            "Cmd+Digit10",
            "Cmd+F25",
            "Meta+KeyD",
            "Cmd+Plus",
            "Cmd + KeyD",
        ] {
            assert!(!is_accelerator(bad), "{bad:?}");
        }
    }

    #[test]
    fn what_cannot_be_an_item_is_left_out_and_bad_keys_are_dropped() {
        let entry = |id: &str, label: &str, keys: Option<&str>| Entry::Item {
            id: id.into(),
            label: label.into(),
            accelerator: keys.map(str::to_owned),
        };
        let spec = Spec {
            view: Section {
                title: " View\n".into(),
                items: vec![
                    Entry::Separator,
                    entry("cmd:splitRight", "Split Right", Some("Cmd+KeyD")),
                    // The shell's own ids are not the page's to put in a menu.
                    entry("quit", "Quit", None),
                    entry("tray:open", "Open", None),
                    entry("cmd:", "Nothing", None),
                    entry("cmd:has space", "Spaced", None),
                    entry("cmd:empty", "  ", None),
                    Entry::Separator,
                    Entry::Separator,
                    // Twice: the second is left out.
                    entry("cmd:splitRight", "Again", None),
                    // Keys the menu bar cannot read, and keys taken above.
                    entry("cmd:find", "Find…", Some("Cmd+Plus")),
                    entry("cmd:other", "Other", Some("Cmd+KeyD")),
                    Entry::FullScreen {
                        label: "Enter Full Screen".into(),
                    },
                    Entry::FullScreen {
                        label: "Again".into(),
                    },
                    Entry::Separator,
                ],
            },
            help: Section {
                title: "Help".into(),
                items: vec![entry("cmd:docs", &"x".repeat(500), Some("Cmd+KeyD"))],
            },
        };
        let checked = checked(spec);
        assert_eq!(checked.view.title, "View");
        assert_eq!(
            checked.view.items,
            vec![
                entry("cmd:splitRight", "Split Right", Some("Cmd+KeyD")),
                Entry::Separator,
                entry("cmd:find", "Find…", None),
                entry("cmd:other", "Other", None),
                Entry::FullScreen {
                    label: "Enter Full Screen".into()
                },
            ]
        );
        // Long titles are cut; keys taken in the other menu are dropped here too.
        assert_eq!(
            checked.help.items,
            vec![entry("cmd:docs", &"x".repeat(MAX_TITLE), None)]
        );
    }

    #[test]
    fn a_long_list_is_cut() {
        let items = (0..500)
            .map(|n| Entry::Item {
                id: format!("cmd:n{n}"),
                label: format!("Item {n}"),
                accelerator: None,
            })
            .collect();
        let spec = Spec {
            view: Section {
                title: "View".into(),
                items,
            },
            help: Section {
                title: "Help".into(),
                items: Vec::new(),
            },
        };
        assert_eq!(checked(spec).view.items.len(), MAX_ITEMS);
    }

    #[test]
    fn a_list_is_kept_once() {
        // Another test may have kept one: this one is its own.
        let mut spec = fixture();
        spec.help.title = "Help, kept once".into();
        assert!(keep(spec.clone()));
        assert!(!keep(spec.clone()), "the same list rebuilt the menu bar");
        assert_eq!(current(), Some(spec));
    }

    #[test]
    fn the_spec_reads_as_the_frontend_writes_it() {
        let spec: Spec = serde_json::from_value(serde_json::json!({
            "view": { "title": "View", "items": [
                { "kind": "item", "id": "cmd:find", "label": "Find…", "accelerator": "Cmd+KeyF" },
                { "kind": "separator" },
                { "kind": "item", "id": "cmd:allTabs", "label": "Show All Tabs" },
                { "kind": "fullScreen", "label": "Enter Full Screen" }
            ] },
            "help": { "title": "Help", "items": [] }
        }))
        .unwrap();
        assert_eq!(spec.view.items.len(), 4);
        assert_eq!(spec.view.items[1], Entry::Separator);
        assert!(has_full_screen(&spec));
    }
}
