---
name: artifact-hub
description: Use when making HTML pages, decks or explainers. Publish.
version: 0.4.0
---

# Artifact hub

Give each HTML page, deck or explainer a private URL rather than a file to download.

## Do this every time you make an HTML file for him
1. Write one self-contained `.html` file under a configured allowed root. Inline CSS and JS. Use theme variables with fallbacks: `var(--foreground)`, `var(--background)`, `var(--muted-foreground)`, `var(--accent)`, `var(--border)`, `var(--card)`.
2. Call `artifact_publish(path=..., title=...)` (add `deliverable=` and `cover=` for a multi-page deliverable, see below). Writing the file with `write_file` already auto-publishes it; calling the tool gives you the url. Re-running on the same path is safe: edits become new versions.
3. Share the `url` as a plain https link on its own line, so Hermex makes it tappable. Do not wrap it in markdown or send the file as an attachment.
4. On desktop, also open it in the in-app browser with `desktop_preview`.

He signs in once to the dashboard to open the link. It is not public.

## One artifact per deliverable
The Artifacts page lists deliverables, not files. A deliverable is the thing he asked for; its HTML pages sit inside it.
- **One HTML file is still the default for a deck or an explainer.** Do not split a deck into a file per slide.
- **Several pages that belong together** (a walkthrough, a design study with a deck plus route pages): publish every page with the same `deliverable="<title>"`, and `cover=true` on the page that should open first (the deck, the walkthrough index). Example: `artifact_publish(path=".../deck.html", deliverable="Desk design study", cover=true)`, then `artifact_publish(path=".../route-a.html", deliverable="Desk design study")`.
- Without `deliverable=`, a page joins the newest deliverable made by this same session in the same project folder within 24 h; otherwise it starts its own. Pages in sibling folders (deck in `deck/`, routes in `routes/`) do not group by themselves: pass `deliverable=`.
- A page's own name for the cover is automatic when its filename says deck, index, walkthrough, cover or main. The deliverable's title is the cover page's `<title>`, so give pages real `<title>` text, not the filename.
- Share `deliverable_url` (from the tool result) for a multi-page deliverable and `url` for a single page. Re-publishing a page never moves it between deliverables.
- Never publish scratch copies: files under the store's `tmp/job-*` folders are comment-job work copies and are skipped.

External images must be inlined or on an allowed CDN; otherwise save them next to the page.

## When he says "address my comments" (or a comment job sends you one)
- `artifact_comments()` lists open threads with the anchored element (selector, text, html snippet).
- Make the smallest edit to that page file that satisfies the thread. Never touch other files.
- Then `artifact_reply(id, thread_id, body, resolve=true)` saying what changed in 60 words or fewer. Questions get an answer in 80 words or fewer, verdict first, and no resolve.

## Deck conventions
One file, one `<section class="slide">` per slide, arrow-key and click navigation, a slide counter, and `@media print` CSS that shows every slide on its own page so Export > PDF works.
