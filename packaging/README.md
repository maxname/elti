# Publishing Elti packages

`current/` contains installable recipes for the initial release, 0.1.1. Edit `templates/` for future versions. The Release workflow generates all four recipes from the tag, the tagged licence and the actual build's `SHA256SUMS`. Trial builds produce a `package-manifests` artifact without publishing. On a published tag the authoritative versioned recipes are attached to GitHub Releases as `package-manifests.tar.gz`. A downstream submission failure does not unpublish the desktop binaries. Re-run the failed downstream job, not the release build.

To generate locally from a checkout of the release tag:

```sh
gh release download v0.1.1 -p SHA256SUMS
node scripts/release/packages.mjs v0.1.1 SHA256SUMS 2026-12-05 packages
```

## Homebrew (live)

The universal cask is in [maxname/homebrew-elti](https://github.com/maxname/homebrew-elti). Install with `brew install --cask maxname/elti/elti`. To allow automatic tap commits, set **HOMEBREW_TAP_TOKEN** on `maxname/elti`: a fine-grained GitHub token restricted to **Contents: read/write on maxname/homebrew-elti**. The release repository's `GITHUB_TOKEN` cannot push there. Without this secret, copy `homebrew/elti.rb` from the release attachment into `Casks/elti.rb` in the tap and commit. Do not create a new token as part of a build.

For eventual inclusion in `Homebrew/homebrew-cask`, check [acceptable casks](https://docs.brew.sh/Acceptable-Casks) first (including adoption, signing and notarization requirements). Once eligible, fork the upstream repository, put the cask under `Casks/e/elti.rb`, run `brew audit --cask --new --online elti` and `brew style`, test a clean install and uninstall on macOS, and submit the PR. Keep the tap install command on the site until upstream is available.

## WinGet (owner setup)

The workflow renders a multi-file `maxname.Elti` package using the x64 and Arm64 NSIS installers. Set **WINGET_TOKEN** on `maxname/elti`: WingetCreate currently documents a classic GitHub PAT with **public_repo** for its upstream fork and PR workflow; do not grant `delete_repo`. See [WingetCreate token setup](https://github.com/microsoft/winget-create/blob/main/doc/token.md). It is passed via `WINGET_CREATE_GITHUB_TOKEN`, not as a CLI argument. The tool download is pinned by version and digest.

With that secret every publication submits the rendered manifests through WingetCreate to `microsoft/winget-pkgs`; community review still has to pass. Without it the job emits a warning and leaves the recipes attached. For a manual first submission or retry, unpack the attachment on Windows, run `winget validate --manifest winget`, test `winget install --manifest winget`, then `wingetcreate submit winget` (interactive login). Check for an existing PR before retrying. Advertise `winget install --id maxname.Elti --exact` only once it resolves in the community registry.

## Flathub (owner submission)

The `flathub/` directory includes the manifest and AppStream metadata for `io.github.maxname.Elti`. It extracts the checksum-pinned x86_64 release AppImage during the build (no FUSE at runtime). Network, display, GPU and Secret Service access are requested; no host filesystem or `flatpak-spawn --host` access is requested. Local shells and discovery helpers consequently run inside the sandbox. Do not bypass the sandbox to make host tools work.

Install the named SDK/runtime from Flathub and run `flatpak-builder --user --install --force-clean build flathub/io.github.maxname.Elti.yml`, then `flatpak run io.github.maxname.Elti`. Check login, vault persistence, SFTP, portal file selection, Wayland and X11, and run the [Flathub linter](https://docs.flathub.org/docs/for-app-authors/linter). Follow the [submission guide](https://docs.flathub.org/docs/for-app-authors/submission/): fork `flathub/flathub`, branch from `new-pr`, add the two generated files, set `only-arches` to `["x86_64"]` in `flathub.json`, and open a PR against `new-pr`. Disclose binary repackaging. After acceptance, submit updated recipes from each release attachment to the assigned app repository.

## AUR (owner submission)

In an Arch clean chroot, copy `aur/PKGBUILD` into an empty `elti-bin` directory, inspect it and run `makepkg --verifysource`, `makepkg --syncdeps` and `namcap PKGBUILD *.pkg.tar.zst`. Install and smoke-test the GUI and `elti --version`. It repackages the checksum-pinned amd64 `.deb` payload, including the desktop entry and icons, and installs the matching MIT licence. The package manager owns upgrades.

Register an AUR account, add the maintainer's SSH public key, check the name is available, then clone `ssh://aur@aur.archlinux.org/elti-bin.git`. Copy in `PKGBUILD`, run `makepkg --printsrcinfo > .SRCINFO`, commit those two files and push to `master` per the [AUR submission guidelines](https://wiki.archlinux.org/title/AUR_submission_guidelines). Repeat with `aur/PKGBUILD` from each release attachment. Do not check in credentials or build outputs. Show AUR and Flathub on the public install page only after their packages are accepted.
