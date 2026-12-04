//! The words the shell says itself: the menu bar, the menu bar item, window
//! titles, and an error shown in a menu. They come from the frontend's own
//! catalogues (`src/locales/*.json`), so that there is one place to translate
//! and one test that the languages agree; the shell reads the `native` and
//! `errors` parts of them. The syntax is i18next's, as far as it is used
//! here: `{{name}}` for a value and `_one`/`_few`/`_many`/`_other` after a key
//! for the forms of a number.

use std::sync::{OnceLock, RwLock};

use serde_json::Value;
use sshterm_core::error::Described;
use sshterm_core::settings::Language;

const EN: &str = include_str!("../../src/locales/en.json");
const RU: &str = include_str!("../../src/locales/ru.json");

static CURRENT: RwLock<Language> = RwLock::new(Language::English);

fn catalogue(language: Language) -> &'static Value {
    static EN_PARSED: OnceLock<Value> = OnceLock::new();
    static RU_PARSED: OnceLock<Value> = OnceLock::new();
    let (cell, text) = match language {
        Language::Russian => (&RU_PARSED, RU),
        _ => (&EN_PARSED, EN),
    };
    cell.get_or_init(|| serde_json::from_str(text).expect("a locale file is not valid JSON"))
}

/// The system's preferred languages, most wanted first ("ru-RU", "en-GB").
pub fn system_languages() -> Vec<String> {
    sys_locale::get_locales().collect()
}

/// Speaks the language the setting asks for from now on; returns it.
pub fn apply(setting: Language) -> Language {
    let language = setting.resolve(&system_languages());
    *CURRENT.write().unwrap_or_else(|e| e.into_inner()) = language;
    language
}

/// The language the shell speaks now: English or Russian, never "system".
pub fn current() -> Language {
    *CURRENT.read().unwrap_or_else(|e| e.into_inner())
}

/// The text of `key` in the current language, with `args` put in.
pub fn t(key: &str, args: &[(&str, &str)]) -> String {
    text(current(), key, args)
}

fn lookup<'a>(catalogue: &'a Value, key: &str) -> Option<&'a str> {
    key.split('.')
        .try_fold(catalogue, |node, part| node.get(part))?
        .as_str()
}

/// `key` in `language`, falling back to English and then to the key itself.
pub fn text(language: Language, key: &str, args: &[(&str, &str)]) -> String {
    let template = lookup(catalogue(language), key)
        .or_else(|| lookup(catalogue(Language::English), key))
        .unwrap_or(key);
    fill(template, args)
}

pub fn text_count(language: Language, key: &str, count: usize, args: &[(&str, &str)]) -> String {
    let count_text = count.to_string();
    let mut all: Vec<(&str, &str)> = vec![("count", &count_text)];
    all.extend_from_slice(args);
    let form = plural_form(language, count);
    let exact = format!("{key}_{form}");
    if lookup(catalogue(language), &exact).is_some() {
        return text(language, &exact, &all);
    }
    text(language, &format!("{key}_other"), &all)
}

pub fn error_text(language: Language, error: &Described) -> String {
    if error.code == "invalid" {
        return error.message.clone();
    }
    let key = format!("errors.{}", error.code);
    let Some(template) = lookup(catalogue(language), &key) else {
        return error.message.clone();
    };
    // The error underneath, in its own words, stands for the English reason.
    let cause = error
        .cause
        .as_deref()
        .map(|cause| error_text(language, cause));
    let mut args: Vec<(&str, &str)> = error
        .args
        .iter()
        .filter(|(name, _)| cause.is_none() || name.as_str() != "reason")
        .map(|(name, value)| (name.as_str(), value.as_str()))
        .collect();
    if let Some(cause) = &cause {
        args.push(("reason", cause.as_str()));
    }
    fill(template, &args)
}

/// The CLDR plural category of a whole number, as `Intl.PluralRules` (and so
/// i18next) names it.
pub fn plural_form(language: Language, n: usize) -> &'static str {
    match language {
        Language::Russian => {
            let (ones, tens) = (n % 10, n % 100);
            if ones == 1 && tens != 11 {
                "one"
            } else if (2..=4).contains(&ones) && !(12..=14).contains(&tens) {
                "few"
            } else {
                "many"
            }
        }
        _ => {
            if n == 1 {
                "one"
            } else {
                "other"
            }
        }
    }
}

/// Puts the values in for `{{name}}`; a name without a value stays as written.
fn fill(template: &str, args: &[(&str, &str)]) -> String {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let Some(end) = after.find("}}") else {
            out.push_str(&rest[start..]);
            return out;
        };
        let name = after[..end].split(',').next().unwrap_or_default().trim();
        match args.iter().find(|(n, _)| *n == name) {
            Some((_, value)) => out.push_str(value),
            None => out.push_str(&rest[start..start + 2 + end + 2]),
        }
        rest = &after[end + 2..];
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    use Language::{English, Russian};

    #[test]
    fn russian_numbers_take_their_three_forms() {
        let forms: Vec<_> = [0, 1, 2, 4, 5, 11, 12, 14, 21, 22, 25, 101, 111, 1000]
            .into_iter()
            .map(|n| plural_form(Russian, n))
            .collect();
        assert_eq!(
            forms,
            [
                "many", "one", "few", "few", "many", "many", "many", "many", "one", "few", "many",
                "one", "many", "many"
            ]
        );
        assert_eq!(plural_form(English, 1), "one");
        assert_eq!(plural_form(English, 0), "other");
        assert_eq!(plural_form(English, 21), "other");
    }

    #[test]
    fn values_are_put_in_and_unknown_ones_left_alone() {
        assert_eq!(fill("{{a}} → {{b}}", &[("a", "1"), ("b", "2")]), "1 → 2");
        assert_eq!(fill("{{a}} and {{c}}", &[("a", "1")]), "1 and {{c}}");
        assert_eq!(fill("{{ a, number }}", &[("a", "7")]), "7");
        assert_eq!(fill("no values", &[]), "no values");
        assert_eq!(fill("broken {{a", &[("a", "1")]), "broken {{a");
    }

    #[test]
    fn a_missing_key_falls_back_to_english_then_to_the_key() {
        assert_eq!(text(Russian, "no.such.key", &[]), "no.such.key");
        assert_eq!(text(English, "native.window.settings", &[]), "Settings");
        assert_eq!(text(Russian, "native.window.settings", &[]), "Настройки");
    }

    #[test]
    fn core_errors_are_said_by_their_code_and_unknown_ones_in_english() {
        let error = sshterm_core::Error::AuthFailed {
            user: "deploy".into(),
            host: "web-01".into(),
        }
        .describe();
        assert_eq!(
            error_text(English, &error),
            "authentication failed for deploy@web-01",
            "English says what the core says"
        );
        assert_eq!(
            error_text(Russian, &error),
            "не удалось войти как deploy@web-01"
        );

        // The reason underneath is said in the same language.
        let denied = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        let error = sshterm_core::Error::coded(
            "cannotWriteFile",
            "cannot write /tmp/key: permission denied",
            [
                ("path", "/tmp/key".into()),
                ("reason", "permission denied".into()),
            ],
        )
        .because(&sshterm_core::Error::Io(denied))
        .describe();
        assert_eq!(
            error_text(Russian, &error),
            "не удалось записать /tmp/key: отказано в доступе"
        );

        // A cause stands for `{{reason}}` even where the English gave no reason value.
        let mut bare = error.clone();
        bare.args.remove("reason");
        assert_eq!(
            error_text(Russian, &bare),
            "не удалось записать /tmp/key: отказано в доступе"
        );

        let plain = Described::plain("something only English knows");
        assert_eq!(error_text(Russian, &plain), "something only English knows");
        let unknown = Described {
            code: "noSuchCode".into(),
            ..Described::plain("the English")
        };
        assert_eq!(error_text(Russian, &unknown), "the English");
    }

    /// Every key the shell asks for is in both catalogues, in every form a
    /// number needs there.
    #[test]
    fn every_native_key_is_translated() {
        for key in crate::menu_text::KEYS {
            for language in [English, Russian] {
                assert!(
                    lookup(catalogue(language), key).is_some(),
                    "{key} is missing in {}",
                    language.code()
                );
            }
        }
        for key in crate::menu_text::COUNTED_KEYS {
            for (language, forms) in [
                (English, &["one", "other"][..]),
                (Russian, &["one", "few", "many"][..]),
            ] {
                for form in forms {
                    assert!(
                        lookup(catalogue(language), &format!("{key}_{form}")).is_some(),
                        "{key}_{form} is missing in {}",
                        language.code()
                    );
                }
            }
        }
    }
}
