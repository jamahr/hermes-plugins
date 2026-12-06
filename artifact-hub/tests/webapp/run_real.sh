#!/usr/bin/env bash
# Run every journey against the real dev harness (sequential: the harness has shared state).
# Usage: run_real.sh PORT HARNESS_SEED_DIR [only-width]
#   start the harness first (ARTIFACT_HUB_TEST_SPACES_API must point at a hermes-spaces plugin_api.py):
#     python3 artifact-hub/tests/dev_server.py 9841 --fake-jobs --spaces-root /tmp/ah-spaces   # prints READY {... "root": R}
#     artifact-hub/tests/webapp/run_real.sh 9841 R/seed
# Matrix: 390 and 1280 x light and dark x groups core, comments, menu, spaces; plus 375x667 (small phone) for comments and menu.
# ONLY_THEME and ONLY_GROUP optionally select one theme/group (with only-width).
# Set SPACES_REAL=1 (done here) so the hub lists the Spaces served by the harness instead of canned rows.
# mock_api.py is not maintained for the polish features (pins, tabs, queue, Spaces); journeys flagged `real` are skipped there.
PORT=${1:?port}
export HARNESS_SEED=${2:?seed dir}
ONLY=${3:-}
export NODE_PATH=${NODE_PATH:?set NODE_PATH to a node_modules folder that contains playwright}
export RESULTS_DIR=${RESULTS_DIR:-${TMPDIR:-/tmp}/artifact-hub-qa/results}
export SHOTS_DIR=${SHOTS_DIR:-${TMPDIR:-/tmp}/artifact-hub-qa/screens}
export SPACES_REAL=${SPACES_REAL:-1}
cd "$(dirname "$0")"
for w in 390 1280; do
  [ -n "$ONLY" ] && [ "$ONLY" != "$w" ] && continue
  for t in light dark; do for g in core comments menu spaces; do
    [ -n "${ONLY_THEME:-}" ] && [ "$ONLY_THEME" != "$t" ] && continue
    [ -n "${ONLY_GROUP:-}" ] && [ "$ONLY_GROUP" != "$g" ] && continue
    timeout 110 node journeys.cjs --width $w --theme $t --group $g --base http://127.0.0.1:$PORT --real
  done; done
done
if [ -z "$ONLY" ] || [ "$ONLY" = 375 ]; then
  for t in light dark; do for g in comments menu; do
    timeout 110 node journeys.cjs --width 375 --height 667 --theme $t --group $g --base http://127.0.0.1:$PORT --real
  done; done
fi
