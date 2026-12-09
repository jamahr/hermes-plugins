# Artifact Hub

A dashboard and desktop home for published HTML artifacts and Hermes Spaces. Artifacts run in opaque-origin sandboxed frames; comments and edits open in the web viewer.

## Mac desktop app

The plugin installs straight from this repository. It adds one row to the left sidebar (right after Messaging), named **Artifacts** in the redesigned (Portal) shell and **Artifact Hub** in the classic shell. The row opens a page listing your pinned and recent pages and decks and your Spaces. Clicking a Space opens it in the Spaces page, so Ask and Approve work there. Press ⌘K and run *Open Artifacts* (Portal) or *Open Artifact Hub* (classic) to reach it from anywhere. There is no sidebar tab: the SESSIONS | BOTS | tab slot is left free for another plugin. Why the name depends on the shell: Hermes Desktop 1.0.0's Portal shell renamed its own built-in Artifacts page to *Library*, so the plugin takes *Artifacts* there; the classic shell still has a core *Artifacts* row, so the plugin row is *Artifact Hub* there to avoid two rows with the same name. The label follows `<html data-shell>` and updates if you switch shells. (Earlier versions called this row *Library*; searching *library* in ⌘K still finds it.)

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

## Limits

Prototype, not independently security audited. Desktop documents use sandboxed frames, and comments open in the web viewer. Relative assets that exceed the inline limit may not display. The dashboard authenticates plugin API routes; do not expose them outside its authenticated mount. Configure the public base URL for your installation before sharing links.

## Tests

From the `artifact-hub` folder, with a Hermes checkout on `PYTHONPATH`:

```
PYTHONPATH=<hermes-agent checkout> python3 -m unittest discover -s tests
PYTHONPATH=<hermes-agent checkout> python3 -m unittest discover -s tests/spaces
PYTHONPATH=<hermes-agent checkout> python3 -m unittest discover -s tests/security
```

Desktop half: `node tests/desktop/home.cjs`, `node tests/desktop/nav.cjs`, and `node tests/desktop/bigdoc.cjs` (a 3 MB page renders in headless Chromium through the SDK's real `SandboxedFrame`; it needs the Hermes desktop source and its `node_modules`, see the file header). Chromium refuses a `data:` URL over 2 MiB, so a large page loads a small shell and the desktop sends it the document over `postMessage`.

The browser-driven tests skip themselves unless their tools are present. Optional environment variables: `NODE_BIN` (node binary, default `node` on `PATH`), `NODE_PATH` (a `node_modules` folder containing `playwright`), `CHROME_BIN` (a Chromium binary, default Playwright's own) and `ARTIFACT_HUB_TEST_SPACES_API` (path of a hermes-spaces `dashboard/plugin_api.py`; needed by the Spaces harness and the security browser test). Spaces tests use the synthetic Space in `tests/fixtures/sample-space`.
