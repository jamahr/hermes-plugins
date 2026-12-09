# Changelog

## 0.3.0

- The Desktop sidebar row and the ⌘K command are named per shell, read from `<html data-shell>`: in the redesigned (Portal) shell the row is *Artifacts* ("Open Artifacts"); in the classic shell it is *Artifact Hub* ("Open Artifact Hub"). The page title and loading/error states say *Artifacts*.
- Why per shell: Hermes Desktop 1.0.0's Portal shell renamed its built-in Artifacts page to *Library*, which collided with this plugin's old *Library* row. Plain *Artifacts* would solve that but collide the other way in the classic shell, where core still has its own *Artifacts* row, so classic gets *Artifact Hub*.
- The row and command are re-registered when `data-shell` changes (a `MutationObserver` on `<html>`, disconnected when the plugin unloads), so flipping shells at runtime relabels them without a reload. Older desktops without `data-shell` get *Artifact Hub*.
- ⌘K search keeps *library* as a keyword alias (plus *artifacts* and *artifact hub*), so typing any of them finds the row.
- Unchanged on purpose: plugin id, route `/artifact-hub`, API paths, storage keys (`navPrefs`), skill name, row icon.

## 0.2.3

- Desktop frame loads a shell and receives the document over `postMessage` past 1.5 MB (Chromium refuses data: URLs over 2 MiB).
