# Artifact Hub

A dashboard and desktop home for published HTML artifacts and Hermes Spaces. Artifacts run in opaque-origin sandboxed frames; comments and edits open in the web viewer.

## Mac desktop app

The plugin installs straight from this repository. It adds an **ARTIFACTS** tab to the top of the left sidebar, beside **SESSIONS** and **BOTS**. The tab lists your pinned and recent artifacts and your Spaces; click a row to open it in the main area, or **Open all** for the full page (also reachable from the ⌘K palette: *Open Artifacts*). Right-click the tab strip to hide or show the tab. It has no close button.

1. In Hermes Desktop, connect to the intended remote backend and open **Capabilities → Plugins → Install from Git**.
2. In the single repository field enter `jamahr/hermes-plugins/artifact-hub` (equivalently `https://github.com/jamahr/hermes-plugins#artifact-hub`). The final segment after the repository is the subdirectory; there is no separate subdirectory field.
3. Review the unverified plugin and its requested target profile, then install and enable both halves (leave **Desktop UI** checked). Set `public_base` to your dashboard's externally reachable URL for web links. Authenticate to the dashboard when the browser asks.
4. Look for the ARTIFACTS tab beside BOTS at the top of the left sidebar. Optional: to hide the old **Spaces** sidebar entry, flip only its **Desktop UI** switch off in Capabilities → Plugins. **Never click Remove/Uninstall on Spaces**: that deletes the server half that runs every Space (Ask, Approve, data), and this hub reads Spaces through it.

### Updating

With a remote backend, the app's Update button in Capabilities → Plugins refreshes only the backend half; the desktop half on your Mac is its own copy, made by Install from Git. To update it, repeat steps 1–3 with the same repository and open **Advanced → Force reinstall (replace if already installed)** before pressing Install, then restart the app (or use **Rescan** on the Plugins page) so the new tab loads. If the old build left a second **Artifacts** sidebar row, it disappears with the update.

Ask and Approve remain in the web viewer and the old Spaces plugin.

## Limits

Prototype, not independently security audited. Desktop documents use sandboxed frames, and comments open in the web viewer. Relative assets that exceed the inline limit may not display. The dashboard authenticates plugin API routes; do not expose them outside its authenticated mount. Configure the public base URL for your installation before sharing links.

## Tests

From the `artifact-hub` folder, with a Hermes checkout on `PYTHONPATH`:

```
PYTHONPATH=<hermes-agent checkout> python3 -m unittest discover -s tests
PYTHONPATH=<hermes-agent checkout> python3 -m unittest discover -s tests/spaces
PYTHONPATH=<hermes-agent checkout> python3 -m unittest discover -s tests/security
```

The browser-driven tests skip themselves unless their tools are present. Optional environment variables: `NODE_BIN` (node binary, default `node` on `PATH`), `NODE_PATH` (a `node_modules` folder containing `playwright`), `CHROME_BIN` (a Chromium binary, default Playwright's own) and `ARTIFACT_HUB_TEST_SPACES_API` (path of a hermes-spaces `dashboard/plugin_api.py`; needed by the Spaces harness and the security browser test). Spaces tests use the synthetic Space in `tests/fixtures/sample-space`.
