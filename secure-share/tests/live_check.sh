#!/bin/sh
# Run AFTER the plugin is enabled and the dashboard restarted once. Read-only: three kinds of request, no secrets.
#
#   sh live_check.sh [BASE_URL ...]        default: http://127.0.0.1:9119
#   sh live_check.sh http://127.0.0.1:9119 https://hermes.example.com
#
# Expect: public page 200 | server code and core via the static path 404 | API signed-out 401 | exit 0.
set -u
[ "$#" -eq 0 ] && set -- http://127.0.0.1:9119
fail=0

code() { curl -s -o /dev/null -m 15 -w '%{http_code}' "$@"; }

check() { # name expected actual
  if [ "$2" = "$3" ]; then echo "PASS  $1 -> $3"; else echo "FAIL  $1 -> $3 (expected $2)"; fail=1; fi
}

for base in "$@"; do
  base=${base%/}
  echo "== $base"
  P="$base/dashboard-plugins/secure-share"
  check "page index.html"            200 "$(code "$P/app/index.html")"
  check "page app.js"                200 "$(code "$P/app/app.js")"
  check "page app.css"               200 "$(code "$P/app/app.css")"
  check "plugin_api.py (static)"     404 "$(code "$P/plugin_api.py")"
  check "plugin_api.py (dashboard/)" 404 "$(code "$P/dashboard/plugin_api.py")"
  t=$(code --path-as-is "$P/../secure_share_core.py")   # the dashboard refuses traversal with 403; either is safe
  case "$t" in 403|404) check "core via traversal (403/404)" "$t" "$t";; *) check "core via traversal (403/404)" 404 "$t";; esac
  check "core via static path"       404 "$(code "$P/secure_share_core.py")"
  check "items.json via static path" 404 "$(code "$P/items.json")"
  A="$base/api/plugins/secure-share"
  for route in describe submit decline reveal; do
    check "API $route signed out" 401 "$(code -X POST -H 'Content-Type: application/json' --data '{"id":"AAAAAAAAAAAA","token":"x"}' "$A/$route")"
  done
  body=$(curl -s -m 15 -X POST -H 'Content-Type: application/json' --data '{}' "$A/describe")
  case "$body" in *login_url*) echo "PASS  API 401 body has login_url";; *) echo "FAIL  API 401 body: $body"; fail=1;; esac
done

[ "$fail" -eq 0 ] && echo "ALL OK" || echo "SOME CHECKS FAILED"
exit "$fail"
