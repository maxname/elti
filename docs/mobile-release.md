# Releasing the phone builds

How the iOS and Android builds are signed and published, for whoever maintains `.github/workflows/release.yml`. The pull request builds (`.github/workflows/ci.yml`: Android, Android (emulator), iOS) need none of this: they make a debug APK and a simulator build, signed by nobody.

Both jobs are in `release.yml` as `android` and `ios`, beside `desktop` and after `prepare`. The APK joins GitHub Releases as `Elti_<version>_android.apk`, with its checksum in `SHA256SUMS`, and elti.sh/download offers it; when `IOS_RELEASE` is enabled, the iOS job uploads to TestFlight separately from GitHub Releases. The jobs are shown below as they were first written; `release.yml` is the one that runs.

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

## iOS: TestFlight

What the owner does once, in the Apple Developer account and App Store Connect:

1. **Register the App ID** `sh.elti.app` (Certificates, Identifiers & Profiles › Identifiers › App IDs, explicit). No capabilities need turning on: Face ID, the Keychain and the local network need no entitlement.
2. **Create the app** in App Store Connect › Apps › New App: platform iOS, name Elti, bundle ID `sh.elti.app`, any SKU.
3. **Let the API key sign.** The App Store Connect API key the macOS release uses for notarization (`APPLE_API_KEY`, `APPLE_API_ISSUER`, `APPLE_API_PRIVATE_KEY`) can also sign and upload for iOS if it has the **Admin** role, or **App Manager** with *Access to Cloud Managed Distribution Certificate*. Xcode then makes the distribution certificate and the App Store provisioning profile by itself (automatic signing, `-allowProvisioningUpdates`). If the key cannot have that role, make an *Apple Distribution* certificate and an *App Store* provisioning profile for `sh.elti.app` by hand instead, and add them as secrets: `IOS_CERTIFICATE` (the `.p12`, base64), `IOS_CERTIFICATE_PASSWORD` and `IOS_MOBILE_PROVISION` (the `.mobileprovision`, base64), which the Tauri CLI reads.
4. **Answer export compliance** in App Store Connect when the first build arrives: Elti uses encryption (SSH) with standard algorithms. Or set `ITSAppUsesNonExemptEncryption` in `src-tauri/Info.ios.plist` once the answer is known, so that each build does not ask.
5. **Add testers** in TestFlight (internal testers need no review).

`APPLE_TEAM_ID` is the team the build is signed for. The job's first step checks that `APPLE_TEAM_ID`, `APPLE_API_KEY`, `APPLE_API_ISSUER` and `APPLE_API_PRIVATE_KEY` are set. If `IOS_RELEASE` is `true` but any of them is missing, a release builds nothing for iOS and says which ones in a notice on the run, rather than failing. A trial run still builds for the simulator, which needs none of them, and says in a notice that a release would skip the App Store build.

```yaml
  ios:
    name: Build (iOS)
    needs: prepare
    if: ${{ vars.IOS_RELEASE == 'true' }}
    runs-on: macos-26
    timeout-minutes: 60
    steps:
      - uses: actions/checkout@v7
      - uses: pnpm/action-setup@v6
      - uses: actions/setup-node@v7
        with:
          node-version: lts/*
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - uses: dtolnay/rust-toolchain@stable
        with:
          targets: aarch64-apple-ios
      - name: The API key
        env:
          KEY: ${{ secrets.APPLE_API_PRIVATE_KEY }}
        run: |
          # Where altool looks for it too.
          mkdir -p ~/private_keys
          echo "$KEY" > ~/private_keys/AuthKey_${{ secrets.APPLE_API_KEY }}.p8
          echo "APPLE_API_KEY_PATH=$HOME/private_keys/AuthKey_${{ secrets.APPLE_API_KEY }}.p8" >> "$GITHUB_ENV"
      - name: Build for the App Store
        env:
          APPLE_DEVELOPMENT_TEAM: ${{ secrets.APPLE_TEAM_ID }}
          APPLE_API_KEY: ${{ secrets.APPLE_API_KEY }}
          APPLE_API_ISSUER: ${{ secrets.APPLE_API_ISSUER }}
          # Only with a certificate and profile made by hand (step 3):
          IOS_CERTIFICATE: ${{ secrets.IOS_CERTIFICATE }}
          IOS_CERTIFICATE_PASSWORD: ${{ secrets.IOS_CERTIFICATE_PASSWORD }}
          IOS_MOBILE_PROVISION: ${{ secrets.IOS_MOBILE_PROVISION }}
        run: pnpm tauri ios build --export-method app-store-connect
      - name: Upload to TestFlight
        if: startsWith(github.ref, 'refs/tags/')
        run: |
          xcrun altool --upload-app --type ios \
            --file src-tauri/gen/apple/build/arm64/Elti.ipa \
            --apiKey "${{ secrets.APPLE_API_KEY }}" --apiIssuer "${{ secrets.APPLE_API_ISSUER }}"
```

The repository variable `IOS_RELEASE` turns the job on once the steps above are done, so that a release does not fail before then. TestFlight wants a new `CFBundleVersion` for every upload: the release's version, from `tauri.conf.json`, is used, so two uploads of the same version need the version raised first.
