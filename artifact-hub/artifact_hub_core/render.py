"""Compose the document the viewer's sandboxed iframe loads: theme fallbacks, asset inlining, the bridge."""

from __future__ import annotations

import base64
import mimetypes
import os
import re
from pathlib import Path
from urllib.parse import unquote

from . import htmlscan, paths
from .paths import Refused

BRIDGE_JS = (Path(__file__).with_name("bridge.js")).read_text(encoding="utf-8")
# Answers the hub page's "This screen isn't working" request for a cleaned copy of what the frame shows (screen_feedback.py).
SNAPSHOT_JS = (Path(__file__).with_name("snapshot.js")).read_text(encoding="utf-8")

# Sandbox: scripts, popups, modals, forms, downloads; NEVER allow-same-origin.
SANDBOX = "sandbox allow-scripts allow-popups allow-modals allow-forms allow-downloads"
# Network policy for the frame: inline assets and selected public CDNs; no arbitrary image/media hosts
# or fetch/XHR/WebSocket/forms/frames/base.
NET_POLICY = (
    "default-src 'none'; "
    "script-src 'unsafe-inline' 'unsafe-eval' data: blob: https://cdn.jsdelivr.net https://cdnjs.cloudflare.com "
    "https://unpkg.com https://cdn.tailwindcss.com https://esm.sh; "
    "style-src 'unsafe-inline' data: https://fonts.googleapis.com https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com; "
    "font-src data: https://fonts.gstatic.com https://cdn.jsdelivr.net https://cdnjs.cloudflare.com; "
    "img-src data: blob: https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com; "
    "media-src data: blob: https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com; "
    "connect-src 'none'; frame-src 'none'; "
    "form-action 'none'; base-uri 'none'")
FRAME_NETWORK = ("cdn", "open")


def frame_mode() -> str:
    """Plugin setting ``frame_network``: ``cdn`` (default, NET_POLICY) or ``open`` (sandbox only, the old behaviour)."""
    return "open" if str(paths.settings().get("frame_network") or "cdn").strip().lower() == "open" else "cdn"


def frame_csp(mode: str | None = None) -> str:
    return SANDBOX if (mode or frame_mode()) == "open" else SANDBOX + "; " + NET_POLICY


def render_headers(mode: str | None = None) -> dict:
    return {
        "Content-Security-Policy": frame_csp(mode),
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "no-store",
    }


INLINE_TOTAL = 4 * 1024 * 1024
INLINE_ONE = 2 * 1024 * 1024
ASSET_MAX = 32 * 1024 * 1024
ASSET_TYPES = {
    "css": "text/css", "js": "text/javascript", "mjs": "text/javascript", "json": "application/json",
    "svg": "image/svg+xml", "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif",
    "webp": "image/webp", "avif": "image/avif", "ico": "image/x-icon", "bmp": "image/bmp",
    "woff": "font/woff", "woff2": "font/woff2", "ttf": "font/ttf", "otf": "font/otf",
    "mp4": "video/mp4", "webm": "video/webm", "mp3": "audio/mpeg", "wav": "audio/wav", "ogg": "audio/ogg",
    "m4a": "audio/mp4", "vtt": "text/vtt", "wasm": "application/wasm", "map": "application/json",
}

THEME_CSS = (
    ":root{color-scheme:light dark;--background:#ffffff;--foreground:#1a1a1a;--muted-foreground:#6b6b6b;"
    "--accent:#3b6cf6;--border:#e3e3e3;--card:#f7f7f8}"
    "@media (prefers-color-scheme:dark){:root{--background:#161616;--foreground:#ececec;--muted-foreground:#9a9a9a;"
    "--accent:#7b9bff;--border:#333333;--card:#1f1f1f}}"
)
THEME_TAG = f'<style data-artifact-hub="theme">{THEME_CSS}</style>'
# Desk quick replies: the viewer decided this page may use them. The bridge re-reads the flag; without it a [data-qr]
# tap is just a tap. The class is added here, in the head, so the page's own scripts already see it.
QR_TAG = ('<script data-artifact-hub="qr">window.__artifactHubQr=1;'
          'document.documentElement.classList.add("qr-ready")</script>')

_REL_TAGS = frozenset(("img", "source", "script", "video", "audio", "track", "embed", "link"))
_STYLE_ATTR = re.compile(r"""(\sstyle\s*=\s*")([^"]*)(")""", re.I)
# What may be turned into a data: URI inside the frame. Data-like files (json, map, vtt, wasm) are never inlined.
INLINE_EXTS = frozenset(("png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "ico", "css", "woff", "woff2", "ttf", "otf", "js", "mjs"))


def is_relative(url: str) -> bool:
    u = url.strip()
    if not u or u.startswith(("#", "//", "/")) or u.lower().startswith(("data:", "javascript:", "blob:", "about:")):
        return False
    return not re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*:", u)


def asset_file(src_dir: Path, rel: str) -> Path:
    """Resolve ``rel`` below ``src_dir`` or raise Refused. Regular, non-hidden, allowlisted type, confined."""
    rel = unquote(rel.split("?", 1)[0].split("#", 1)[0])
    if not rel or "\0" in rel or rel.startswith("/") or "\\" in rel:
        raise Refused("bad_path", "bad asset path")
    base = Path(os.path.realpath(src_dir))
    real = Path(os.path.realpath(base / rel))
    try:
        sub = real.relative_to(base)
    except ValueError:
        raise Refused("outside", "asset is outside the artifact's folder", 403)
    if any(p.startswith(".") for p in sub.parts):
        raise Refused("hidden_path", "hidden files are refused", 403)
    ext = real.suffix.lower().lstrip(".")
    if ext not in ASSET_TYPES:
        raise Refused("type_not_allowed", f"file type .{ext} is not served", 403)
    return real


def asset_type(real: Path) -> str:
    ext = real.suffix.lower().lstrip(".")
    return ASSET_TYPES.get(ext) or mimetypes.guess_type(str(real))[0] or "application/octet-stream"


def _data_uri(real: Path, remaining: int) -> tuple[str | None, int]:
    try:
        data, _ = paths.read_regular(real, min(INLINE_ONE, remaining))
    except (Refused, OSError, FileNotFoundError):
        return None, 0
    return f"data:{asset_type(real)};base64,{base64.b64encode(data).decode()}", len(data)


def _edit(html: str, edits: list[tuple[int, int, str]]) -> str:
    if not edits:
        return html
    edits.sort(key=lambda e: (e[0], e[1]))
    out, last = [], 0
    for a, b, text in edits:
        if a < last:
            continue
        out.append(html[last:a])
        out.append(text)
        last = b
    out.append(html[last:])
    return "".join(out)


def _wants(t: htmlscan.Tag, attr: htmlscan.Attr) -> bool:
    """Is this attribute one whose relative URL should be inlined?"""
    if t.name == "link":
        if attr.name != "href":
            return False
        rel = t.get("rel")
        return bool(rel and re.search(r"stylesheet|icon|preload", rel.value, re.I))
    return attr.name in ("src", "poster")


def inline_assets(html: str, src_dir: Path) -> tuple[str, list[str], bool]:
    """Replace relative asset URLs with data URIs (the sandboxed frame has an opaque origin, so cookie-authed asset
    requests are not reliable). Only images, stylesheets, fonts and scripts under the artifact's folder are inlined,
    never hidden files, 2 MiB each / 4 MiB in all. Returns (html, uninlined, has_relative_left)."""
    state = {"left": INLINE_TOTAL}
    skipped: list[str] = []

    def conv(url: str) -> str | None:
        if not is_relative(url):
            return None
        try:
            real = asset_file(src_dir, url)
        except Refused:
            skipped.append(url)
            return None
        sub = real.relative_to(Path(os.path.realpath(src_dir)))
        if real.suffix.lower().lstrip(".") not in INLINE_EXTS or "node_modules" in sub.parts or not real.is_file():
            skipped.append(url)
            return None
        uri, n = _data_uri(real, state["left"])
        if uri is None:
            skipped.append(url)
            return None
        state["left"] -= n
        return uri

    edits: list[tuple[int, int, str]] = []
    skip_until = 0
    style_end = re.compile(r"</style", re.I)
    no_style_end = False  # once one <style> has no </style> after it, none of the later ones can have one either
    for t in htmlscan.iter_tags(html, _REL_TAGS | {"style"}):
        if t.start < skip_until:
            continue
        if t.name == "style":
            if not t.closed:
                break
            m = None if no_style_end else style_end.search(html, t.end)
            if not m:
                no_style_end = True
                continue
            body = html[t.end:m.start()]
            new = htmlscan.css_urls(body, conv)
            if new != body:
                edits.append((t.end, m.start(), new))
            skip_until = m.start()
            continue
        for a in t.attrs:
            if a.vstart < 0 or not a.quote or not _wants(t, a):
                continue
            new = conv(a.value)
            if new is not None:
                edits.append((a.vstart, a.vend, new))

    out = _edit(html, edits)

    def style_attr(m: re.Match) -> str:
        return m.group(1) + htmlscan.css_urls(m.group(2), conv) + m.group(3)

    out = _STYLE_ATTR.sub(style_attr, out)
    return out, skipped, bool(skipped)


def has_unresolved_relative(html: str) -> bool:
    for t in htmlscan.iter_tags(html, _REL_TAGS):
        for a in t.attrs:
            if a.vstart >= 0 and a.quote and _wants(t, a) and is_relative(a.value):
                return True
    return False


def compose(snapshot: bytes, item_id: str, src_dir: Path | None, for_export: bool = False,
            base_href: str | None = None, capture: bool = False, quick_reply: bool = False) -> tuple[bytes, list[str]]:
    """Return (document bytes, uninlined asset list). ``quick_reply``: dated, un-archived Desk page: mark the document
    ``qr-ready`` (set before the page's own scripts run) so its hidden ``[data-qr]`` buttons show and the bridge sends them.
    ``capture``: for server-side Chromium (thumbnails, PDF/PNG):
    assets are inlined, no bridge, no <base>. ``for_export`` is the legacy spelling of the same thing."""
    capture = capture or for_export
    html = snapshot.decode("utf-8", errors="replace")
    skipped: list[str] = []
    left = False
    if src_dir is not None:
        html, skipped, left = inline_assets(html, src_dir)
    head_bits = THEME_TAG
    if quick_reply and not capture:
        head_bits += QR_TAG
    if base_href and left and not capture and frame_mode() == "open":  # base-uri 'none' (the default policy) would refuse it
        head_bits += f'<base href="{base_href}">'
    edits: list[tuple[int, int, str]] = []
    head = htmlscan.first_tag(html, "head")
    if head is not None and head.closed:
        edits.append((head.end, head.end, head_bits))
    else:
        root = htmlscan.first_tag(html, "html")
        if root is not None and root.closed:
            edits.append((root.end, root.end, "<head>" + head_bits + "</head>"))
        else:
            edits.append((0, 0, "<head>" + head_bits + "</head>"))
    script = ""
    if not capture:
        script = "<script data-artifact-hub=\"bridge\">" + (SNAPSHOT_JS + "\n" + BRIDGE_JS).replace("</script", "<\\/script") + "</script>"
        idx = -1
        for m in re.finditer(r"</body>", html, re.I):
            idx = m.start()
        edits.append((idx, idx, script) if idx >= 0 else (len(html), len(html), script))
    return _edit(html, edits).encode("utf-8"), skipped
