# Changelog

## 0.4.0

One artifact per deliverable. The Artifacts page (Desktop and web viewer) used to list every HTML page as its own artifact, so a 14-page walkthrough was 14 cards and a comment-job bug added seven copies of one study. It now lists **deliverables**, each holding its pages.

- Deliverable layer over the page items: `{id, title, pages (in order), cover, project, created/updated, pinned, archived}`, stored beside the items (`<store>/deliverables/<id>.json`, atomic writes, the store lock). Pages keep their ids, per-page URLs, versions, comments, comment jobs and share links. A store without deliverable data reads as one deliverable per page (id `d-<page id>`, nothing written until you change it), so old stores need no migration to be read.
- Grouping on publish (auto-publish hook and `artifact_publish`): new optional `deliverable` (an id, or a title that is reused within the same session) and `cover`. Without them a page joins the newest deliverable made by the same session in the same project folder (the project plus its next two folder levels under `~/projects`, else the same parent folder) within 24 h. A session-less publish (cron) never groups implicitly. Cover: explicit, else a filename containing deck, index, walkthrough, cover or main, else the first page. The title is the cover page's `<title>` (the folder name when there is none). Re-publishing a page only makes a new version.
- Fix: pages written under the comment-job work folders (`<store>/tmp/job-*`) are never published (the store refuses them; the auto-publish hook skips them).
- API: `GET /deliverables` (search over deliverable and page titles, `archived`, `project`, pinned first), `GET|PATCH /deliverables/<id>` (rename, pin, archive, project, reorder `pages`, set `cover`), `POST /items/<id>/move` (`{deliverable}` or `{split:true}`), `POST /deliverables/<id>/merge` (`{into}`), plus `/desktop/…` twins. Item endpoints are unchanged; items gain `deliverable` and the list gains `deliverable_id`. A one-page deliverable and its page stay in step on pin, archive and project.
- Web viewer: the grid shows deliverables (cover thumbnail, title, “N pages”, edited time, pin). A deliverable opens at `#/d/<id>` on its cover with a page switcher: up to 6 pages a tab strip (cover first, each tab numbered), more than 6 previous/next buttons around a numbered list of every page with its full title (arrow keys step through pages either way; the tab strip no longer runs off the edge); `#/a/<page id>` links still open that page and show its siblings. Page menu: *Move to…* (pick a deliverable), *Split out*, *Set as cover*; the old project mover is now *Move to project…*. Deliverable menu: Rename, Pin, Merge into…, Archive. Search matches page titles and names the matching page.
- Desktop: the same, built from SDK components (SearchField, SegmentedControl, Badge, Tabs, DropdownMenu, Dialog, ConfirmDialog, Button); more than 6 pages use previous/next plus a DropdownMenu page list instead of Tabs. `?d=<deliverable>&p=<page>` opens a deliverable; `?artifact=<page id>` still works.
- `scripts/migrate_deliverables.py`: dry run by default; `--apply` copies the store to `~/.hermes/backups/artifact-hub-store-<timestamp>/` (`cp -a`, file count verified) before writing. Explicit override table for the design studies and the walkthrough; scratch copies are archived, not deleted; idempotent. Also archived (never deleted) and listed in the dry run: a page whose source file is gone and whose path is under a `*-src/` or `src/` folder; the board walkthrough's 14 build parts (the built `walkthrough.html` is published as the one page of "Board walkthrough" on `--apply`); an older draft whose file was renamed to a newer one (Desk Route A).
- Bundled skill: publish a multi-page deliverable with `deliverable=` and mark the cover; one HTML file is still the default for a deck.

## 0.3.0

- The Desktop sidebar row and the ⌘K command are named per shell, read from `<html data-shell>`: in the redesigned (Portal) shell the row is *Artifacts* ("Open Artifacts"); in the classic shell it is *Artifact Hub* ("Open Artifact Hub"). The page title and loading/error states say *Artifacts*.
- Why per shell: Hermes Desktop 1.0.0's Portal shell renamed its built-in Artifacts page to *Library*, which collided with this plugin's old *Library* row. Plain *Artifacts* would solve that but collide the other way in the classic shell, where core still has its own *Artifacts* row, so classic gets *Artifact Hub*.
- The row and command are re-registered when `data-shell` changes (a `MutationObserver` on `<html>`, disconnected when the plugin unloads), so flipping shells at runtime relabels them without a reload. Older desktops without `data-shell` get *Artifact Hub*.
- ⌘K search keeps *library* as a keyword alias (plus *artifacts* and *artifact hub*), so typing any of them finds the row.
- Unchanged on purpose: plugin id, route `/artifact-hub`, API paths, storage keys (`navPrefs`), skill name, row icon.

## 0.2.3

- Desktop frame loads a shell and receives the document over `postMessage` past 1.5 MB (Chromium refuses data: URLs over 2 MiB).
