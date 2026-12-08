#!/usr/bin/env bash
# Run every browser suite, one at a time (they share one Chromium family and fixed ports), and print the SUMMARY lines.
# usage: tests/e2e/run_all.sh            synthetic sessions (default)
#        FOCUS_E2E_REAL_SESSIONS=1 tests/e2e/run_all.sh   your own chats, read-only
# Needs: node 20+ and Playwright, a Chromium (CHROME_BIN), a running Hermes with the webapp enabled, and THIS checkout installed
# into that Hermes (the suites compare the plugin.js the Desktop serves with the checkout's own and fail on any difference).
# A suite that cannot run prints "SKIPPED <name>: <reason>"; that fails the run unless FOCUS_E2E_ALLOW_SKIP=1 says the skip is expected.
# Expected case counts are fixed in each suite; a short run fails.
set -u
here="$(cd "$(dirname "$0")" && pwd)"
fail=0; ran=0; skipped=0
run() {
  local log; log="$(mktemp)"
  timeout 170 node "$here/$1" "${@:2}" >"$log" 2>&1; local rc=$?
  grep -E '^(SUMMARY|SKIPPED|NOTRUN|FAIL|MODE|HOST_AUTH|PLUGIN_BYTES|EXPECTED_)' "$log" | sed 's/^/  /' | head -12
  if grep -q '^SKIPPED' "$log"; then skipped=$((skipped+1)); else ran=$((ran+1)); fi
  [ $rc -eq 0 ] || { echo "  exit code $rc ($1 ${*:2})"; fail=1; }
  rm -f "$log"
}
for w in 260 320; do for t in "" "--dark"; do echo "journey --width $w $t"; run journey.cjs --width "$w" $t; done; done
for w in 260 320; do for t in "" "--dark"; do echo "visual --width $w $t"; run visual.cjs --width "$w" $t; done; done
echo "dot"; run dot.cjs; echo "dot --dark"; run dot.cjs --dark; echo "dot --touch"; run dot.cjs --touch
echo "extras"; run extras.cjs
echo "extras --touch"; run extras.cjs --touch
echo "renderer"; run ../renderer/renderer.cjs
echo "suites run: $ran, skipped: $skipped"
if [ "$skipped" -gt 0 ] && [ "${FOCUS_E2E_ALLOW_SKIP:-0}" != "1" ]; then echo "FAIL: $skipped suite(s) were skipped (set FOCUS_E2E_ALLOW_SKIP=1 only if that is expected)"; fail=1; fi
[ "$ran" -eq 14 ] || [ "${FOCUS_E2E_ALLOW_SKIP:-0}" = "1" ] || { echo "FAIL: expected 14 suites to run, ran $ran"; fail=1; }
exit $fail
