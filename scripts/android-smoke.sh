#!/usr/bin/env bash
# The debug APK on a running emulator (CI: the "Android (emulator)" job):
# Elti installs, starts, is still running after a while, wrote no crash to
# the log, and made its vault with the master key sealed by the Android
# Keystore (src-tauri/src/mobile/android.rs).
#
#   scripts/android-smoke.sh path/to/app-universal-debug.apk
set -euo pipefail

apk=$1
app=sh.elti.app

adb wait-for-device
adb install -r "$apk"
adb logcat -c
adb shell am start -W -n "$app/.MainActivity"

# The vault is made when the core starts; give a cold emulator its time.
sealed=""
for _ in $(seq 1 60); do
  sealed=$(adb shell run-as "$app" find . -name master.key.sealed 2>/dev/null | tr -d '\r' || true)
  [ -n "$sealed" ] && break
  sleep 2
done

log=$(adb logcat -d)
pid=$(adb shell pidof "$app" | tr -d '\r' || true)

fail=0
if [ -z "$pid" ]; then
  echo "::error title=Android smoke::Elti is not running"
  fail=1
fi
if grep -E "FATAL EXCEPTION|panicked at|Elti could not start" <<<"$log"; then
  echo "::error title=Android smoke::Elti crashed (above)"
  fail=1
fi
if [ -z "$sealed" ]; then
  echo "::error title=Android smoke::no master.key.sealed: the vault's key was not sealed with the Keystore"
  fail=1
else
  echo "sealed master key: $sealed"
fi
if [ "$fail" -ne 0 ]; then
  grep -E " (E|W) |RustStdoutStderr|sh.elti.app" <<<"$log" | tail -200 || true
  exit 1
fi
echo "Elti is up (pid $pid), its vault open."
