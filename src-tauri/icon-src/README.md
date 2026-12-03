# Icon masters

Three 1024 px cuts of the same picture. The glyph is never redrawn or rescaled by hand: each cut is a crop of the original artwork.

- `macos.png`: the tile at 824 px on a 1024 px canvas, macOS corner shape, soft shadow. Source for `icon.icns` and the plain PNGs.
- `windows.png`: the tile edge to edge, rounded corners, no shadow. Source for `icon.ico` and the `Square*Logo.png` / `StoreLogo.png` set.
- `ios.png`: the full square with no corners; iOS and Android cut their own shape.

To rebuild `src-tauri/icons`, from the project root:

```bash
pnpm tauri icon src-tauri/icon-src/macos.png --ios-color "#16141B"
pnpm tauri icon src-tauri/icon-src/windows.png -o /tmp/elti-icons-windows
pnpm tauri icon src-tauri/icon-src/ios.png --ios-color "#16141B" -o /tmp/elti-icons-ios
cp /tmp/elti-icons-windows/icon.ico /tmp/elti-icons-windows/Square*Logo.png /tmp/elti-icons-windows/StoreLogo.png src-tauri/icons/
rm -rf src-tauri/icons/ios src-tauri/icons/android
cp -R /tmp/elti-icons-ios/ios /tmp/elti-icons-ios/android src-tauri/icons/
```

The menu bar icon (`src-tauri/icons/tray.png`) is a template image: the glyph cut out of `ios.png` in black on clear, 36 px for an 18 pt bar item. To rebuild it:

```bash
swift src-tauri/icon-src/tray-template.swift src-tauri/icon-src/ios.png src-tauri/icons/tray.png 36
```
