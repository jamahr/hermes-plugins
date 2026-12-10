# Hermes Focus

**A FOCUS tab for Hermes Desktop that triages your chats into Now, Waiting, Snoozed and Backlog.**

**Who it is for:** people who keep many [Hermes](https://hermes-agent.nousresearch.com) chats open and lose track of which one needs them next.

**Install:** in Hermes Desktop open **Capabilities → Plugins → Install from Git**, enter `jamahr/hermes-plugins/hermes-focus` and select both targets. Details under [Quick start](#quick-start).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/02-board-dark.png">
    <img src="docs/images/01-board-light.png" width="250" alt="The FOCUS tab in the Hermes Desktop sidebar: four sections (Now, Waiting, Snoozed, Backlog) of chat cards, each with a status dot, a one-line summary and a status line.">
  </picture>
  <br>
  <sub>The FOCUS tab, shown with summaries turned on. The dot at the left of each card is the Desktop's own status dot (green: finished while you were elsewhere). "1 returned" marks a snoozed chat that came back; "1 to review" a backlog chat whose review day is due. The picture follows your light or dark theme.</sub>
</p>

[Hermes Agent](https://hermes-agent.nousresearch.com) is the open-source AI agent from Nous Research that you run on your own server.

**What it does:** drag a chat to another section and it asks for the one thing that section needs: what you are waiting on, when it should come back, or why it is parked. Snoozed chats return to Now on their own, marked "Snooze ended". Optionally, each card can carry a one-line summary written by a model you name; that is **off until you turn it on** (see [Privacy](#privacy)). It never changes a chat, and it is not the Kanban board (which assigns work to agents).

[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](../LICENSE)
![status: prototype](https://img.shields.io/badge/status-prototype-informational)

> **Prototype:** built with AI, not security-audited. See [Limits](#limits).

## Quick start

You need Hermes Desktop connected to a Hermes backend that you can restart. Developed and tested with Hermes 0.23.6 (renderer and backend) on Linux. `plugin.yaml` declares `requires_hermes: ">=0.22.6"`, the first Hermes release whose Desktop SDK exports `useGatewayActivationEpoch` (checked tag by tag; v0.22.5 and earlier do not). On a Desktop without it, the Focus pane shows "Needs a newer Hermes Desktop" and does nothing else. Releases older than 0.23.6 have not been run, and the native Mac app has not been run by the author.

1. In Hermes Desktop open **Capabilities → Plugins → Install from Git**.
2. In the single repository field enter `jamahr/hermes-plugins/hermes-focus` (equivalently `https://github.com/jamahr/hermes-plugins#hermes-focus`). The segment after the repository is the subdirectory; there is no separate subdirectory field.
3. Review the unverified plugin. In Hermes Desktop 1.0.0 the dialog lists **Agent plugin** (the server half with the state file and API) and **Desktop UI** (the tab on your Mac) under "This package includes" and installs both; there is no checkbox to leave one out. If either half is already installed, open **Advanced** and turn on **Force reinstall (replace if already installed)**, which replaces the server copy with this version too.
4. Enable **Focus** in the Desktop UI column and enable the agent plugin for your profile, then restart the process that hosts the Hermes dashboard API (the dashboard or gateway process you normally run; it is the one that serves `/api/plugins/...`) once so the new Python code loads. The settings file is read on every request and needs no restart.
5. The **FOCUS** tab appears next to BOTS (classic shell). In the redesigned **Portal** shell of Hermes Desktop 1.0.0 there is no tab strip beside Chats, so Focus gets its own **Focus** row in the left rail instead (see [Desktop 1.0.0 (Portal shell)](#desktop-100-portal-shell)). Right-click the tab strip to hide or show the tab. Press **+** to add a first chat. Summaries are off; the tab says so once, at the top.

**Server half only** (the API without the tab; for a headless backend or for testing). Use the Hermes home you actually run: `HERMES_HOME` (a named profile has its own, and then use `hermes -p <profile> …`).

First install (the target must not exist yet; if it did, `cp -R` would nest a second `hermes-focus` inside it):

```bash
git clone https://github.com/jamahr/hermes-plugins.git
HERMES_HOME="${HERMES_HOME:-$HOME/.hermes}"
mkdir -p "$HERMES_HOME/plugins"
if [ -e "$HERMES_HOME/plugins/hermes-focus" ]; then echo "already installed: see the replacement steps below"; \
else cp -R hermes-plugins/hermes-focus "$HERMES_HOME/plugins/hermes-focus"; fi
hermes plugins enable hermes-focus
```

Replacing an installed copy with a newer one: move the old folder out of the plugins folder first (`mkdir -p "$HERMES_HOME/plugin-backups" && mv "$HERMES_HOME/plugins/hermes-focus" "$HERMES_HOME/plugin-backups/hermes-focus-$(date +%Y%m%d%H%M%S)"`), then run the same install commands. Your state lives in `$HERMES_HOME/hermes-focus/` (a different folder), and is not touched.

Then restart the process that hosts the dashboard API. The Desktop half cannot be installed by copying a folder; it comes from **Install from Git**.

## How it works

- **Four sections, counted.** Now is open by default; open and closed state is remembered. Collapsed and empty sections stay visible and are drop targets.
- **A card** shows the Desktop's own status dot, the title, a one-line summary, a status line (`Waiting on · …`, `Until Tue, Dec 8 · 9 am`, `Review today · note`, `Snooze ended · 2:10 pm`) and the time since the last real message (full time on hover). The status line's small icon (hourglass, clock, tray, return) sits in the text column, with its left edge on the title's first letter, a 4 px gap before the words, and the words wrapping under themselves.
- **Status dot.** The card's left cell is the same 14 px cell a Sessions row uses, and it holds the Desktop's own `SessionStatusDot` for that chat (the plugin draws no circle of its own), so a card and its Sessions row can never disagree: green for finished and unread, amber for needs your answer, blue for running, hollow for background, stalled or draft, a small grey dot when idle. Card titles start at the same x as Sessions row titles. There is no extra word on the card: the state sentence ("Finished — unread", "Needs your input", …) is in the card's tooltip and its screen-reader label, as in Sessions. Pointer hover swaps the dot for the drag grabber; keyboard focus does not, so the state stays visible. In touch mode there is no hover, so the 28 px left cell stays the drag handle: the dot sits on the title line with a faint grabber under it. A chat deleted from Sessions has no dot (its cell stays empty so the title does not move). Only cards in open sections have a dot.
- **Sorting.** Now, Waiting and Backlog list the newest activity first. Snoozed lists the soonest return first.
- **Required notes.** Waiting needs a note, Snoozed needs a future time, Backlog needs a note or a review date. The server enforces this too, so a script cannot skip it.
- **Prompts.** Moving a card opens a small prompt next to it. Dates are typed in plain words (`fri 3pm`, `dec 15`, `in 3 days`) and previewed, with the time zone, before you commit. A time that does not exist or happens twice (daylight-saving changes), `13pm` or `feb 30` is refused with a message, never adjusted. A Backlog review is a calendar day (date only): it is due from the start of that day in the server profile's time zone, so two Desktops in different zones agree. Until you commit, the card shows as a preview in the section it is moving to.

![The Snooze prompt: three quick choices and a typed date, previewed as a day and time.](docs/images/03-snooze-prompt.png)

- **Dragging.** Mouse (4 px), touch (200 ms hold, or straight from the left cell) or the grabber that replaces the dot when you point at a card. The drag copy shows the grabber, never a second dot. If a section header is scrolled out of view, a 2×2 target strip appears. Escape cancels and restores scroll and focus.

![The target strip shown while dragging in a short window: Now, Waiting, Snoozed and Backlog, with what each one asks for.](docs/images/04-drag-strip.png)

- **Snooze return.** When the time passes, the card moves to Now on its own, marked "Snooze ended", with a "1 returned" link and a toast. Opening the card clears the mark.
- **Mark done** removes a card from Focus only (the chat stays in Sessions) and offers Undo for 7 seconds once the server has accepted it.
- **Optimistic, with an Undo that belongs to one change.** A move shows at once. Undo appears when the server has accepted the write and undoes that change only: if anyone else has changed the card since, it says so and leaves their change alone. After a failure the card goes back and the board reloads; the prompt reopens with what you typed (for Now, a Retry), and a retry repeats the same action.
- **One card per conversation.** A chat that Hermes compressed is one card, identified by the root of its lineage; adding any of its segments adds that card.
- **Keyboard.** Tab to headers and cards, Up and Down between cards, Enter opens the chat, ContextMenu or Shift+F10 opens the card menu, Esc closes. In a Sessions row's menu, Down from **Appearance ›** reaches **Focus ›**; Right (or Enter) opens its states, Up and Down move between them, Enter chooses, Left or Esc closes only the submenu. A chat already in Focus shows a check mark on its current section, then a separator and **Remove from Focus** (with Undo for 7 seconds).
- **Ways to add a chat.** The `+` button (search your recent chats), the command palette (**Add this chat to Focus**, **Move this chat in Focus…**) the **Move to…** menu, or **Focus ›** in a Sessions row's own right-click menu (right after **Appearance ›**, in both Desktop 1.0.0 shells since 0.3.2; Now adds the chat at once, Waiting…, Snoozed… and Backlog… open the same prompt as everywhere else). Rows in Sessions that are already in Focus carry a small target glyph. Nothing is ever added automatically.

![A card's menu open on Move to…, listing the four sections.](docs/images/05-card-menu.png)

## Desktop 1.0.0 (Portal shell)

Hermes Desktop 1.0.0 has two shells. **Classic** is unchanged: Focus is a tab docked next to Sessions and Bots. The redesigned **Portal** shell (`<html data-shell="portal">`) draws no tab strip for the zone that holds Chats while Chats is its active pane, so a tab docked there can't be clicked. Since 0.3.1, in Portal only, the plugin adds a **Focus** row (codicon `target`, route `/hermes-focus`) to the left rail. Clicking it fronts the Focus pane in that zone. A "Chats | Focus" strip then appears, and its **Chats** tab brings the chat list back. ⌘K → *Toggle Focus tab* still works in both shells.

The row follows the shell: if you switch shells at runtime it is added or removed without a reload. Classic gets no extra row. A Desktop that cannot front a pane (no `host.revealPane`) gets no row either.

## Configuration

| Setting | Where | Default | What it does |
|---|---|---|---|
| `summaries` | `$HERMES_HOME/hermes-focus/settings.json` | off | `"on"` turns summaries on. Anything else, or a missing or broken file, means off. |
| `summary_provider`, `summary_model` | `$HERMES_HOME/hermes-focus/settings.json` | none | The one provider and model summaries may go to. Both are required; `auto` is not accepted. |
| `HERMES_HOME` | environment | `~/.hermes` | Where the state and settings live. Hermes' own helper resolves it, so profiles work. |
| `HERMES_FOCUS_STATE` | environment | `$HERMES_HOME/hermes-focus/state.json` | Overrides the state file (the tests use this). It may not point at the session database, the settings or `config.yaml`. |
| `HERMES_FOCUS_DB` | environment | `$HERMES_HOME/state.db` | Overrides the Hermes session database that is read, always read-only (the tests use this). |

### Turn summaries on

Summaries are **off by default**. Nothing from any chat is sent to a model until you write this file, saved as `$HERMES_HOME/hermes-focus/settings.json` (`~/.hermes/hermes-focus/settings.json` by default):

```json
{"summaries": "on", "summary_provider": "<your provider>", "summary_model": "<your model>"}
```

Both names are required, and `summary_provider` must be **one concrete provider id** exactly as Hermes spells it (lower case, e.g. `openai-api`), never `auto`, `main`, `moa`, `custom`, a `custom:...` shorthand or an alias Hermes would rewrite (`codex` is `openai-codex`). Those names are resolved by Hermes at run time to something you did not name, so Focus refuses them without resolving or sending anything and shows "Summaries off: provider can't be verified" once at the top. Anything else missing or malformed leaves summaries off; there is no fallback to another provider, to Hermes' automatic choice or to your main model.

Before **every** send, Focus resolves that provider and model with Hermes' own `resolve_provider_client` (never `call_llm`, whose fallback chain can reach other providers) and checks the client it got back (the resolved destination): the model must be exactly the one you named, the client must not report a different provider, and its endpoint must be the endpoint Hermes' provider registry gives that provider (environment overrides included). If any check fails, or the provider is not one whose endpoint can be stated independently (this version attests only registry providers that use an API key; every other kind is refused before any client is resolved), nothing is sent and the request answers 409 `summaries_unverifiable`. Only the route type is judged before a cached label, a lease or the transcript is touched; the resolver checks are repeated immediately before each send, and a refusal there releases the lease without recording a failure or starting a cooldown. A label already stored is not removed when a later send is refused. If the provider times out, is out of quota or refuses, the summary fails and the card keeps its last good line; no other provider is tried. The file is read on every request, so no restart is needed.

`GET /api/plugins/hermes-focus/health` reports `summarizer`: `state` (`off`, `unverifiable` or `on`), `enabled`, the configured `provider` and `model` and, when on, the resolved `destination` (`provider`, `model`, `endpoint`, `verified`; never credentials). **External-process and ACP providers are refused, with no exceptions.** Such an adapter reports a marker (`acp://…`, `process://…`) rather than a measured endpoint, echoes the model you asked for in its reply whether or not it ran it, and Hermes' ACP client sends the prompt even when the adapter does not offer the model or rejects the selection (it logs that it is using the session default and carries on). Hermes offers no hook that confirms the model before the prompt goes out, and no adapter has been audited as guaranteeing it, so Focus cannot confirm where the text would go and sends nothing (409 `summaries_unverifiable`, zero sends). Use an API-key provider for summaries; with an external-process provider the board works and summaries stay off, with the "provider can't be verified" note.

`/health`, `/desktop/state` and the request itself use the same route check, so what is reported is what would be used; there is no separate "no fallback" claim, only the resolved route. While summaries are off, the tab shows "Summaries off · Turn on in settings" once at the top, and cards simply have no summary line.

## Privacy

**What is read.** `$HERMES_HOME/state.db`, the Hermes session database, is opened read-only: an exact `file:` URI with `mode=ro`, so SQLite itself refuses to write or create anything, plus `query_only`. The plugin reads session ids, titles, sources, timestamps and parent links and, only when summaries are on, the message text of one chat at a time. It never writes to that file and never changes a chat.

**What is sent, to whom, and when.** Nothing, unless you turned summaries on as above. Then, for one chat at a time, to the one provider and model you approved: the chat title (cut at 200 characters), the first three user messages (each cut at 700 characters) and the last six user or assistant turns (each cut at 600 characters), with the whole prompt capped at 12,000 characters (about 4k tokens). User and assistant text only: no tool output and no compression summaries. The excerpts are marked as untrusted data in a fixed instruction that tells the model to ignore anything inside them and not to copy secrets. That provider's data policy applies. Nothing else is sent anywhere, and the plugin makes no other network calls.

- **On add:** once, right after you add a chat (only if summaries are on).
- **On growth:** in the background, once a chat has 4 or more messages more than its summary had. This runs only while a Desktop has the FOCUS tab open and is polling (every 30 seconds), with at most 2 calls per poll. The server allows one call per chat at a time and decides when an automatic retry may happen: after a failure it waits 10 minutes.
- **On request:** **Refresh summary** in a card's ⋯ menu and **Retry** on a failed card.

**What comes back.** Only the model's final answer is used (never its reasoning). A best-effort check keeps out the obvious: empty or multi-line answers, links, tags, control characters and text that looks like a key or password are rejected and the card keeps its previous line. The check cannot make a label accurate or free of sensitive content: **a generated label can be wrong, can repeat sensitive text from the chat, and is stored locally in `state.json`.** Labels are shown as plain text, never as markup. Turn summaries off if that is not acceptable. Summaries never block a move and never change a chat or its activity time. While a call runs the card says `Summarizing…`; after a failure it says `Couldn't summarize · Retry`.

**Where state lives.** `$HERMES_HOME/hermes-focus/state.json` on the **backend** machine (directory `0700`, file `0600`), so it survives reinstalling the Mac app. It holds your triage state only: status, notes, times and the summary lines. Writes are atomic, synced to disk, and carry a revision number and an operation token. A damaged file is never overwritten: the plugin reports it and stops. `settings.json` sits next to it.

"Last activity" is the newest persisted user or assistant message across the chat's whole compression lineage. Viewing, moving or summarising a chat never changes it.

## Limits

- **Prototype, built with AI, not security-audited.** The author has run it on one Hermes server and in the browser-hosted Desktop (`hermes webapp`) on Linux. The native Mac app still needs a first run by its owner. The API sits behind the Hermes dashboard's own sign-in and adds no authentication of its own.
- **The session-menu `Focus ›` item is injected, not supported.** Desktop has no plugin seam for the session row's right-click menu yet, so the plugin adds the item to the menu's DOM when it opens (it reads the chat's id from a hidden marker rendered through `sessionRow.trailing`). A Desktop update that changes that menu's markup can therefore hide the item. It fails closed: when anything it relies on is missing, ambiguous or of another profile, it adds nothing and never breaks the menu. The `+` picker, the command palette and the Move menu keep working either way. A chat that belongs to another profile gets "That chat belongs to another profile. Open its profile to add it." and nothing is sent.
- **The status dot needs a Desktop that exports `SessionStatusDot` and `SIDEBAR_ROW_LEAD`** (the one in 0.23.6 does). Without it the cards show no dot but keep the same layout. A dot is a live component of the Desktop moved into the card by the plugin (a plugin cannot render React into the card's HTML), so it repaints itself in place; the plugin moves it back out before it rewrites the pane. An idle dot is the plain grey one: Sessions tints it with the project colour, which needs the session row the plugin does not hold. The dot's colours and contrast are the Desktop's (several are under 3:1 against a card); the tooltip and spoken label carry the state in words.
- **No state summary on collapsed section headers yet.** A collapsed section hides its cards, so an approval waiting inside is not flagged on the header. That needs a read-only state export from the Desktop's SDK, which does not exist yet.
- **No wide review page and no Done list**, by decision. Mark done is a removal, undoable for 7 seconds.
- **The picker lists interactive chats only:** sources `desktop`, `gui`, `local`, `tui`, `webui` and `cli`. Cron runs, subagents, tool and one-shot runs, kanban workers, messaging-gateway chats, ACP editor sessions, hidden and bot chats, archived and empty chats are left out.
- **A chat opened from a card must still exist.** A deleted chat shows "Chat no longer exists" with Remove.
- **Single user.** Two Desktops editing at once get a "Focus changed somewhere else" reload on the stale one, not a merge.
- **POSIX only.** The state file is locked with `fcntl`. Developed and tested on Linux with Python 3.14.
- **It leans on Hermes internals.** It uses the Desktop plugin SDK (`host.openSession`, `host.state.focusedStoredSessionId`, `host.state.profile`, `host.state.connectionId`, `PANES_AREA`, `PALETTE_AREA`, `SESSION_ROW_AREAS.trailing`, `ctx.storage`, `ctx.rest`) the auxiliary client (`agent.auxiliary_client.resolve_provider_client`, and `_build_call_kwargs` when present), Hermes' compression-lineage rules (mirrored in `focus_core.py`, checked against Hermes' own SQL by a parity test) and `hermes_time`. `hermes plugins validate` lists these as "private core imports" (a warning, not a failure). A Hermes release can change them.
- **Summaries are opt-in, to one resolved provider.** There is no automatic provider choice and no fallback, by design; a provider whose route cannot be checked (every external-process or ACP adapter) is refused rather than trusted.
- **Generated labels are best-effort.** They may be inaccurate, may repeat sensitive chat text, and are stored locally. The format filter is not a guarantee of plain, safe or secret-free text (for example it does not reject inline Markdown or every Unicode line break, and it does not try to judge whether a label is true).
- **Typed relative review dates use the Desktop's time zone.** "today", "tomorrow" and "in 3 days" are worked out in the zone of the machine running the Desktop, while a saved review day is judged in the server profile's zone. If the two zones are on different days, type an explicit calendar date (`2026-12-15`) and check it against the profile's day (`today` in `GET /desktop/state`). A **legacy review date that is already overdue can block a note-only edit** (the server refuses a past review date) until you revise the date or remove it (where a note is enough, clear the review date and keep the note).
- **A failed directory sync after saving is reported, not hidden.** If the change was written but its durability could not be confirmed, the API answers 500 `committed_unconfirmed`; the Desktop reloads and shows what is stored.
- **Remote backend: Update refreshes only the server half.** The Desktop half on your Mac is its own copy. To update it, repeat **Install from Git** with the same repository, open **Advanced → Force reinstall (replace if already installed)**, press Install, then restart the app (or press **Rescan**). A backend restart is needed for new Python code to load.

## Reference: the HTTP API

The Desktop talks to these routes, mounted by the Hermes server under `/api/plugins/hermes-focus/`. They sit behind the dashboard's own sign-in. Times are UTC epoch milliseconds; a review is a calendar day (`"2026-12-15"`). Writes may carry the `rev` (a whole number) the caller last saw; a stale `rev` is refused with 409 `conflict` and the current `rev` (reload with `GET /desktop/state`). Every accepted change returns an `op` token that is stored on the item; Undo names that `op` and is refused with 409 `changed_since` if anything has changed that card since. Bodies are strict JSON (no `NaN` or `Infinity`), `application/json`, at most 64 KiB, counted as they arrive.

| Route | What it does |
|---|---|
| `GET /health` | `{ok, version, state, summarizer}`; `summarizer` is `{enabled, state, provider, model, reason, destination?}` with `destination` = `{provider, model, endpoint, verified}` when on. |
| `GET /desktop/state` | The whole board: `rev`, `now`, `today` and `tz` (the profile's zone), `items` (each joined with its chat's title, last activity, `op`, `review_day`, `review_due`), `summarizer` and `sessions_ok` (false when the session database cannot be read: cards are kept, not shown as deleted). Applies snooze expiry. |
| `GET /desktop/sessions?q=&limit=` | Interactive chats for the picker, newest activity first, with `in_focus`, plus counts of what was left out and why. |
| `POST /desktop/items` | Add a chat: `{id, status?, note?, until?, review?}`; `id` may be any segment of a lineage and is stored as its root. 201 with the item and `op`; 404 if the chat does not exist; 422 if it is not an ordinary chat; 409 if already in Focus; 503 if the session database is unavailable. |
| `PATCH /desktop/items/{id}` | Move or edit: `{status, note, until, review, rev}`. Rule breaks answer 400 with the field name, including a field that does not apply to the resulting status (so a Reschedule never silently does nothing). |
| `DELETE /desktop/items/{id}` | Mark done (remove from Focus only): `{rev}`, or `{op}` when undoing an add. Returns an `op`. The last 50 removals are kept so they can be restored. |
| `POST /desktop/items/{id}/restore` | Undo a removal: `{op}` from the removal. |
| `POST /desktop/items/{id}/undo` | Undo one move: `{op}` of that move (never touches summaries). |
| `POST /desktop/items/{id}/dismiss-return` | Clear the "Snooze ended" mark: `{returned_at}` of the mark that was seen; 409 `changed_since` for a newer one. |
| `POST /desktop/items/{id}/summarize` | `{auto?, force?}`. 409 `summaries_off` or `summaries_unverifiable` (nothing sent, and it is answered before any cached label, lease or transcript is touched) unless summaries are on and the route type is supported (a refusal at the final pre-send check also leaves no lease and no failure record). Writes or returns the one-line summary; 202 when another call is in flight, paused after a failure, or superseded; 502 on a model failure. |

Statuses are `now`, `waiting` (needs `note`, at most 90 characters), `snoozed` (needs a future `until`) and `backlog` (needs a `note` of at most 120 characters or a `review` date). Requests must be JSON (`Content-Type: application/json`, at most 64 KiB).

## What it touches

| Area | What it does |
|---|---|
| Network | No outbound calls of its own. When summaries are on, one request per summary goes through Hermes' auxiliary client to the one provider you approved. The Hermes server mounts the API at `/api/plugins/hermes-focus/` (health, state, sessions, items and their actions). |
| Files read | `$HERMES_HOME/state.db` (read-only; the default location must resolve inside the Hermes home, a symlink to another profile is refused, an explicit `HERMES_FOCUS_DB` is trusted), `$HERMES_HOME/hermes-focus/settings.json`, its own state file. |
| Files written | `$HERMES_HOME/hermes-focus/state.json` and its lock file (mode 0600). Nothing else of its own. Opening a WAL-mode `state.db` read-only still lets SQLite itself create or update its `state.db-wal` and `state.db-shm` sidecar files; the main database file is never modified, and `immutable=1` is deliberately not used because it is unsafe on a live database. |
| Background processes or ports | None of its own. |
| Credentials | None. Provider credentials stay with Hermes. |

## Tests

The suites do not touch your Hermes home: they use a scratch state file and a throwaway synthetic `state.db` (ten invented chats, one compression lineage, a cron session, a hidden one, a bot chat, and a chat that was deleted after being added; built by `tests/fixture_sessions.py`). Run everything from the `hermes-focus/` folder.

```bash
pip install -r requirements-dev.txt                              # pytest, httpx, fastapi, uvicorn, pyyaml
HERMES_AGENT_SRC=~/.hermes/hermes-agent python3 -m pytest tests   # backend, package, fixture and renderer tests; with HERMES_AGENT_SRC the lineage parity test also runs Hermes' own SQL
python3 tests/fixture_sessions.py /tmp/focus-fixture/state.db    # inspect the fixture (the path must not exist yet)
```

Backend tests need Python 3.10 or newer (developed on 3.14). The Node syntax check inside them is skipped, with a stated reason, when `node` is not on `PATH`.

The browser suites drive Hermes' browser-hosted Desktop (`hermes webapp`) with Playwright, and forward only this plugin's API calls to a scratch host started by `tests/e2e/backend.py`. They need Node 20 or newer, the `playwright` npm package, a Chromium, and a running Hermes with the webapp enabled (`webapp.enabled: true` in `config.yaml`). A suite that cannot run prints `SKIPPED <suite>: <reason>`; `run_all.sh` counts that as a failure unless `FOCUS_E2E_ALLOW_SKIP=1`. Nothing is ever downloaded or installed for you. **Install this checkout into that Hermes first** (copy it to `<HERMES_HOME>/plugins/hermes-focus`, replacing any older copy): every suite asserts that the `plugin.js` the Desktop serves is byte-identical (sha256) to the checkout's own, that the plugin route answers 401 without the session token and 200 with it, and that its fixed number of steps ran and passed; a short run fails.

```bash
node tests/e2e/journey.cjs --width 260      # 21 steps: add, drag, prompts, undo, snooze return, errors, the session-menu Focus › submenu; also --width 320, --dark
node tests/e2e/visual.cjs --width 320       # seeded visual states, geometry and style checks; also --dark
node tests/e2e/dot.cjs                      # 11 steps: the real SessionStatusDot in every card (unread and read driven through the SDK), title x equal to a Sessions row's, icon alignment, drag, collapse, Undo, hover vs keyboard focus, no console errors; also --dark, --touch
node tests/e2e/extras.cjs                   # widths 240 to 360 (palette and Sessions-glyph steps need real sessions)
node tests/e2e/extras.cjs --touch           # touch hold-drag and swipe
node tests/renderer/renderer.cjs            # 81 cases (incl. the Portal rail row, P1-P4): the checkout's own plugin.js in a browser page on a stubbed host: scope changes, Undo, retries, dates, and the status-dot hand-over with a stubbed dot and React (also run by pytest)
tests/e2e/run_all.sh                        # all of the above in order (both widths, light and dark): 14 suites
node tests/e2e/shoot.cjs /tmp/focus-pictures   # remake the pictures in docs/images/ from the fixture
node scripts/make_cover.cjs                 # remake docs/cover.png (1280x640 social-preview card; needs CHROME_BIN)
```

| Variable | Default | Meaning |
|---|---|---|
| `PLAYWRIGHT_PATH` | normal `require('playwright')` | Folder with the `playwright` package (a `node_modules` folder or the package itself). |
| `CHROME_BIN` | Playwright's own installed Chromium | A Chromium or Chrome binary. Never downloaded by the tests. |
| `HERMES_BIN` | `hermes` on `PATH` | The Hermes CLI that starts `hermes webapp`. |
| `HERMES_PYTHON` | `python3` | The Python that runs Hermes (needs `fastapi` and `uvicorn`); runs the scratch host. |
| `HERMES_AGENT_SRC` | unset | Hermes checkout put on `sys.path` for the scratch host and `scripts/real_summary_check.py`. |
| `FOCUS_E2E_OUT` | a folder under the OS temp dir | Where screenshots (`<out>/screens`) and result JSON go. |
| `FOCUS_E2E_REAL_SESSIONS` | unset | Set to `1` to read your real `state.db` (read-only) instead of the fixture. Pictures are never made in this mode. |

Put local values in a git-ignored `.env.e2e` in this folder (`KEY=VALUE` per line); real environment variables win. In fixture mode the host app does not know the invented chats, so it answers 404 when a card is opened; the suites count and ignore exactly those, and skip the steps that need the host to list the same chats (the command palette, the Sessions glyph and the selected-card tint) unless `FOCUS_E2E_REAL_SESSIONS=1`.

One real model call through the plugin's own code path, to the provider and model you approved in `settings.json` (it refuses and sends nothing while summaries are off). By default it uses the newest chat in your real `state.db` (that chat's title and messages go to the approved model, see [Privacy](#privacy)); point `HERMES_FOCUS_DB` at the throwaway fixture database to send only invented text:

```bash
python3 tests/fixture_sessions.py /tmp/focus-fixture/state.db
HERMES_AGENT_SRC=~/.hermes/hermes-agent HERMES_FOCUS_DB=/tmp/focus-fixture/state.db python3 scripts/real_summary_check.py fx_budget
```

Run it with the Python that runs Hermes (not under pytest: Hermes refuses real credentials there). It prints the approved route, the destination Hermes resolved and the model that answered, and exits non-zero if they differ or a fallback was used.

## Troubleshooting

**There is no FOCUS tab.**
The Desktop half is not installed or not enabled. Repeat steps 3 and 4 of the quick start with **Desktop UI** selected, then press **Rescan** on the Plugins page (or restart the app).
In the redesigned Portal shell of Desktop 1.0.0 there is no tab; look for the **Focus** row in the left rail (Focus 0.3.1 or newer).

**The pane says "Couldn't load Focus".**
The Desktop cannot reach the server half. Check that the agent plugin is installed and enabled for your profile and that the backend was restarted after installing. `GET /api/plugins/hermes-focus/health` should answer `{"ok": true, …}`.

**The header says "Summaries off · Turn on in settings".**
That is the default. See [Turn summaries on](#turn-summaries-on).

**Cards say "Couldn't summarize · Retry".**
The approved provider failed or is not available. Check the route in `/health` under `summarizer` and that the provider has credentials in Hermes. Automatic tries pause for 10 minutes; **Retry** always runs. `scripts/real_summary_check.py` shows the real error.

**"Focus changed somewhere else".**
Another Desktop wrote first. The view reloaded; repeat your move.

**A card says "Chat no longer exists".**
The chat was deleted in Sessions. Use **Remove from Focus**.

**After an update the tab behaves like the old version.**
With a remote backend the Mac keeps its own copy of the Desktop half; see the Update note under [Limits](#limits).

## Built with AI

Designed and directed by the repo owner. Written with Hermes Agent and Claude, then tested with the suites above. No human has read every line or audited the code, so review it before you rely on it.

## Contributing

Issues are welcome. Pull requests are reviewed when time allows. Run the tests first (see [Tests](#tests)). Security issues: see [SECURITY.md](../SECURITY.md).

## License

MIT. See [LICENSE](../LICENSE).

Layout: `focus_core.py` (logic), `dashboard/plugin_api.py` (routes), `desktop/plugin.js` (the whole Desktop half, hand-written ESM, no build step), `plugin.yaml`, `tests/`, `scripts/`.
