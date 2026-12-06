#!/usr/bin/env bash
# Run every journey at 390 and 1280, light and dark, in parallel batches (each run < 100 s).
# Usage: run_all.sh [--base URL --real]   (default: each run spawns its own mock API)
# Needs Node >= 20 on PATH and playwright on NODE_PATH (optionally CHROME_BIN to use a specific Chromium).
export NODE_PATH=${NODE_PATH:?set NODE_PATH to a node_modules folder that contains playwright}
cd "$(dirname "$0")"
LOGDIR=${LOGDIR:-${TMPDIR:-/tmp}/artifact-hub-runlogs}
mkdir -p "$LOGDIR"
EXTRA="$*"
for w in 390 1280; do for t in light dark; do for g in core comments menu; do
  echo "$w $t $g"
done; done; done | xargs -P ${PAR:-4} -L1 bash -c 'timeout 100 node journeys.cjs --width $0 --theme $1 --group $2 '"$EXTRA"' > '"$LOGDIR"'/$0-$1-$2.log 2>&1; echo "$0 $1 $2 exit=$?"'
echo "---- summary ----"
cat "$LOGDIR"/*.log | grep -E "^(PASS|FAIL)" | sort | uniq -c | awk '{print $2}' | sort | uniq -c
grep -h -A3 "^FAIL" "$LOGDIR"/*.log
