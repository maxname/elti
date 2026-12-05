//! What Android's notification says while Elti keeps connections open in
//! the background (src/mobile): how many sessions and tunnels there are.
//! Plain counting and words, so that it is tested on every platform.

#![cfg_attr(not(target_os = "android"), allow(dead_code))]

use serde::Serialize;
use sshterm_core::Core;
use sshterm_core::forward::ForwardStatus;
use sshterm_core::settings::Language;

use crate::i18n;

/// What is open: shells on hosts and here, and tunnels running or starting.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Open {
    pub sessions: usize,
    pub tunnels: usize,
}

impl Open {
    pub fn count(core: &Core) -> Self {
        Self {
            sessions: core.terminals.count(),
            tunnels: core
                .forwards
                .statuses()
                .values()
                .filter(|status| {
                    matches!(
                        status,
                        ForwardStatus::Active { .. } | ForwardStatus::Starting
                    )
                })
                .count(),
        }
    }

    /// The notification's words in `language`, or `None` when nothing is
    /// open and the service should stop.
    pub fn notice(self, language: Language) -> Option<Notice> {
        let sessions = (self.sessions > 0)
            .then(|| i18n::text_count(language, "native.background.sessions", self.sessions, &[]));
        let tunnels = (self.tunnels > 0)
            .then(|| i18n::text_count(language, "native.background.tunnels", self.tunnels, &[]));
        let text = match (sessions, tunnels) {
            (None, None) => return None,
            (Some(one), None) | (None, Some(one)) => one,
            (Some(sessions), Some(tunnels)) => i18n::text(
                language,
                "native.background.both",
                &[("sessions", &sessions), ("tunnels", &tunnels)],
            ),
        };
        let say = |key: &str| i18n::text(language, key, &[]);
        Some(Notice {
            title: say("native.background.title"),
            text,
            channel: say("native.background.channel"),
            channel_text: say("native.background.channelText"),
        })
    }
}

/// What Android's notification says while connections are kept.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Notice {
    pub title: String,
    pub text: String,
    /// The notification channel's name and description in the system's settings.
    pub channel: String,
    pub channel_text: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(sessions: usize, tunnels: usize, language: Language) -> Option<String> {
        Open { sessions, tunnels }
            .notice(language)
            .map(|notice| notice.text)
    }

    #[test]
    fn nothing_open_stops_the_service() {
        assert_eq!(Open::default().notice(Language::English), None);
    }

    #[test]
    fn the_notification_counts_sessions_and_tunnels() {
        assert_eq!(text(1, 0, Language::English).unwrap(), "1 session");
        assert_eq!(text(0, 3, Language::English).unwrap(), "3 tunnels");
        assert_eq!(
            text(2, 1, Language::English).unwrap(),
            "2 sessions and 1 tunnel"
        );
        let notice = Open {
            sessions: 1,
            tunnels: 0,
        }
        .notice(Language::English)
        .unwrap();
        assert_eq!(notice.title, "Elti is keeping connections open");
        assert_eq!(notice.channel, "Connections in the background");
    }

    #[test]
    fn the_notification_speaks_the_language_with_its_plurals() {
        assert_eq!(text(1, 0, Language::Russian).unwrap(), "1 сеанс");
        assert_eq!(text(3, 0, Language::Russian).unwrap(), "3 сеанса");
        assert_eq!(
            text(5, 21, Language::Russian).unwrap(),
            "5 сеансов и 21 туннель"
        );
        assert_eq!(
            text(2, 2, Language::ChineseSimplified).unwrap(),
            "2 个会话，2 个隧道"
        );
    }
}
