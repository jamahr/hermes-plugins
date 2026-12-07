---
name: artifact-hub
description: Use when making HTML pages, decks or explainers. Publish.
version: 0.2.1
---

# Artifact hub

Give each HTML page, deck or explainer a private URL rather than a file to download.

## Do this every time you make an HTML file for him
1. Write one self-contained `.html` file under a configured allowed root. Inline CSS and JS. Use theme variables with fallbacks: `var(--foreground)`, `var(--background)`, `var(--muted-foreground)`, `var(--accent)`, `var(--border)`, `var(--card)`.
2. Call `artifact_publish(path=..., title=...)`. Writing the file with `write_file` already auto-publishes it; calling the tool gives you the url. Re-running on the same path is safe: edits become new versions.
3. Share the `url` as a plain https link on its own line, so Hermex makes it tappable. Do not wrap it in markdown or send the file as an attachment.
4. On desktop, also open it in the in-app browser with `desktop_preview`.

He signs in once to the dashboard to open the link. It is not public.

External images must be inlined or on an allowed CDN; otherwise save them next to the page.

## When he says "address my comments" (or a comment job sends you one)
- `artifact_comments()` lists open threads with the anchored element (selector, text, html snippet).
- Make the smallest edit to that page file that satisfies the thread. Never touch other files.
- Then `artifact_reply(id, thread_id, body, resolve=true)` saying what changed in 60 words or fewer. Questions get an answer in 80 words or fewer, verdict first, and no resolve.

## Deck conventions
One file, one `<section class="slide">` per slide, arrow-key and click navigation, a slide counter, and `@media print` CSS that shows every slide on its own page so Export > PDF works.
