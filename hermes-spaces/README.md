# Hermes Spaces

A **space** is a bot, a living artifact that the bot writes and keeps up to date, and the data history behind it. Think of a Claude artifact that keeps itself current, with an agent beside it that you can ask about anything on the page.

Spaces are built to answer one decision, not to dump data. Each space opens with a **call** (*act this week*, *watching*, or *nothing needs you*). The call states the cost of waiting and how much of your time a fix takes, and has an **Approve** button for the fix the bot has already diagnosed.

## What you get

- **Spaces** in the sidebar opens a hub. Each space opens a full page with its artifact and an **Ask panel** beside it.
- **Click anything to see its data, instantly.** `data-open="kind:args"` opens a details panel inside the page, with no chat and no waiting: the actual facts (filterable, searchable), pages, nights with each step's reason, backups, forecasts. Every panel ends with an optional **Ask** button for the deeper "why".
- **Approve opens a confirmation. Run it submits the fix.** The server compares the approved instruction's hash with the current `brief.json`; a changed plan is refused rather than silently approved. The page shows the job receipt or an error without waiting for the next poll. If confirmation is lost, check **Approval jobs** before retrying. Jobs interrupted by a restart are flagged, never automatically rerun: verify what happened before approving again.
- **Ask when you want judgment.** Any element with `data-ask="…"` (or `space.ask(q)` in script) sends that question to the space's bot. The answer streams into the panel and lists what the bot checked: a bold verdict, a few bullets, then **Done/Next:** (what it did, what runs next, and the one exact action only if something truly needs you). Answers run in a conversation dedicated to the space, so alerts in the bot's inbox stay clean. You can follow up, start a new thread, or open it as a full chat.
- **Draft into the Ask box.** `data-draft` / `space.draft(text)` pre-fills a question or instruction without sending it.
- **Since you looked.** The page knows when you last opened it and shows what changed since then.
- **Forecasts with a track record.** The bot predicts the next run (`brief.json.predictions`), the collector scores each call against what actually happened, and the page shows how many forecasts were right.
- **Versions.** The bot archives the previous artifact before each rewrite, and the history menu restores any version (restores are versioned too).
- **Suggested questions** come from `space.json.suggestions`.

The artifact is a single self-contained HTML document. It runs in the SDK's `SandboxedFrame` (opaque origin, scripts only), with the space's data, the app theme, and the viewer's last visit injected ahead of it.

## Space folder layout (on the backend host)

`~/.hermes/spaces/<id>/` (override with `HERMES_SPACES_ROOT`):

| File | Written by | Purpose |
|---|---|---|
| `space.json` | setup | `title`, `question` (the decision the space answers), `bot`, `icon`, `order`, `suggestions` |
| `data/latest.json` | collector | newest snapshot (`checks[]` with `ok`/`watch`/`warn`/`bad`, `status`, …) |
| `data/history.jsonl` | collector | one compact snapshot per line |
| `brief.json` | bot | `decision`, headline, items (cause, fix, approve), predictions |
| `artifact.html` | bot | the view |
| `versions/*.html` | bot | earlier views |
| `asks/` | backend | the space's ask thread and streamed answers |
| `jobs/<id>.json` | backend | durable queued/running/result/interrupted records |
| `jobs/act.log` | backend | JSONL: UTC `ts`, `space`, `index`, `key_prefix`, `outcome` for each POST that reaches the route for a writable space |

Collectors are ordinary scripts run by Hermes cron (`--no-agent` for pure collection), and briefs come from a scheduled bot routine. The backend does not execute collector or artifact files itself. It checks the bot profile's `state.db` before resuming an Ask thread and archives `thread.json` if the model differs from its configured default, if the thread has more than 150 messages, or if it can't verify the session. The next Ask starts fresh.

Job leases are shared by the dashboard and Webapp listeners. Listing jobs (or submitting for the same key) records orphaned queued/running jobs as `interrupted` without rerunning them. A `queued` audit row means a job was accepted, not that it completed. Authentication rejections occur before this router; check the dashboard auth log for those. Unknown space IDs and unwritable audit paths are logged to the server instead; approval is refused if the audit file cannot be opened.

The bundled `space-keeper` skill (`skills/space-keeper/`) teaches a bot the contract: the data shape, theme variables, ask and draft attributes, brief rules (pre-diagnose causes, merge shared causes, honest effort, checkable predictions), versioning, and "design to the decision." Install it into the bot's profile.

## Install

**Backend** (on the machine running Hermes): copy this folder to `~/.hermes/plugins/hermes-spaces`, then

```sh
hermes plugins enable hermes-spaces
```

After updating, restart the process hosting the Python router (the dashboard service for Desktop over SSH, and the gateway service if it also serves the Webapp API). The public dashboard manifest is static; an authenticated `/api/plugins/hermes-spaces/health` verifies the loaded backend version.

**Mac / desktop app:**

1. Open **Capabilities → Plugins → Install from Git**.
2. In the single repository field enter `jamahr/hermes-plugins/hermes-spaces` (equivalently `https://github.com/jamahr/hermes-plugins#hermes-spaces`). The final segment is the subdirectory; there is no separate subdirectory field. Choose **Review repository**.
3. Open **Advanced**. In Hermes Desktop 1.0.0 the dialog lists **Agent plugin** and **Desktop UI** under "This package includes" and installs both; there is no checkbox to leave one out. If either half is already installed, turn on **Force reinstall (replace if already installed)**; that replaces the server copy with this version too.
5. Choose **Install**, then restart the app. Switch on **Spaces** in the Desktop UI column if it is off. The desktop half is opt-in.

Requires Hermes ≥ 0.21.5. Tested against renderer/backend v0.23.1, and checked on Hermes Desktop v1.0.0 in both the Portal and classic shells (the Spaces page, a space's sandboxed view with its data and the host-to-view bridge, and the Ask panel's hand-off all load without errors). The Portal sidebar shows a Spaces row only when it is turned on; open Spaces any time from the command palette (Open Spaces).

## Tests

- `tests/render-artifact.cjs <space-dir> <out>` renders an artifact standalone in light and dark at 390, 820, and 1180 px. It fails on JS errors and flags horizontal overflow.
- `tests/sheets.cjs <space-dir> <out> [width]` opens every details panel, checks it isn't empty, exercises facts search, and walks Approve through confirm, running and done.
- `node tests/approve-ui.cjs` clicks Approve and Run it through the real desktop plugin with a sandboxed fixture, without running a bot. It checks the receipt, a 409 refusal, missing and dropped replies, and an interrupted job on page load. With a disposable space ID it runs the original loopback Webapp smoke and invokes that space's bot.
- `node tests/large-doc.cjs` mounts the real desktop module and the SDK's real `SandboxedFrame` with a synthetic 3 MB snapshot. It proves the same plugin with the shell disabled stays blank, the shipped one renders it with the bridge working, and a snapshot over the backend cap shows its `data too large` message.
- `node tests/render-real-space.cjs <space-dir-copy>` mounts a real space folder the same way and fails if the view is blank or throws. It prints sizes and booleans only.
- `python3 -I -m unittest discover -s tests -v` mounts the real FastAPI router with temporary space/profile data and no bot invocation. It verifies the on-disk job and audit records, an abrupt worker process death, two listeners sharing one jobs directory, and Ask thread rotation.
- `tests/side_backend.py <port>` serves the current `dashboard/plugin_api.py` on a loopback side port under the same route prefix, to try backend changes in a real UI before restarting the host (Hermes mounts plugin routes once at start). The old end-to-end live script depended on one deployment's spaces and is not included.

## Limits

- `ctx.socket` isn't used, so data refreshes by polling (30 s per space, 1 s while an answer streams).
- One ask runs at a time per space.
- The frame is a `data:` URL, and Chromium refuses a URL over 2 MiB, which leaves the frame blank. When the document would pass 1.5 MB the plugin loads a small shell and sends the document over `postMessage` instead; the sandbox is unchanged. The backend serves `data/latest.json` up to 8 MiB (other JSON files 2 MiB) and returns a `data_error` (`data too large: N MB`) that the page shows, rather than failing or going blank.
- Approval job leases require a POSIX backend (this deployment is Linux).
- Native Mac install and the Hermex iPhone app have not been verified yet.
