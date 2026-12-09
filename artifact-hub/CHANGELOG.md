# Changelog

## 0.3.0

- The Desktop sidebar row, page title, loading/error states and the ⌘K command are renamed from *Library* to *Artifacts* ("Open Library" is now "Open Artifacts"). Reason: Hermes Desktop 1.0.0's redesigned shell renamed its built-in Artifacts page to *Library*, which collided with this plugin's old name.
- ⌘K search keeps *library* as a keyword alias, so typing "library" still finds the row.
- Unchanged on purpose: plugin id, route `/artifact-hub`, API paths, storage keys (`navPrefs`), skill name, row icon.
- In the classic shell core still has its own *Artifacts* row; two rows with that name can appear there.

## 0.2.3

- Desktop frame loads a shell and receives the document over `postMessage` past 1.5 MB (Chromium refuses data: URLs over 2 MiB).
