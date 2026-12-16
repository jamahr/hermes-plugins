#!/usr/bin/env python3
"""Give every Space its own home-screen identity: a page of its own, a name, an icon, a manifest.

iOS takes the icon (apple-touch-icon) and the name from the page that is open at "Add to Home Screen". The viewer is one page
(index.html) and a Space is a hash route (#/s/<id>), so every Space used to install with the hub's icon and name. This script writes,
for each Space, `dashboard/app/s/<id>/` (served as a static plugin asset, like the rest of the app):

    index.html       the viewer shell with this Space's <title>, apple-mobile-web-app-title, apple-touch-icon, favicon, manifest;
                     data-space=<id> makes the viewer open #/s/<id> when no hash is given
    manifest.json    name, short_name, icons, start_url (this Space), scope (this folder), display standalone
(and app/s/index.json = {"spaces": [ids]}, which the hub page reads to know which Spaces have a page of their own)
    icon-180.png     the apple-touch-icon (opaque square: iOS rounds it itself)
    icon-512.png     the manifest icon
    favicon-32.png   the tab icon

Usage: make_space_pages.py [--spaces ROOT] [--app DIR] [--check]
  ROOT   folder of Spaces (default $HERMES_SPACES_ROOT or ~/.hermes/spaces); only folders with a space.json count
  --check  write nothing; exit 1 if any generated text file differs from what is committed (tests/test_space_pages.py runs this)

Icons: the glyph comes from space.json `icon` (heart, pulse; anything else gets the first letter), the colour from COLORS (warm for
home notes, cool for system health) or, for a new Space, a stable pick from PALETTE by its id. The hub keeps its own icon.
New Space? Run this script and commit the new folder; until then the Space still opens (from the hub page) with its own title.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1] / "dashboard" / "app"

# (top, bottom) of a vertical gradient; the glyph is white. Warm for the family Space, cool for system health.
COLORS = {
    "home-notes": ((247, 112, 52), (209, 48, 64)),
    "system-health": ((20, 156, 178), (24, 92, 170)),
}
PALETTE = [((127, 90, 240), (80, 52, 190)), ((46, 160, 90), (22, 110, 70)), ((226, 160, 30), (190, 100, 20)), ((220, 70, 140), (160, 40, 100)), ((90, 110, 130), (50, 66, 84))]
SHORT = {"home-notes": "Home", "system-health": "Sys health"}   # iOS shows ~12 characters under the icon
BG = "#f7f6f3"


def short_name(space_id: str, title: str) -> str:
    if space_id in SHORT:
        return SHORT[space_id]
    words = title.split()
    out = ""
    for w in words:
        if len((out + " " + w).strip()) > 12:
            break
        out = (out + " " + w).strip()
    return out or title[:12]


def colors(space_id: str):
    if space_id in COLORS:
        return COLORS[space_id]
    return PALETTE[int(hashlib.sha1(space_id.encode()).hexdigest(), 16) % len(PALETTE)]


def _gradient(size, top, bottom):
    im = Image.new("RGB", (size, size), top)
    d = ImageDraw.Draw(im)
    for y in range(size):
        t = y / (size - 1)
        d.line([(0, y), (size, y)], fill=tuple(round(top[i] + (bottom[i] - top[i]) * t) for i in range(3)))
    return im


def _heart_points(cx, cy, w, n=160):
    pts = []
    for i in range(n):
        t = 2 * math.pi * i / n
        x = 16 * math.sin(t) ** 3
        y = 13 * math.cos(t) - 5 * math.cos(2 * t) - 2 * math.cos(3 * t) - math.cos(4 * t)
        pts.append((cx + x * w / 34.0, cy - y * w / 34.0))
    return pts


def draw_icon(size: int, space_id: str, glyph: str, title: str) -> Image.Image:
    """A full-bleed opaque square, supersampled 4x, a white glyph about 60% of the width (readable at 60 px)."""
    k = 4
    s = size * k
    top, bottom = colors(space_id)
    im = _gradient(s, top, bottom)
    d = ImageDraw.Draw(im)
    white = (255, 255, 255)
    if glyph == "heart":
        d.polygon(_heart_points(s * 0.5, s * 0.53, s * 0.66), fill=white)
    elif glyph == "pulse":
        w = s * 0.11
        pts = [(0.19, 0.52), (0.35, 0.52), (0.42, 0.31), (0.52, 0.72), (0.60, 0.42), (0.65, 0.52), (0.81, 0.52)]
        pts = [(x * s, y * s) for x, y in pts]
        d.line(pts, fill=white, width=int(w), joint="curve")
        r = w / 2
        for x, y in (pts[0], pts[-1]):
            d.ellipse([x - r, y - r, x + r, y + r], fill=white)
    else:
        letter = (title.strip() or space_id)[0].upper()
        font = None
        for f in ("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf"):
            if Path(f).exists():
                font = ImageFont.truetype(f, int(s * 0.5))
                break
        font = font or ImageFont.load_default()
        d.text((s / 2, s / 2), letter, fill=white, font=font, anchor="mm")
    return im.resize((size, size), Image.Resampling.LANCZOS)


def page_html(hub_index: str, space_id: str, title: str, short: str) -> str:
    """The hub's index.html with this Space's identity. Every replacement must land, or the hub page changed under us."""
    def sub(text, old, new):
        if old not in text:
            raise SystemExit(f"index.html no longer contains {old!r}: update make_space_pages.py")
        return text.replace(old, new, 1)
    t = hub_index
    t = sub(t, '<html lang="en">', f'<html lang="en" data-space="{space_id}">')
    t = sub(t, '<meta name="apple-mobile-web-app-title" content="Artifacts">', f'<meta name="apple-mobile-web-app-title" content="{short}">')
    t = sub(t, '<link rel="icon" href="icon.svg" type="image/svg+xml">', '<link rel="icon" href="favicon-32.png" type="image/png" sizes="32x32">')
    t = sub(t, '<link rel="stylesheet" href="app.css">', '<link rel="stylesheet" href="../../app.css">')
    t = sub(t, '<title>Artifacts</title>', f'<title>{title}</title>')
    t = sub(t, '<script src="boot.js"></script>', '<script src="../../boot.js"></script>')
    t = sub(t, '<script type="module" src="app.js"></script>', '<script type="module" src="../../app.js"></script>')
    return t     # apple-touch-icon and manifest keep their relative names: they now resolve to this Space's own files


def manifest(space_id: str, title: str, short: str) -> dict:
    return {"name": title, "short_name": short, "description": f"{title}: a Hermes Space.", "start_url": f"./index.html#/s/{space_id}", "scope": "./", "display": "standalone",
            "background_color": BG, "theme_color": BG,
            "icons": [{"src": "icon-180.png", "sizes": "180x180", "type": "image/png"}, {"src": "icon-512.png", "sizes": "512x512", "type": "image/png"}]}


def spaces(root: Path):
    out = []
    for d in sorted(root.iterdir()) if root.is_dir() else []:
        sj = d / "space.json"
        if d.is_symlink() or not sj.is_file() or not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,47}", d.name):
            continue
        try:
            meta = json.loads(sj.read_text())
        except ValueError:
            continue
        out.append({"id": d.name, "title": str(meta.get("title") or d.name), "icon": str(meta.get("icon") or "")})
    return out


def esc(t: str) -> str:
    return t.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--spaces", type=Path, default=Path(os.environ.get("HERMES_SPACES_ROOT") or Path.home() / ".hermes" / "spaces"))
    ap.add_argument("--app", type=Path, default=APP)
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args(argv)
    hub = (a.app / "index.html").read_text()
    differs = []
    found = spaces(a.spaces)
    listing = json.dumps({"spaces": sorted(sp["id"] for sp in found)}, indent=2) + "\n"        # the hub reads this to know which Spaces have a page
    if a.check:
        if not (a.app / "s" / "index.json").is_file() or (a.app / "s" / "index.json").read_text() != listing:
            differs.append(str(a.app / "s" / "index.json"))
    else:
        (a.app / "s").mkdir(parents=True, exist_ok=True)
        (a.app / "s" / "index.json").write_text(listing)
    for sp in found:
        out = a.app / "s" / sp["id"]
        short = short_name(sp["id"], sp["title"])
        files = {"index.html": page_html(hub, sp["id"], esc(sp["title"]), esc(short)),
                 "manifest.json": json.dumps(manifest(sp["id"], sp["title"], short), indent=2) + "\n"}
        if a.check:
            for name, text in files.items():
                p = out / name
                if not p.is_file() or p.read_text() != text:
                    differs.append(str(p))
            for name in ("icon-180.png", "icon-512.png", "favicon-32.png"):
                if not (out / name).is_file():
                    differs.append(str(out / name))
            continue
        out.mkdir(parents=True, exist_ok=True)
        for name, text in files.items():
            (out / name).write_text(text)
        for size, name in ((180, "icon-180.png"), (512, "icon-512.png"), (32, "favicon-32.png")):
            draw_icon(size, sp["id"], sp["icon"], sp["title"]).save(out / name, optimize=True)
        print(f"wrote {out}")
    if differs:
        print("out of date:\n  " + "\n  ".join(differs))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
