#!/usr/bin/env bash
# The debug APK on a running emulator (CI: the "Android (emulator)" job):
# Elti installs, starts, is still running after a while, wrote no crash to
# the log, and made its vault with the master key sealed by the Android
# Keystore (src-tauri/src/mobile/android.rs).
#
# With SSHD_PORT set (a test sshd on the runner), it then opens a host in
# Elti and runs commands in it (scripts/android-e2e.mjs), and checks on the
# server (the `sshd` container) that they ran.
#
#   scripts/android-smoke.sh path/to/app-universal-debug.apk
set -euo pipefail

apk=$1
app=sh.elti.app

adb wait-for-device
adb install -r "$apk"
# Elti asks for notifications when the first session opens (the background
# service); the system's dialog would take the keyboard from the e2e.
adb shell pm grant "$app" android.permission.POST_NOTIFICATIONS || true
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

if [ -n "${SSHD_PORT:-}" ]; then
  if ! node scripts/android-e2e.mjs "$pid"; then
    adb logcat -d | grep -E " (E|W) |RustStdoutStderr|sh.elti.app" | tail -200 || true
    exit 1
  fi
  if ! docker exec sshd test -f /tmp/elti-e2e; then
    echo "::error title=Android e2e::the command typed in Elti did not run on the server (no /tmp/elti-e2e)"
    exit 1
  fi
  echo "The command typed in Elti ran on the server."
fi
