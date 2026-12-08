// Focus has no dashboard tab or page script. The UI is the Desktop sidebar tab (desktop/plugin.js); this server half only
// serves the JSON API at /api/plugins/hermes-focus/. The dashboard loader still injects the entry named in manifest.json for
// every listed plugin, so this file exists, empty of code on purpose (no data, no requests).
