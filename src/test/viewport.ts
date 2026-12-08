// The window's width, for tests of what is laid out by it (src/lib/layout.ts):
// a phone (390), a tablet (820, 1180), a desktop window (jsdom's own 1024).

const natural = window.innerWidth;

/** Makes the window `width` wide and says so, as a turned device or a resized window does. */
export function setWindowWidth(width: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  window.dispatchEvent(new Event("resize"));
}

/** Back to jsdom's own width. */
export function resetWindowWidth() {
  setWindowWidth(natural);
}

export const PHONE = 390;
export const TABLET_UPRIGHT = 820;
export const TABLET_SIDEWAYS = 1180;
