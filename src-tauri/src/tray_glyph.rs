//! The glyph of the icon in the Windows system tray. A Mac draws the menu
//! bar item from a template, black with its shape in the alpha, and colours
//! it to suit the bar itself; Windows draws an icon as it is given. So the
//! same glyph is drawn in the taskbar's own colour for its icons: white on a
//! dark taskbar, black on a light one (Settings › Personalization › Colors ›
//! "Choose your default Windows mode", `SystemUsesLightTheme`), and drawn
//! again when that changes (tray.rs). Kept apart from tray.rs so that it is
//! tested on every platform.

// Only Windows draws it; elsewhere only the tests do.
#![cfg_attr(not(windows), allow(dead_code))]

use tauri::image::Image;

/// The glyph as the menu bar of a Mac takes it: black, its shape in the alpha.
pub const TEMPLATE: &[u8] = include_bytes!("../icons/tray.png");

/// Where Windows keeps whether the taskbar is light, under HKEY_CURRENT_USER.
pub const PERSONALIZE: &str = r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";
pub const SYSTEM_USES_LIGHT_THEME: &str = "SystemUsesLightTheme";

/// Whether the taskbar is light, from `SystemUsesLightTheme`; never written,
/// it is dark, as Windows 10 and 11 start.
pub fn light_taskbar(value: Option<u32>) -> bool {
    value.is_some_and(|v| v != 0)
}

/// The colour of the glyph on the taskbar, as Windows draws its own icons there.
pub fn ink(light_taskbar: bool) -> [u8; 3] {
    if light_taskbar {
        [0x00, 0x00, 0x00]
    } else {
        [0xff, 0xff, 0xff]
    }
}

/// The pixels of `rgba` in `ink`, each as opaque as it was: the shape kept.
pub fn tinted(rgba: &[u8], ink: [u8; 3]) -> Vec<u8> {
    let (pixels, _) = rgba.as_chunks::<4>();
    pixels
        .iter()
        .flat_map(|pixel| [ink[0], ink[1], ink[2], pixel[3]])
        .collect()
}

/// The glyph for a light or a dark taskbar.
pub fn glyph(light_taskbar: bool) -> tauri::Result<Image<'static>> {
    let template = Image::from_bytes(TEMPLATE)?;
    Ok(Image::new_owned(
        tinted(template.rgba(), ink(light_taskbar)),
        template.width(),
        template.height(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_template_is_black_with_its_shape_in_the_alpha() {
        let template = Image::from_bytes(TEMPLATE).unwrap();
        let (pixels, _) = template.rgba().as_chunks::<4>();
        assert!(pixels.iter().any(|p| p[3] == 0xff), "something is drawn");
        assert!(pixels.iter().any(|p| p[3] == 0), "and something is not");
        for p in pixels.iter().filter(|p| p[3] > 0) {
            assert_eq!(&p[..3], [0, 0, 0], "a drawn pixel is black");
        }
    }

    #[test]
    fn a_dark_taskbar_gets_a_white_glyph_and_a_light_one_a_black_glyph() {
        for light in [false, true] {
            let glyph = glyph(light).unwrap();
            let template = Image::from_bytes(TEMPLATE).unwrap();
            assert_eq!(
                (glyph.width(), glyph.height()),
                (template.width(), template.height())
            );
            let (drawn_pixels, _) = glyph.rgba().as_chunks::<4>();
            let (shape_pixels, _) = template.rgba().as_chunks::<4>();
            for (drawn, shape) in drawn_pixels.iter().zip(shape_pixels) {
                assert_eq!(drawn[3], shape[3], "the shape is the template's");
                if drawn[3] > 0 {
                    assert_eq!(&drawn[..3], ink(light));
                }
            }
        }
        assert_eq!(ink(false), [0xff, 0xff, 0xff]);
        assert_eq!(ink(true), [0x00, 0x00, 0x00]);
    }

    #[test]
    fn the_taskbar_is_dark_unless_windows_says_it_is_light() {
        assert!(!light_taskbar(None));
        assert!(!light_taskbar(Some(0)));
        assert!(light_taskbar(Some(1)));
    }

    #[test]
    fn tinting_keeps_each_pixel_as_opaque_as_it_was() {
        let rgba = [10, 20, 30, 0, 0, 0, 0, 128, 0, 0, 0, 255];
        assert_eq!(
            tinted(&rgba, [255, 255, 255]),
            [255, 255, 255, 0, 255, 255, 255, 128, 255, 255, 255, 255]
        );
    }
}
