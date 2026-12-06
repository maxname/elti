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
# adb's link to the emulator drops now and then on the runners: a command
# exits 255 with nothing said, or with "device offline". Every adb call here
# goes through `adb_r`, which reconnects and tries again; when adb stays
# gone it says so with `adb devices` and leaves ADB_LOST (default
# .adb-lost), so that the workflow can run the whole check again on a fresh
# emulator. A check that fails with adb there fails as before.
#
#   scripts/android-smoke.sh path/to/app-universal-debug.apk
set -euo pipefail

apk=$1
app=sh.elti.app
lost=${ADB_LOST:-.adb-lost}
rm -f "$lost"

# The script's own stderr, for adb_r's messages even when a caller hides
# the command's.
exec 3>&2

# adb "$@", tried again up to 5 times when the link to the device fails:
# exit 255 (adb's code for a lost link, and for a shell that ended without
# its exit status), or "device offline" and the like. Anything else, such as
# `pidof` finding no process, is the command's own answer and comes back
# at once. Its output comes out when it is done.
adb_r() {
  local try rc err out
  err=$(mktemp)
  for try in 1 2 3 4 5; do
    rc=0
    out=$(adb "$@" 2>"$err") || rc=$?
    if [ "$rc" -eq 0 ] || { [ "$rc" -ne 255 ] &&
      ! grep -qiE "device offline|no devices|device '.*' not found|device not found|error: closed|protocol fault|connection reset|cannot connect to daemon" "$err"; }; then
      [ -z "$out" ] || printf '%s\n' "$out"
      cat "$err" >&2
      rm -f "$err"
      return "$rc"
    fi
    echo "adb $1: lost the device (exit $rc, try $try of 5) $(tr '\n' ' ' <"$err")" >&3
    [ "$try" -eq 5 ] && break
    adb reconnect offline >/dev/null 2>&1 || true
    timeout 60 adb wait-for-device >/dev/null 2>&1 || true
    sleep $((try * 3))
  done
  rm -f "$err"
  touch "$lost"
  {
    echo "::error title=Android smoke::adb lost the emulator: \`adb $*\` failed 5 times (exit $rc). Not a failure of Elti."
    echo "adb devices:"
    adb devices -l 2>&1 || true
  } >&3
  return 255
}

# Stops the script if adb_r gave up in a command whose failure is let pass.
die_if_lost() {
  [ ! -e "$lost" ] || exit 255
}

timeout 120 adb wait-for-device || { echo "::error title=Android smoke::no device"; adb devices -l || true; touch "$lost"; exit 255; }
adb_r install -r "$apk"
# Elti asks for notifications when the first session opens (the background
# service); the system's dialog would take the keyboard from the e2e.
adb_r shell pm grant "$app" android.permission.POST_NOTIFICATIONS || true
die_if_lost
adb_r logcat -c
adb_r shell am start -W -n "$app/.MainActivity"

# The vault is made when the core starts; give a cold emulator its time.
sealed=""
for _ in $(seq 1 60); do
  sealed=$(adb_r shell run-as "$app" find . -name master.key.sealed 2>/dev/null | tr -d '\r' || true)
  die_if_lost
  [ -n "$sealed" ] && break
  sleep 2
done

log=$(adb_r logcat -d)
pid=$(adb_r shell pidof "$app" | tr -d '\r' || true)
die_if_lost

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
    # The e2e calls adb itself; if the device is gone now, its failure
    # says nothing of Elti, and the workflow runs it all again.
    if [ "$(timeout 30 adb get-state 2>/dev/null)" != device ]; then
      touch "$lost"
      echo "::error title=Android e2e::adb lost the emulator during the e2e. Not a failure of Elti."
      adb devices -l || true
      exit 255
    fi
    adb_r logcat -d | grep -E " (E|W) |RustStdoutStderr|sh.elti.app" | tail -200 || true
    exit 1
  fi
  if ! docker exec sshd test -f /tmp/elti-e2e; then
    echo "::error title=Android e2e::the command typed in Elti did not run on the server (no /tmp/elti-e2e)"
    exit 1
  fi
  echo "The command typed in Elti ran on the server."
fi
