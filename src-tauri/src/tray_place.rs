//! Where the menu bar item's panel goes (tray_panel.rs): under the glyph in
//! the macOS menu bar, beside the icon in the Windows system tray, on the
//! screen the icon is on and inside what that screen leaves to windows; and
//! whether a click on the icon opens it.
//!
//! Plain arithmetic on rectangles, apart from the windows, so that it is
//! tested on every platform. The caller picks the units: points on a Mac,
//! where screens of different scales sit side by side in points; pixels on
//! Windows, where the desktop is laid out in pixels.

// Only the Mac and Windows have the panel; elsewhere only the tests use this.
#![cfg_attr(not(any(target_os = "macos", windows)), allow(dead_code))]

use std::time::Duration;

/// A click on the icon this soon after the panel went away by losing the
/// keyboard is the click that took it away, not one to open it again: on
/// Windows the taskbar takes the keyboard on the press, and the icon hears
/// the click on the release, after the panel has gone.
pub const SAME_CLICK: Duration = Duration::from_millis(400);

/// Whether a click on the icon opens the panel (or closes it): it opens when
/// it is not up, unless it has just gone away on this very click.
pub fn click_opens(shown: bool, gone_by_blur_ago: Option<Duration>) -> bool {
    !shown && gone_by_blur_ago.is_none_or(|ago| ago >= SAME_CLICK)
}

/// A rectangle, `x` and `y` its top left corner, `y` growing downwards.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    pub const fn new(x: f64, y: f64, w: f64, h: f64) -> Self {
        Self { x, y, w, h }
    }

    // The Mac's only, as the alignments and spacings below are one platform's or the other's.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    /// A rectangle as a Mac gives it, from the bottom left corner of the
    /// main screen (`main_height` high) and `y` growing upwards.
    pub fn from_bottom_left(x: f64, y: f64, w: f64, h: f64, main_height: f64) -> Self {
        Self::new(x, main_height - y - h, w, h)
    }

    fn right(&self) -> f64 {
        self.x + self.w
    }

    fn bottom(&self) -> f64 {
        self.y + self.h
    }

    fn centre(&self) -> (f64, f64) {
        (self.x + self.w / 2.0, self.y + self.h / 2.0)
    }

    fn contains(&self, (x, y): (f64, f64)) -> bool {
        x >= self.x && x < self.right() && y >= self.y && y < self.bottom()
    }

    /// How far a point is from the rectangle; nought inside it.
    fn distance(&self, (x, y): (f64, f64)) -> f64 {
        let dx = (self.x - x).max(0.0).max(x - self.right());
        let dy = (self.y - y).max(0.0).max(y - self.bottom());
        dx.hypot(dy)
    }
}

/// A screen: all of it, and what is left to windows once the menu bar, the
/// Dock or the taskbar have taken theirs.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Screen {
    pub frame: Rect,
    pub work: Rect,
    /// Pixels to a point; 1 where the units are pixels already.
    pub scale: f64,
}

/// The edge of the screen the bar holding the icon runs along.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Edge {
    Top,
    Bottom,
    Left,
    Right,
}

/// How the panel lines up with the icon along the bar: its left edge with
/// the icon's, as a Mac opens the menus of the menu bar; or its middle with
/// the icon's middle, as Windows opens its flyouts from the tray.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Align {
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    Start,
    #[cfg_attr(not(windows), allow(dead_code))]
    Centre,
}

/// How the panel keeps its distance.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Spacing {
    /// From the bar (or from the icon, when the icon is out of the bar, in
    /// Windows' overflow of hidden icons).
    pub gap: f64,
    /// From the other edges of the screen.
    pub margin: f64,
}

/// The Mac: just under the menu bar, as its menus open (MenuBar.dc.html: 5
/// points under a 28-point bar, 10 from the screen's edge).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub const MAC: Spacing = Spacing {
    gap: 5.0,
    margin: 10.0,
};
/// Windows 11 keeps its flyouts 12 pixels (at 100 %) off the taskbar and the screen's edge.
#[cfg_attr(not(windows), allow(dead_code))]
pub const WINDOWS: Spacing = Spacing {
    gap: 12.0,
    margin: 12.0,
};

/// The screen the point is on (where the icon was clicked); off every
/// screen, the nearest one.
pub fn screen_at(screens: &[Screen], point: (f64, f64)) -> Option<&Screen> {
    screens
        .iter()
        .find(|s| s.frame.contains(point))
        .or_else(|| {
            screens
                .iter()
                .min_by(|a, b| a.frame.distance(point).total_cmp(&b.frame.distance(point)))
        })
}

/// The edge the bar runs along. The icon is in the bar, and the bar is
/// outside what the screen leaves to windows: the side of the work area the
/// icon is beyond. That holds for a screen with the Dock as well, which may
/// take more than the menu bar does. A taskbar that hides itself leaves the
/// whole screen to windows, and an icon in Windows' overflow of hidden icons
/// sits above the taskbar: then it is the edge nearest the icon.
pub fn bar_edge(screen: &Screen, icon: Rect) -> Edge {
    let (x, y) = icon.centre();
    let (f, w) = (screen.frame, screen.work);
    let beyond = [
        (Edge::Top, w.y - y),
        (Edge::Bottom, y - w.bottom()),
        (Edge::Left, w.x - x),
        (Edge::Right, x - w.right()),
    ]
    .into_iter()
    .filter(|(_, by)| *by > 0.0)
    .max_by(|a, b| a.1.total_cmp(&b.1));
    if let Some((edge, _)) = beyond {
        return edge;
    }
    [
        (Edge::Top, y - f.y),
        (Edge::Bottom, f.bottom() - y),
        (Edge::Left, x - f.x),
        (Edge::Right, f.right() - x),
    ]
    .into_iter()
    .min_by(|a, b| a.1.total_cmp(&b.1))
    .map_or(Edge::Top, |(edge, _)| edge)
}

/// Where the panel goes, `size` wide and high, for an icon at `icon` on
/// `screen`: its top left corner, and the height it gets (no more than the
/// screen has room for; the page scrolls the rest).
pub fn place(
    screen: &Screen,
    icon: Rect,
    (w, h): (f64, f64),
    align: Align,
    spacing: Spacing,
) -> (f64, f64, f64) {
    let work = screen.work;
    let Spacing { gap, margin } = spacing;
    let edge = bar_edge(screen, icon);
    let (cx, cy) = icon.centre();
    // Along the bar: lined up with the icon, kept on the screen.
    let along_x = |w: f64| {
        let x = match align {
            Align::Start => icon.x,
            Align::Centre => cx - w / 2.0,
        };
        clamp(x, work.x + margin, work.right() - margin - w)
    };
    let along_y = |h: f64| clamp(cy - h / 2.0, work.y + margin, work.bottom() - margin - h);
    match edge {
        Edge::Top => {
            let top = icon.bottom().max(work.y) + gap;
            let h = h.min(work.bottom() - margin - top).max(0.0);
            (along_x(w), top, h)
        }
        Edge::Bottom => {
            let bottom = icon.y.min(work.bottom()) - gap;
            let h = h.min(bottom - (work.y + margin)).max(0.0);
            (along_x(w), bottom - h, h)
        }
        Edge::Left => {
            let h = h.min(work.h - 2.0 * margin).max(0.0);
            (icon.right().max(work.x) + gap, along_y(h), h)
        }
        Edge::Right => {
            let h = h.min(work.h - 2.0 * margin).max(0.0);
            (icon.x.min(work.right()) - gap - w, along_y(h), h)
        }
    }
}

/// `value` kept between `low` and `high`; at `low` when there is no room between them.
fn clamp(value: f64, low: f64, high: f64) -> f64 {
    value.min(high).max(low)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PANEL: (f64, f64) = (330.0, 400.0);

    #[test]
    fn a_click_on_the_icon_opens_the_panel_and_the_next_one_closes_it() {
        assert!(click_opens(false, None));
        assert!(!click_opens(true, None));
        // Clicked away from the panel a while ago: the icon opens it again.
        assert!(click_opens(false, Some(Duration::from_secs(5))));
    }

    #[test]
    fn the_click_that_took_the_keyboard_away_does_not_open_it_again() {
        // Windows: the press on the icon takes the keyboard (the panel goes),
        // the release is the click the icon hears.
        assert!(!click_opens(false, Some(Duration::from_millis(80))));
        assert!(click_opens(false, Some(SAME_CLICK)));
    }

    /// A MacBook's screen in points: the menu bar 24 high, the Dock at the bottom 70.
    fn macbook() -> Screen {
        Screen {
            frame: Rect::new(0.0, 0.0, 1512.0, 982.0),
            work: Rect::new(0.0, 24.0, 1512.0, 888.0),
            scale: 2.0,
        }
    }

    /// A 1080p screen, its taskbar 48 high along `edge`.
    fn full_hd(x: f64, y: f64, edge: Edge) -> Screen {
        let frame = Rect::new(x, y, 1920.0, 1080.0);
        let work = match edge {
            Edge::Bottom => Rect::new(x, y, 1920.0, 1032.0),
            Edge::Top => Rect::new(x, y + 48.0, 1920.0, 1032.0),
            Edge::Left => Rect::new(x + 48.0, y, 1872.0, 1080.0),
            Edge::Right => Rect::new(x, y, 1872.0, 1080.0),
        };
        Screen {
            frame,
            work,
            scale: 1.0,
        }
    }

    #[test]
    fn a_macs_rectangles_are_turned_the_right_way_up() {
        // The menu bar of a 982-point screen, 24 high at its top.
        assert_eq!(
            Rect::from_bottom_left(0.0, 958.0, 1512.0, 24.0, 982.0),
            Rect::new(0.0, 0.0, 1512.0, 24.0)
        );
        // A screen above the main one has its top below nought.
        assert_eq!(
            Rect::from_bottom_left(0.0, 982.0, 1920.0, 1080.0, 982.0),
            Rect::new(0.0, -1080.0, 1920.0, 1080.0)
        );
    }

    #[test]
    fn on_a_mac_the_panel_opens_under_the_glyph_lined_up_with_its_left_edge() {
        let icon = Rect::new(1000.0, 0.0, 40.0, 24.0);
        let (x, y, h) = place(&macbook(), icon, PANEL, Align::Start, MAC);
        assert_eq!((x, y, h), (1000.0, 29.0, 400.0));
    }

    #[test]
    fn a_glyph_near_the_right_edge_keeps_the_panel_on_the_screen() {
        // As in MenuBar.dc.html: the panel stops 10 points from the edge.
        let icon = Rect::new(1450.0, 0.0, 40.0, 24.0);
        let (x, y, _) = place(&macbook(), icon, PANEL, Align::Start, MAC);
        assert_eq!((x, y), (1512.0 - 10.0 - 330.0, 29.0));
        // And one at the far left does not push it off the other side.
        let icon = Rect::new(-5.0, 0.0, 30.0, 24.0);
        let (x, _, _) = place(&macbook(), icon, PANEL, Align::Start, MAC);
        assert_eq!(x, 10.0);
    }

    #[test]
    fn the_dock_is_not_taken_for_the_bar_the_glyph_is_in() {
        // The Dock leaves a bigger inset at the bottom than the menu bar at the top.
        let screen = macbook();
        assert_eq!(
            bar_edge(&screen, Rect::new(1200.0, 0.0, 40.0, 24.0)),
            Edge::Top
        );
    }

    #[test]
    fn a_long_panel_gets_the_height_the_screen_has_and_scrolls_the_rest() {
        let icon = Rect::new(1200.0, 0.0, 40.0, 24.0);
        let (_, y, h) = place(&macbook(), icon, (330.0, 2000.0), Align::Start, MAC);
        assert_eq!(y, 29.0);
        assert_eq!(h, 912.0 - 10.0 - 29.0);
    }

    #[test]
    fn the_screen_is_the_one_the_glyph_was_clicked_on() {
        // A MacBook with a bigger screen to its right, higher up, in points.
        let left = macbook();
        let right = Screen {
            frame: Rect::new(1512.0, -200.0, 2560.0, 1440.0),
            work: Rect::new(1512.0, -175.0, 2560.0, 1415.0),
            scale: 1.0,
        };
        let screens = [left, right];
        assert_eq!(screen_at(&screens, (1300.0, 10.0)), Some(&left));
        assert_eq!(screen_at(&screens, (3000.0, -190.0)), Some(&right));
        // On the second screen's menu bar, the panel goes under it, not the first one's.
        let icon = Rect::new(3500.0, -200.0, 40.0, 25.0);
        let (x, y, _) = place(&right, icon, PANEL, Align::Start, MAC);
        assert_eq!((x, y), (3500.0, -175.0 + 5.0));
        // Right at the corner where the screens meet, it stays on the screen it is on.
        let icon = Rect::new(4060.0, -200.0, 20.0, 25.0);
        let (x, _, _) = place(&right, icon, PANEL, Align::Start, MAC);
        assert_eq!(x, 1512.0 + 2560.0 - 10.0 - 330.0);
    }

    #[test]
    fn a_point_off_every_screen_finds_the_nearest() {
        let screens = [
            full_hd(0.0, 0.0, Edge::Bottom),
            full_hd(1920.0, 0.0, Edge::Bottom),
        ];
        assert_eq!(screen_at(&screens, (4000.0, 500.0)), Some(&screens[1]));
        assert_eq!(screen_at(&screens, (-10.0, -10.0)), Some(&screens[0]));
        assert_eq!(screen_at(&[], (0.0, 0.0)), None);
    }

    #[test]
    fn on_windows_with_the_taskbar_at_the_bottom_the_panel_stands_on_it() {
        let screen = full_hd(0.0, 0.0, Edge::Bottom);
        let icon = Rect::new(1700.0, 1040.0, 32.0, 32.0);
        assert_eq!(bar_edge(&screen, icon), Edge::Bottom);
        let (x, y, h) = place(&screen, icon, PANEL, Align::Centre, WINDOWS);
        assert_eq!((x, y, h), (1716.0 - 165.0, 1032.0 - 12.0 - 400.0, 400.0));
        // Near the clock, it keeps 12 pixels off the screen's right edge.
        let icon = Rect::new(1880.0, 1040.0, 32.0, 32.0);
        let (x, _, _) = place(&screen, icon, PANEL, Align::Centre, WINDOWS);
        assert_eq!(x, 1920.0 - 12.0 - 330.0);
    }

    #[test]
    fn with_the_taskbar_at_the_top_it_hangs_under_it() {
        let screen = full_hd(0.0, 0.0, Edge::Top);
        let icon = Rect::new(1700.0, 8.0, 32.0, 32.0);
        assert_eq!(bar_edge(&screen, icon), Edge::Top);
        let (x, y, _) = place(&screen, icon, PANEL, Align::Centre, WINDOWS);
        assert_eq!((x, y), (1716.0 - 165.0, 48.0 + 12.0));
    }

    #[test]
    fn with_the_taskbar_at_a_side_it_stands_beside_it_level_with_the_icon() {
        let left = full_hd(0.0, 0.0, Edge::Left);
        let icon = Rect::new(8.0, 900.0, 32.0, 32.0);
        assert_eq!(bar_edge(&left, icon), Edge::Left);
        let (x, y, _) = place(&left, icon, PANEL, Align::Centre, WINDOWS);
        // Level with the icon's middle, but not past the bottom of the screen.
        assert_eq!((x, y), (48.0 + 12.0, 1080.0 - 12.0 - 400.0));
        let right = full_hd(0.0, 0.0, Edge::Right);
        let icon = Rect::new(1880.0, 300.0, 32.0, 32.0);
        assert_eq!(bar_edge(&right, icon), Edge::Right);
        let (x, y, _) = place(&right, icon, PANEL, Align::Centre, WINDOWS);
        assert_eq!((x, y), (1872.0 - 12.0 - 330.0, 316.0 - 200.0));
    }

    #[test]
    fn a_taskbar_that_hides_itself_is_found_by_where_the_icon_is() {
        // Hidden, the taskbar leaves the whole screen to windows.
        let mut screen = full_hd(0.0, 0.0, Edge::Bottom);
        screen.work = screen.frame;
        let icon = Rect::new(1700.0, 1040.0, 32.0, 32.0);
        assert_eq!(bar_edge(&screen, icon), Edge::Bottom);
        let (_, y, _) = place(&screen, icon, PANEL, Align::Centre, WINDOWS);
        assert_eq!(y, 1040.0 - 12.0 - 400.0);
    }

    #[test]
    fn an_icon_in_the_overflow_of_hidden_icons_gets_the_panel_above_it() {
        // The overflow opens above the taskbar; the panel goes above the icon in it.
        let screen = full_hd(0.0, 0.0, Edge::Bottom);
        let icon = Rect::new(1600.0, 960.0, 32.0, 32.0);
        let (_, y, _) = place(&screen, icon, PANEL, Align::Centre, WINDOWS);
        assert_eq!(y, 960.0 - 12.0 - 400.0);
    }

    #[test]
    fn a_second_screen_on_the_left_has_negative_coordinates_and_its_own_taskbar() {
        let main = full_hd(0.0, 0.0, Edge::Bottom);
        let second = full_hd(-1920.0, 0.0, Edge::Bottom);
        let screens = [main, second];
        let icon = Rect::new(-200.0, 1040.0, 32.0, 32.0);
        let screen = screen_at(&screens, (-184.0, 1056.0)).copied();
        assert_eq!(screen, Some(second));
        let (x, y, _) = place(&second, icon, PANEL, Align::Centre, WINDOWS);
        assert_eq!((x, y), (-184.0 - 165.0, 1032.0 - 12.0 - 400.0));
    }

    #[test]
    fn a_screen_too_small_for_the_panel_still_gets_it_at_its_corner() {
        let screen = Screen {
            frame: Rect::new(0.0, 0.0, 300.0, 200.0),
            work: Rect::new(0.0, 0.0, 300.0, 160.0),
            scale: 1.0,
        };
        let icon = Rect::new(250.0, 165.0, 30.0, 30.0);
        let (x, y, h) = place(&screen, icon, PANEL, Align::Centre, WINDOWS);
        assert_eq!(x, 12.0);
        assert_eq!(h, 160.0 - 12.0 - 12.0);
        assert_eq!(y, 12.0);
    }
}
