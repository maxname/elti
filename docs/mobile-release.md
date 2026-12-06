# Releasing the phone builds

How the iOS and Android builds are signed and published, for whoever maintains `.github/workflows/release.yml`. The pull request builds (`.github/workflows/ci.yml`: Android, Android (emulator), iOS) need none of this: they make a debug APK and a simulator build, signed by nobody.

The Android job is in `release.yml` as `android`, beside `desktop` and after `prepare`: the APK joins GitHub Releases as `Elti_<version>_android.apk`, with its checksum in `SHA256SUMS`, and elti.sh/download offers it. The iOS build is `testflight.yml`, which uploads to TestFlight separately from GitHub Releases. The job is shown below as it was first written; `release.yml` is the one that runs.

## Android: a signed APK

The release key was generated for this project (RSA 4096, PKCS #12, valid 10 000 days) and lives only in the repository's secrets:

| Secret | What |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | the keystore file, base64 |
| `ANDROID_KEYSTORE_PASSWORD` | its password |
| `ANDROID_KEY_ALIAS` | the key's alias |
| `ANDROID_KEY_PASSWORD` | the key's password |

Secrets cannot be read back. Every update of the app on a phone must be signed with the same key, so for Google Play turn on **Play App Signing** when the app is first uploaded: this key then becomes the *upload* key, which Google can replace if it is ever lost. For APKs handed out from GitHub Releases alone there is no such way back; keep that in mind before replacing the secrets.

`src-tauri/gen/android/app/build.gradle.kts` signs release builds when it finds the key, from the environment (`ANDROID_KEYSTORE_PATH`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`) or from a `keystore.properties` beside it (never committed). Without one, a release build is left unsigned.

```yaml
  android:
    name: Build (Android)
    needs: prepare
    runs-on: ubuntu-24.04
    timeout-minutes: 60
    steps:
      - uses: actions/checkout@v7
      - uses: pnpm/action-setup@v6
      - uses: actions/setup-node@v7
        with:
          node-version: lts/*
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - uses: actions/setup-java@v6
        with:
          distribution: temurin
          java-version: "17"
      - name: Android NDK
        run: |
          yes | "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" --licenses > /dev/null
          "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" "ndk;28.2.13676358" > /dev/null
          echo "NDK_HOME=$ANDROID_HOME/ndk/28.2.13676358" >> "$GITHUB_ENV"
      - uses: dtolnay/rust-toolchain@stable
        with:
          targets: aarch64-linux-android,armv7-linux-androideabi,x86_64-linux-android
      - name: The release key
        env:
          KEYSTORE: ${{ secrets.ANDROID_KEYSTORE_BASE64 }}
        run: |
          echo "$KEYSTORE" | base64 --decode > "$RUNNER_TEMP/elti-release.p12"
          echo "ANDROID_KEYSTORE_PATH=$RUNNER_TEMP/elti-release.p12" >> "$GITHUB_ENV"
      - name: Signed APK
        env:
          ANDROID_KEYSTORE_PASSWORD: ${{ secrets.ANDROID_KEYSTORE_PASSWORD }}
          ANDROID_KEY_ALIAS: ${{ secrets.ANDROID_KEY_ALIAS }}
          ANDROID_KEY_PASSWORD: ${{ secrets.ANDROID_KEY_PASSWORD }}
        run: pnpm tauri android build --apk --target aarch64 armv7 x86_64
      - name: Check the signature
        run: |
          apk=src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk
          "$ANDROID_HOME"/build-tools/*/apksigner verify --print-certs "$apk" | head -3
          mkdir -p release && cp "$apk" "release/Elti_${{ needs.prepare.outputs.version }}_android.apk"
      - uses: actions/upload-artifact@v7
        with:
          name: android
          path: release/
```

`pnpm tauri android build --aab` makes the bundle Google Play wants instead, signed the same way.

## iOS: TestFlight and the App Store

The iOS build has its own workflow, `.github/workflows/testflight.yml`: on each release tag, and by hand from `main`, it builds the App Store IPA, signs it in the cloud with the App Store Connect API key (Xcode makes the distribution certificate and profile itself, `-allowProvisioningUpdates`), checks it and uploads it to TestFlight with "What to Test" from `CHANGELOG.md`. Nothing of it joins the GitHub release. `docs/app-store.md` has the secrets it needs, what the owner sets up in App Store Connect once, the listing (`fastlane/`), export compliance, App Privacy, the demo host for App Review and how a version is submitted.
