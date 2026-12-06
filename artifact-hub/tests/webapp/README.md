# Web app tests

Plain Node + Playwright scripts, no test runner. Needs Node >= 20 and `playwright` on `NODE_PATH`. Chromium headless shell is taken from `~/.cache/ms-playwright`.

## The real harness (the one that counts)

    # fake runners, no model calls; --spaces-root also mounts the REAL hermes-spaces router on a disposable copy of the sample-space fixture
    python3 artifact-hub/tests/dev_server.py 9841 --fake-jobs --spaces-root /tmp/ah-spaces     # prints READY {... "root": R ...}
    plugin/tests/webapp/run_real.sh 9841 R/seed                                          # 390/1280 x light/dark x core,comments,menu,spaces + 375x667
    node plugin/tests/webapp/journeys.cjs --width 390 --theme dark --group menu --base http://127.0.0.1:9841 --real --only phone-menu
    node plugin/tests/webapp/markdown.test.mjs                                           # Markdown subset + XSS payloads, no browser

Journeys share harness state, so they run one after another. The comment journeys resolve open threads first (`resetThreads`)
so earlier runs can't change pin clustering. `--height 667` with `--width 375` is the small-phone run.

Screenshots go to `$SHOTS_DIR` (default `qa/screens-v2`) as `<journey>-<width>-<theme>.png`; results JSON to `$RESULTS_DIR` (default `qa/results-polish`).

Fake runner conventions (jobs.fake_runner): a reply is "Done (fake)"; a comment starting `fake-reply:` is answered with the text after it
(used for Markdown/XSS rendering); one starting `fake-slow:` holds the item's running slot for 6 s (used for queue state and Cancel).

## The mock (legacy)

`mock_api.py` is a stdlib stand-in for the original API contract and `mock_bridge.js` for the frame bridge. It is not maintained for the polish
features (clusters, tabs, queue/cancel, Spaces); journeys flagged `real: true` are skipped there. `./run_all.sh` still runs the older journeys against it.

## Environment variables

All browser scripts read these; nothing is hard-coded to one machine:

- `NODE_PATH`: a `node_modules` folder that contains `playwright` (required by `run_all.sh` / `run_real.sh`).
- `CHROME_BIN`: path of a Chromium / chrome-headless-shell binary to launch. When unset, Playwright uses its own browser download.
- `PLAYWRIGHT_BROWSERS_PATH`: Playwright's browsers folder (use it when the installed browser revision differs from the one your Playwright expects). Do not run `npx playwright install` just to run these tests; point one of the two variables at an existing browser instead.
- `NODE_BIN` (Python wrapper only): the `node` binary (default: `node` on `PATH`; Playwright needs Node 20 or newer).
- `ARTIFACT_HUB_TEST_SPACES_API`: path of a hermes-spaces `dashboard/plugin_api.py`, used by the Spaces harness and the security browser test.
- `SHOTS_DIR`, `RESULTS_DIR`, `LOGDIR`: where screenshots, results and logs go (default: under `$TMPDIR/artifact-hub-*`).
