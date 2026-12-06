# Artifact Hub

A dashboard and desktop home for published HTML artifacts and Hermes Spaces. Artifacts run in opaque-origin sandboxed frames; comments and edits open in the web viewer.

## Mac desktop app

The plugin installs straight from this repository:

1. In Hermes Desktop, connect to the intended remote backend and open **Capabilities → Plugins → Install from Git**.
2. In the single repository field enter `jamahr/hermes-plugins/artifact-hub` (equivalently `https://github.com/jamahr/hermes-plugins#artifact-hub`). The final segment after the repository is the subdirectory; there is no separate subdirectory field.
3. Review the unverified plugin and its requested target profile, then install and enable both halves. Set `public_base` to your dashboard's externally reachable URL for web links. Authenticate to the dashboard when the browser asks.
4. Open **Artifacts** in the sidebar. In Capabilities → Plugins, turn off the old **Spaces** desktop UI toggle to avoid a second sidebar entry. Do not remove its backend if you still need it.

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
