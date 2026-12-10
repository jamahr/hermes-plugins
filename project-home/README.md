# Project Home for Hermes Desktop

A Cowork-style project workspace: a stable **Projects** navigation item, a projects hub, and a project home showing the work and its context together.

## Features

- Projects hub with search, creation, recent activity, and project shortcuts.
- **Archive:** Active / Archived tabs on the hub (`#/projects-home?view=archived`). Archived projects list their chat count, last activity and folder; open one (with an archived banner) or restore it. Archiving shows an Undo toast.
- Project page with notes above recent chats and automated runs, plus a New session button and collapsible context modules in the sidebar.
- Native composer project picker. It re-anchors the chat you're looking at, including a fresh draft you haven't sent yet, so the agent sees the project on the first message. Only a window with no session at all gets a new chat, and its draft text is carried over.
- **Project notes:** a visible text area for objectives, considerations, and high-level direction—not a detailed/exhaustive plan or standing instructions. Explicit Save, saved/unsaved indicators, and conflict detection. Stored in `PROJECT_NOTES.md`.
- **Instructions:** edit the effective project-root context file; ancestor sources are reported read-only.
- **Context:** add text notes, or select/drop multiple files and folders into `context/`, preserving folder structure. Choose whether conflicts are renamed, replaced, or skipped; review per-file progress, cancel, and retry failures. The context browser groups folders, previews text, and shows metadata for binary files.
- **Memory:** view/edit `MEMORY.md`, with a preview on the project page.
- **Scheduled:** create, pause/resume, and remove project-scoped tasks with schedule, next-run, and state details.
- Pin sessions in Hermes' native Pinned section. Pin projects as navigation shortcuts under Projects (the SDK cannot add projects to the native Pinned section).

## Install in the Mac app

Connect Hermes Desktop to your backend and select the intended profile.

1. Open **Capabilities → Plugins → Install from Git**.
2. In the single repository field enter `jamahr/hermes-plugins/project-home` (equivalently `https://github.com/jamahr/hermes-plugins#project-home`). The final segment after the repository is the subdirectory; there is no separate subdirectory field. Choose **Review repository**.
3. Open **Advanced**. In Hermes Desktop 1.0.0 the dialog lists **Agent plugin** and **Desktop UI** under "This package includes" and installs both; there is no checkbox to leave one out. If either half is already installed, turn on **Force reinstall (replace if already installed)**; that replaces the server copy with this version too.
4. Install, then enable **Project Home** in the Desktop UI column if it is off.
5. Click **Projects** in the sidebar.

**Already installed from the old repository?** Project Home used to live in a separate private repository (`hermes-project-home`), which is superseded by this folder. Use the same Install from Git steps with `jamahr/hermes-plugins/project-home` and turn on **Advanced → Force reinstall** so the Mac replaces its old Desktop copy.

For a fresh backend, also select the Agent plugin target and enable it for the intended profile. The Python backend must be enabled before its API can execute. Desktop files are installed on the Mac; project folders and the backend run on the connected server. Installing the backend on a VPS alone does not install the Mac UI.

On the server you can instead copy this folder into `~/.hermes/plugins/project-home` and run `hermes plugins enable project-home`.

Tested against Hermes Desktop renderer v0.22.7, and checked on Hermes Desktop v1.0.0 in both the Portal and classic shells (Projects row, board, New project, project page, composer project picker). Uses the current SDK's `host.openSession`, `host.sessions.pin`, `useGatewayActivationEpoch`, and plugin REST transport; older versions may require an update.

## Updating

When Hermes Desktop talks to a remote backend, **Update** only refreshes the server half. Project Home detects this and shows a banner on the Projects page with **Reinstall on this Mac**.

Use **Capabilities → Plugins → Update** on Project Home. If the Desktop half does not update, use Install from Git with `jamahr/hermes-plugins/project-home`, then **Advanced → Force reinstall**.

## Notes and agent awareness

Saving notes deliberately enables a small, marked reference in the effective root instructions file without replacing existing content. It tells project sessions to read `PROJECT_NOTES.md` as user-authored direction, not an exhaustive plan, and not to rewrite it without a request. Viewing a project does not modify files. New projects scaffold only missing files.

If ancestor or higher-priority instructions prevent safe root-level activation, the UI reports that notes were saved but agent awareness could not be enabled. A new session was live-tested reading a test objective from saved notes. Already-running chats may need to read notes again after changes.

## Remote access and safety

`ctx.rest` uses the active connection's profile-scoped `/api/plugins/project-home/` API. Native Desktop SSH mode forwards the server dashboard over a loopback tunnel. Public dashboard exposure and the browser Webapp are not required for normal use.

File operations use no-follow directory handles and descriptor-relative reads/writes within the registered project folder. Upload bodies are bounded before multipart parsing. Saves check expected existence and modification time. This is not an atomic compare-and-swap against external writers; a change in the final check-to-rename window can still be overwritten.

## Changelog

- **0.6.0:** Archived-projects view, restore, and archive undo. Fixed the composer picker on fresh drafts. It used to treat an unsent draft as "no chat", create a second chat in the project and leave the composer on the original draft, so the first message ran with no project. It now moves the draft in place with `session.workspace.move`, and warns if the window doesn't pick up the folder.

- **0.6.1:** Board columns no longer reset to To Do after a restart (startup load now retries).
- **0.6.2:** "Out of date" banner when the Mac's Desktop half is older than the server's copy, with a one-click reinstall link.
- **0.6.3:** Projects sidebar row and pinned-project rows use the `briefcase` icon (was `project`, which Kanban also uses).

## Known limitations

- Project shortcuts are separate navigation rows, not entries inside native Pinned.
- The SDK exposes session pin mutation but no reactive pin-state reader. Pins changed elsewhere may show stale state on the project page; native Pinned remains authoritative.
- The file-browser action opens the existing files pane without changing its working directory.
- Uploads are limited to 10 MiB per file and 1000 files / 500 MiB per batch. OAuth-remote uploads depend on the core transport and may be unavailable; SSH is the target.
- Reload can return the app to its default route; reopen Projects. Notes persist independently of navigation.
- The browser-rendered desktop interface was exercised on Linux. Native Mac installation still needs a user-side check.

## Verification

Backend tests cover file/context routes, folder confinement, no-follow operations, upload bounds, existence/mtime conflicts, instruction discovery, and notes activation. See `tests/test_v4.py` for nested paths, conflict policies, confinement, and recursive listings; `tests/v4-upload.test.cjs` checks the upload workflow against a mocked transport. The v0.4 backend requires a gateway reload before live use.

Live renderer checks covered project creation; Instructions, Context, and Memory edits; scheduled-task creation/removal; starting a session with a real response; Recents; project/session pinning; notes persistence across reload; and a new session correctly reading the saved objective. Test projects/sessions were archived and temporary folders/tasks removed.

Run the Node suites with `node --test tests/*.test.cjs` and the backend suite with `pytest tests` (needs a Hermes checkout on `PYTHONPATH` for `hermes_cli`, plus `fastapi`, `httpx`, `python-multipart` and `ruamel.yaml`). The live-browser smoke scripts used during development are not included because they depend on a specific local setup.
