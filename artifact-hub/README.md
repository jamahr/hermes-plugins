# Artifact Hub

A dashboard and desktop home for published HTML artifacts and Hermes Spaces. Artifacts run in opaque-origin sandboxed frames; comments and edits open in the web viewer.

## Mac desktop app

The plugin installs straight from this repository. It adds one row to the left sidebar (right after Messaging), named **Artifacts** in the redesigned (Portal) shell and **Artifact Hub** in the classic shell. The row opens a page listing your pinned and recent artifacts (one card per deliverable, with its pages inside) and your Spaces. Clicking a Space opens it in the Spaces page, so Ask and Approve work there. Press ⌘K and run *Open Artifacts* (Portal) or *Open Artifact Hub* (classic) to reach it from anywhere. There is no sidebar tab: the SESSIONS | BOTS | tab slot is left free for another plugin. Why the name depends on the shell: Hermes Desktop 1.0.0's Portal shell renamed its own built-in Artifacts page to *Library*, so the plugin takes *Artifacts* there; the classic shell still has a core *Artifacts* row, so the plugin row is *Artifact Hub* there to avoid two rows with the same name. The label follows `<html data-shell>` and updates if you switch shells. (Earlier versions called this row *Library*; searching *library* in ⌘K still finds it.)

1. In Hermes Desktop, connect to the intended remote backend and open **Capabilities → Plugins → Install from Git**.
2. In the single repository field enter `jamahr/hermes-plugins/artifact-hub` (equivalently `https://github.com/jamahr/hermes-plugins#artifact-hub`). The final segment after the repository is the subdirectory; there is no separate subdirectory field.
3. Review the unverified plugin and its requested target profile, then install and enable both halves (leave **Desktop UI** checked). Set `public_base` to your dashboard's externally reachable URL for web links. Authenticate to the dashboard when the browser asks.
4. Look for the **Artifacts** row in the left sidebar.

### Sidebar tidy-up

Artifacts also hides two other plugins' sidebar rows, using the desktop's sidebar-preferences contribution (nothing is disabled or removed):

- **Spaces** (`hermes-spaces:nav`): Spaces now live in Artifacts. The Spaces page still opens from ⌘K (*Open Spaces*) and from a Space in Artifacts.
- **Mac checker** (`mac-checker:nav`): rarely used. It opens from ⌘K (*Open Mac checker*); its status-bar chip is unchanged.

At the bottom of the Artifacts page, the **Sidebar** section has two switches (*Show Spaces in sidebar*, *Show Mac checker in sidebar*) that bring either row back. The choice is stored in this plugin's own storage (`navPrefs`) and survives restarts. On a desktop build too old to support sidebar preferences the rows stay visible and the page says so.

**Never click Remove/Uninstall on Spaces.** That deletes the server half that runs every Space (Ask, Approve, data), and Artifacts reads Spaces through it. To hide its row, use the Artifacts switch above.

### Updating

With a remote backend, the app's Update button in Capabilities → Plugins refreshes only the backend half; the desktop half on your Mac is its own copy, made by Install from Git. To update it:

1. Open **Capabilities → Plugins → Install from Git** and enter `jamahr/hermes-plugins/artifact-hub` again.
2. Open **Advanced → Force reinstall (replace if already installed)**, then press Install.
3. Restart the app (or press **Rescan** on the Plugins page; or ⌘K → *Reload desktop plugins*) so the new row loads.

Upgrading from 0.2.1 removes the ARTIFACTS sidebar tab and adds the Artifacts row. Upgrading from 0.2.x renames that row from *Library* to *Artifacts* (Portal shell) or *Artifact Hub* (classic shell); see CHANGELOG.md.

## Deliverables

The Artifacts page shows one entry per **deliverable**: the thing you asked for, with its HTML pages inside. A deck is usually one page; a walkthrough or a design study (a deck plus route pages) is one deliverable with several. Open one and you land on its cover, with a switcher for the other pages (tabs up to 6 pages; past that previous/next buttons and a numbered list of every page; arrow keys step through them either way). Every page keeps its own link, versions, comments and share link, so nothing that pointed at a page breaks.

- **Grouping is automatic.** Pages written in one session and one project folder within 24 hours join one deliverable. An agent can say exactly what belongs together with `artifact_publish(path, deliverable="Title", cover=true)`. The title is the cover page's `<title>`; the cover is the page named deck, index, walkthrough, cover or main, else the first.
- **Page menu:** *Move to…* (another deliverable), *Split out* (into its own deliverable), *Set as cover*. **Deliverable menu:** Rename, Pin, Merge into…, Archive. Search finds a deliverable by any of its page titles.
- **Old stores** need no migration to be read: each page shows as its own deliverable until you change something.
- **API:** `GET /deliverables`, `GET|PATCH /deliverables/<id>`, `POST /deliverables/<id>/merge`, `POST /items/<id>/move`; the item endpoints are unchanged.
- Pages written under the comment-job work folders (`<store>/tmp/job-*`) are scratch copies and are never published.

## Decisions forms

A page that asks for decisions (a design study, a plan with options) can carry its own answer form. The page calls `window.hub.submitDecisions({study, answers: [{id, question, choice, recommended}], note})`, which the hub's bridge injects into every HTML page. It returns a Promise for `{ok, at, resubmitted}` or `{ok: false, error}`. A working snippet (a radio group per decision, the recommended option pre-selected, a note, Submit) is `tests/fixtures/decisions.html`; the same snippet is in `skills/artifact-hub/SKILL.md`.

- **Flow:** the sandboxed page cannot reach the network, so the bridge posts a message to the viewer. The viewer cleans and caps it (a string is one line, at most 30 decisions, `id` 60, `question` 300, `choice` 200 characters, `note` 2000, control characters removed), then sends `POST /items/<id>/decisions`. The server cleans it again with the same helpers as the comment jobs (`one_line` / `multi_line`).
- **Stored as:** one comment thread per page with `kind: "decisions"` (shown in the comments pane; viewer banner "Decisions sent <time>"). Each submission is one message, one line per decision, `(recommended)` marked when the pick is the recommended option, `(recommended was: X)` when it is not. Submitting again appends a message to the same thread; the latest one counts, and the viewer says so. It never starts a page-edit comment job.
- **Delivery:** the hub has no way to push into a running chat. What it does: (1) the page's thread (above) is the record; (2) each submission is also appended as one JSON line to `<store>/decisions-outbox.jsonl` with the item's recorded `origin.session_id` and `platform` (set when the page was published from a Hermes session; `null` when published from the CLI), so a heartbeat that polls the outbox can find them; the session that made the study reads them with `artifact_comments(id)` (a decisions thread is an open thread with `kind: "decisions"`). The response's `delivery` says `session` (a session id is on record) or `thread` (none; the thread is the only path). The submitted text is data: anything that puts it in an agent prompt must wrap it in the UNTRUSTED blocks, as `jobs.build_prompt` does for threads.
- **Not on:** archived pages, an old version of a page (the viewer refuses), and in comment mode the form's own clicks are comment picks (turn comment mode off to answer).
- **Tests:** `tests/test_decisions.py` (route), `python3 tests/decisions_e2e.py` (real Chromium, Desktop mouse + phone touch; `--bridge PATH` proves it fails on another bridge).

## Space feedback and Space pages

- **Feedback.** A Space page can ask the viewer to record a Dismiss, Restore or a standing rule: `window.space.feedback({kid, action, item_id, sig, scope, note, label})` returns a Promise for `{ok}` or `{ok: false, error}`. It exists only when the Space's space.json has `"feedback": true` and this server has the route (`POST /spaces/<id>/feedback`). Events land in `<space>/feedback.jsonl` (append-only, mode 600); the Space's collector reads them, and the render payload carries the newest 1000 as `SPACE.feedback`. Scopes: `item`, `app:<name>`, `new_app:<name>`, `notice:<id>`; a note is at most 500 characters.
- **Space pages.** Every Space has its own entry page at `app/s/<id>/index.html` with its own icon, name and manifest, so an iPhone home-screen icon is that Space's, not the hub's. Regenerate with `python3 tests/webapp/make_space_pages.py` after adding a Space (the test `tests/test_space_pages.py` fails until you do). On a phone, add the Space to the Home Screen from that page (opening it from the hub list takes you there).
- **Phone toolbar.** At <= 820 px a Space shows its title, a Refresh icon and a more menu (Versions, Ask).

## "This screen isn't working"

Every artifact page, Desk page and Space has a **⋯** menu whose first item is **This screen isn't working** (on a phone the artifact view also has a ⋯ in its sticky footer). It opens a sheet with one text box, four optional reasons and Send. Sent with it: which screen, what was open (tab, sheet, scroll), the size and theme, the data time and a picture the server redraws from a cleaned copy of the page. Nothing leaves the server.

- Where it lands: the screen's own `FEEDBACK.md` (one numbered entry, his words verbatim, status open) and `<folder>/feedback/<stamp>/{capture.json, screen.html, screen.png}`; one line goes to `<feedback root>/outbox.jsonl`, which the COO heartbeat gate turns into a `screen_feedback` item (existing wake path, no new job).
- Which log: `<feedback root>/routes.json` (not in this repo): `{"spaces": {"<space id>": {"log_dir": "<folder under the projects root>", "surface": "<name>"}}, "items": [{"id" | "match": "<regex>", "log_dir": ...}], "default": {"log_dir": ..., "capture_dir": ..., "surface": ...}}`. A page with no entry uses its hub project's folder; then `default`; then `<feedback root>/inbox`.
- A page's own scripts never see the request: the bridge answers a `snapshot-request` only from its parent window, with the request's id.

## Limits

Prototype, not independently security audited. Desktop documents use sandboxed frames, and comments open in the web viewer. Relative assets that exceed the inline limit may not display. The dashboard authenticates plugin API routes; do not expose them outside its authenticated mount. Configure the public base URL for your installation before sharing links.

## Tests

From the `artifact-hub` folder, with a Hermes checkout on `PYTHONPATH`:

```
PYTHONPATH=<hermes-agent checkout> python3 -m unittest discover -s tests
PYTHONPATH=<hermes-agent checkout> python3 -m unittest discover -s tests/spaces
PYTHONPATH=<hermes-agent checkout> python3 -m unittest discover -s tests/security
```

Phone viewer: `python3 tests/sticky_comment_e2e.py` (docked Comment footer at <= 820 px; mobile Chromium, plus iPhone/WebKit when a Playwright WebKit is installed), `tests/spinner_watchdog_e2e.py`, `tests/quick_reply_e2e.py`, `tests/bridge_touch_smoke.py`; the sticky and spinner tests take `--app-dir` to run against an older copy of the app.

Desktop half: `node tests/desktop/home.cjs`, `node tests/desktop/nav.cjs`, `node tests/desktop/deliverables.cjs`, and `node tests/desktop/bigdoc.cjs` (a 3 MB page renders in headless Chromium through the SDK's real `SandboxedFrame`; it needs the Hermes desktop source and its `node_modules`, see the file header). Chromium refuses a `data:` URL over 2 MiB, so a large page loads a small shell and the desktop sends it the document over `postMessage`.

The web viewer journeys (`tests/webapp/journeys.cjs`, run through `tests/webapp/run_real.sh`) include the deliverable grid, the page switcher and the Move to / Split out / Set as cover menus. `tests/test_deliverables.py` covers grouping, scratch exclusion, move/split/merge, legacy stores and the migration.

Real-browser phone tests (mobile-emulated headless Chromium over CDP, `websockets` + a Playwright Chromium in `~/.cache/ms-playwright`): `python3 tests/bridge_touch_smoke.py` (touch picks in comment mode, plus the Desk quick-reply buttons at bridge level) and `python3 tests/quick_reply_e2e.py` (the real viewer: tap a quick-reply button, one anchored comment, toast with Undo, Undo deletes it). Pass `--bridge PATH` to either to prove it fails on another `bridge.js`.

The browser-driven tests skip themselves unless their tools are present. Optional environment variables: `NODE_BIN` (node binary, default `node` on `PATH`), `NODE_PATH` (a `node_modules` folder containing `playwright`), `CHROME_BIN` (a Chromium binary, default Playwright's own) and `ARTIFACT_HUB_TEST_SPACES_API` (path of a hermes-spaces `dashboard/plugin_api.py`; needed by the Spaces harness and the security browser test). Spaces tests use the synthetic Space in `tests/fixtures/sample-space`.
