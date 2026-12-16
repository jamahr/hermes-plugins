"""\"This screen isn't working\": Andrew flags the screen he is looking at; his words plus the exact screen state are filed.

The host page (viewer or Space view) sends ONE request after a trusted tap: his words, a few optional one-tap reasons, the host's
view of the state (tab, open sheet, scroll, size, theme, data time) and a cleaned DOM copy of the frame the page's own bridge
produced. The frame can only answer a request the host makes; it can never file anything by itself.

What this module does with it, in order (a refused request writes nothing):
  1. ``clean``      strict validation and caps: unknown fields, over-long text, bad chips, bad ids are all refused.
  2. ``route_for``  which feedback log owns this screen: routes.json (Spaces by id, pages by id pattern), then the hub project of
                    the page, else the COO's catch-all. A route can only point inside the projects folder.
  3. ``file_report`` writes ``<capture dir>/capture.json`` (+ ``screen.html``, the sanitized DOM copy), appends one numbered entry to
                    the log's ``FEEDBACK.md`` in the screen-feedback-intake format, and one line to ``outbox.jsonl`` (what the COO
                    heartbeat gate reads; the existing wake path, no new job).
  4. ``render_picture`` (background thread, after the answer is sent) redraws the DOM copy in the locked-down server Chromium
                    (no scripts, CDN-only network) at the same size, theme and scroll, and writes ``screen.png``.

Nothing is sent anywhere outside this server. Free text is stored as plain text and never put in a prompt by this module.
"""
from __future__ import annotations

import fcntl
import json
import os
import re
import secrets
import threading
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from .paths import Refused

CHIPS = ("Can't tell if it's good or bad", "Don't know what you want from me", "Too much text", "Looks wrong or out of date")
MAX_WORDS = 2000
MAX_HTML = 1_500_000            # sanitized DOM copy, characters
MAX_FALLBACK = 4_000_000        # stored page version used when the live copy did not come back, bytes
MAX_TEXT = 160
MAX_BODY_FIELDS = {"surface", "words", "chips", "state", "snapshot"}
STATE_FIELDS = {"hash", "tab", "sheet", "selected", "scroll_x", "scroll_y", "viewport", "frame", "theme", "device", "version",
                "data_time", "client_time", "kind_of_view", "page"}
SNAP_FIELDS = {"html", "sx", "sy", "vw", "vh", "dark"}
ID_RX = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
_CTL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028\u2029]")
_CTL_LINE = re.compile(r"[\x00-\x1f\x7f-\x9f\u2028\u2029]+")
LOG_NAME = "FEEDBACK.md"
OUTBOX = "outbox.jsonl"
MAX_LOG_BYTES = 8 * 1024 * 1024
SNAP_CSP = ("sandbox; default-src 'none'; style-src 'unsafe-inline' data: https://fonts.googleapis.com https://cdn.jsdelivr.net "
            "https://cdnjs.cloudflare.com https://unpkg.com; font-src data: https://fonts.gstatic.com https://cdn.jsdelivr.net "
            "https://cdnjs.cloudflare.com; img-src data: blob: https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com; "
            "script-src 'none'; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'")
NY = ZoneInfo("America/New_York")
_THREADS: list[threading.Thread] = []   # tests join these
_LOCK = threading.Lock()

# Which log owns which screen lives in <feedback root>/routes.json (machine-specific, never in this repo):
#   {"spaces": {"<space id>": {"log_dir": "<folder under the projects root>", "surface": "<name>"}},
#    "items":  [{"id": "<page id>" | "match": "<regex on the page id>", "log_dir": "...", "surface": "..."}],
#    "default": {"log_dir": "...", "capture_dir": "...", "surface": "..."}}
# Without a map (or for a screen it does not name) a page uses its hub project's folder, else the default, else <feedback root>/inbox.


# ------------------------------------------------------------------ roots
def feedback_root() -> Path:
    env = os.environ.get("HERMES_FEEDBACK_ROOT")
    if env:
        return Path(env).expanduser()
    from .paths import hermes_home
    return hermes_home() / "feedback"


def projects_root() -> Path:
    env = os.environ.get("HERMES_FEEDBACK_PROJECTS")
    return Path(env).expanduser().resolve() if env else (Path.home() / "projects").resolve()


# ------------------------------------------------------------------ validation
def _plain(v, field: str, limit: int, required: bool = False) -> str:
    if v is None:
        v = ""
    if not isinstance(v, str):
        raise Refused("bad_request", f"{field} must be text")
    if len(v) > limit * 4:
        raise Refused("too_large", f"{field} is too long (at most {limit} characters)", 413)
    out = re.sub(r" {2,}", " ", _CTL_LINE.sub(" ", v)).strip()
    if len(out) > limit:
        raise Refused("too_large", f"{field} is too long (at most {limit} characters)", 413)
    if required and not out:
        raise Refused("bad_request", f"{field} is required")
    return out


def _int(v, field: str, lo: int, hi: int, default=None):
    if v is None:
        return default
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v != v:
        raise Refused("bad_request", f"{field} must be a number")
    return max(lo, min(hi, int(v)))


def _size(v, field: str):
    if v is None:
        return None
    if not isinstance(v, dict) or set(v) != {"w", "h"}:
        raise Refused("bad_request", f"{field} must be {{w, h}}")
    return {"w": _int(v.get("w"), field + ".w", 0, 20000, 0), "h": _int(v.get("h"), field + ".h", 0, 20000, 0)}


def clean(body) -> dict:
    """Validate one request. Raises Refused; nothing has been written when it does."""
    if not isinstance(body, dict):
        raise Refused("bad_request", "send an object {surface, words, chips, state, snapshot}")
    unknown = sorted(set(body) - MAX_BODY_FIELDS)
    if unknown:
        raise Refused("bad_request", "unknown field: " + ", ".join(str(u)[:30] for u in unknown[:3]))
    surf = body.get("surface")
    if not isinstance(surf, dict) or set(surf) - {"kind", "id", "title"}:
        raise Refused("bad_surface", "surface must be {kind, id, title}")
    kind = surf.get("kind")
    if kind not in ("item", "space"):
        raise Refused("bad_surface", "surface.kind must be item or space")
    sid = surf.get("id")
    if not isinstance(sid, str) or not ID_RX.fullmatch(sid):
        raise Refused("bad_surface", "surface.id is not an id")
    words = body.get("words")
    if words is not None and not isinstance(words, str):
        raise Refused("bad_request", "words must be text")
    words = (words or "")
    if len(words) > MAX_WORDS * 4:
        raise Refused("too_large", f"words are too long (at most {MAX_WORDS} characters)", 413)
    words = _CTL.sub("", words).replace("\r\n", "\n").replace("\r", "\n").strip()
    if len(words) > MAX_WORDS:
        raise Refused("too_large", f"words are too long (at most {MAX_WORDS} characters)", 413)
    chips = body.get("chips", [])
    if not isinstance(chips, list) or len(chips) > len(CHIPS) or any(c not in CHIPS for c in chips) or len(set(chips)) != len(chips):
        raise Refused("bad_chips", "chips must be a list of the offered reasons")
    if not words and not chips:
        raise Refused("empty", "say what is wrong, or tick a reason")
    st = body.get("state", {})
    if not isinstance(st, dict) or set(st) - STATE_FIELDS:
        raise Refused("bad_state", "unknown field in state: " + ", ".join(sorted(str(k)[:30] for k in set(st) - STATE_FIELDS)[:3])
                      if isinstance(st, dict) else "state must be an object")
    state = {
        "hash": _plain(st.get("hash"), "state.hash", 300),
        "tab": _plain(st.get("tab"), "state.tab", 80),
        "sheet": _plain(st.get("sheet"), "state.sheet", 120),
        "selected": [],
        "scroll_x": _int(st.get("scroll_x"), "state.scroll_x", 0, 1_000_000, 0),
        "scroll_y": _int(st.get("scroll_y"), "state.scroll_y", 0, 1_000_000, 0),
        "viewport": _size(st.get("viewport"), "state.viewport"),
        "frame": _size(st.get("frame"), "state.frame"),
        "theme": st.get("theme") if st.get("theme") in ("light", "dark") else "",
        "device": st.get("device") if st.get("device") in ("phone", "desktop") else "",
        "version": _int(st.get("version"), "state.version", 0, 10_000_000, None),
        "data_time": _plain(st.get("data_time"), "state.data_time", 40),
        "client_time": _plain(st.get("client_time"), "state.client_time", 40),
        "page": _plain(st.get("page"), "state.page", 120),
    }
    sel = st.get("selected", [])
    if not isinstance(sel, list) or len(sel) > 6:
        raise Refused("bad_state", "state.selected must be a short list")
    state["selected"] = [_plain(x, "state.selected", 80) for x in sel]
    snap = body.get("snapshot")
    snapshot = None
    if snap is not None:
        if not isinstance(snap, dict) or set(snap) - SNAP_FIELDS:
            raise Refused("bad_snapshot", "snapshot has unknown fields" if isinstance(snap, dict) else "snapshot must be an object")
        html = snap.get("html")
        if html is not None:
            if not isinstance(html, str):
                raise Refused("bad_snapshot", "snapshot.html must be text")
            if len(html) > MAX_HTML:
                raise Refused("too_large", "the page copy is too large to attach", 413)
        snapshot = {"html": html or "", "sx": _int(snap.get("sx"), "snapshot.sx", 0, 1_000_000, 0), "sy": _int(snap.get("sy"), "snapshot.sy", 0, 1_000_000, 0),
                    "vw": _int(snap.get("vw"), "snapshot.vw", 0, 5000, 0), "vh": _int(snap.get("vh"), "snapshot.vh", 0, 5000, 0),
                    "dark": snap.get("dark") is True}
    return {"surface": {"kind": kind, "id": sid, "title": _plain(surf.get("title"), "surface.title", MAX_TEXT)},
            "words": words, "chips": list(chips), "state": state, "snapshot": snapshot}


def peek_surface(body) -> tuple[str, str]:
    """(kind, id) of a request, validated the same way ``clean`` does; for the route to look the page up before filing."""
    surf = body.get("surface") if isinstance(body, dict) else None
    if not isinstance(surf, dict) or surf.get("kind") not in ("item", "space") or not isinstance(surf.get("id"), str) or not ID_RX.fullmatch(surf["id"]):
        raise Refused("bad_surface", "surface must be {kind: item|space, id}")
    return surf["kind"], surf["id"]


# ------------------------------------------------------------------ routing
def _load_routes() -> dict:
    p = feedback_root() / "routes.json"
    try:
        if p.is_symlink() or not p.is_file() or p.stat().st_size > 256 * 1024:
            return {}
        obj = json.loads(p.read_text(encoding="utf-8"))
        return obj if isinstance(obj, dict) else {}
    except (OSError, ValueError):
        return {}


def _safe_rel(rel) -> Path | None:
    """A project folder given relative to the projects root; None when it is not strictly inside it or is a symlink."""
    if not isinstance(rel, str) or not rel or rel.startswith(("/", "~")) or ".." in Path(rel).parts or "\x00" in rel:
        return None
    root = projects_root()
    path = root / rel
    try:
        cur = root
        for part in Path(rel).parts:       # no symlink anywhere on the way down
            cur = cur / part
            if cur.exists() and cur.is_symlink():
                return None
        real = path.resolve()
        if real != root and root not in real.parents:
            return None
        if path.exists() and not path.is_dir():
            return None
    except OSError:
        return None
    return path


def _from_entry(r: dict, via: str) -> dict | None:
    log_dir = _safe_rel(r.get("log_dir"))
    if log_dir is None:
        return None
    cap_rel = r.get("capture_dir")
    cap_dir = _safe_rel(cap_rel) if cap_rel else log_dir / "feedback"
    if cap_dir is None:
        return None
    return {"log_dir": log_dir, "capture_dir": cap_dir, "surface": _plain(r.get("surface") or log_dir.name, "surface", MAX_TEXT) or log_dir.name, "via": via}


def route_for(kind: str, sid: str, item_meta: dict | None = None) -> dict:
    """The feedback log that owns this screen: {log_dir, capture_dir (Paths), surface, via}. Never raises; the last resort is
    <feedback root>/inbox, so his words always land somewhere."""
    routes = _load_routes()
    cands: list[tuple[dict, str]] = []
    if kind == "space":
        spaces = routes.get("spaces") if isinstance(routes.get("spaces"), dict) else {}
        if isinstance(spaces.get(sid), dict):
            cands.append((spaces[sid], "space route"))
    else:
        for r in routes.get("items") if isinstance(routes.get("items"), list) else []:
            try:
                if isinstance(r, dict) and ((r.get("id") == sid) or (r.get("match") and re.search(str(r["match"]), sid))):
                    cands.append((r, "page route"))
                    break
            except re.error:
                continue
        proj = (item_meta or {}).get("project")
        if not cands and isinstance(proj, str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", proj):
            d = projects_root() / proj
            if d.is_dir() and not d.is_symlink():
                cands.append(({"log_dir": proj, "surface": f"Project {proj}"}, "hub project of the page"))
    for r, via in cands:
        got = _from_entry(r, via)
        if got:
            return got
    if isinstance(routes.get("default"), dict):
        got = _from_entry(routes["default"], "no route: catch-all")
        if got:
            return got
    inbox = feedback_root() / "inbox"
    return {"log_dir": inbox, "capture_dir": inbox, "surface": "Screens with no feedback log of their own", "via": "no route: catch-all"}


# ------------------------------------------------------------------ writing
def _now_et(now: datetime | None = None) -> datetime:
    return (now or datetime.now(timezone.utc)).astimezone(NY)


def _mkdir(path: Path) -> None:
    path.mkdir(parents=True, exist_ok=True)


def _write_private(path: Path, data: bytes) -> None:
    fd = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        os.write(fd, data)
        os.fsync(fd)
    finally:
        os.close(fd)


def _lock():
    root = feedback_root()
    _mkdir(root)
    fd = os.open(str(root / ".lock"), os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    fcntl.flock(fd, fcntl.LOCK_EX)
    return fd


def describe_state(state: dict) -> str:
    bits = []
    if state.get("page"):
        bits.append(state["page"])
    if state.get("tab"):
        bits.append(f"{state['tab']} tab")
    if state.get("sheet"):
        bits.append(f"sheet \"{state['sheet']}\" open")
    if state.get("selected"):
        bits.append("selected: " + ", ".join(state["selected"][:3]))
    if state.get("scroll_y"):
        bits.append(f"scrolled {state['scroll_y']} px")
    return "; ".join(bits) or "top of the page"


def _entry_text(n: int, title: str, rec: dict, cdir: Path, when: datetime, has_picture: bool, stored: bool = False) -> str:
    st = rec["state"]
    vp = st.get("viewport") or {}
    size = f"{vp.get('w')}x{vp.get('h')}" if vp.get("w") else "size unknown"
    head = f"## {when.strftime('%Y-%m-%d %H:%M')} ET (screen button, {st.get('device') or 'device unknown'} {size}, {st.get('theme') or 'theme unknown'})"
    words = rec["words"] or "(no words, reasons ticked only)"
    words_block = "\n".join(("   " + ln) if i else ln for i, ln in enumerate(words.split("\n")))
    chips = ("Reasons ticked: " + "; ".join(rec["chips"]) + ". ") if rec["chips"] else ""
    if stored:
        note = " (redrawn from the stored version of the page: the live copy did not come back, so it can differ from what he saw)"
    elif has_picture:
        note = ""
    else:
        note = " (no page copy came back, so there is no picture; the state is in capture.json)"
    pic = f"Picture: {cdir / 'screen.png'}" + note
    data = f" Data time: {st['data_time']}." if st.get("data_time") else ""
    ver = f" Version: v{st['version']}." if st.get("version") else ""
    return (f"\n{head}\n"
            f"{n}. **{title}** ({describe_state(st)}): \"{words_block}\"\n"
            f"   {chips}Capture: {cdir / 'capture.json'}. {pic}.{data}{ver} Link: {st.get('hash') or '(none)'}. "
            f"Diagnosis: (Opus to diagnose). Status: open.\n")


def _count_entries(text: str) -> int:
    return len(re.findall(r"(?m)^\d+\. \*\*", text))


def file_report(body: dict, *, item_meta: dict | None = None, space_title: str | None = None, now: datetime | None = None,
                fallback_html: bytes | None = None) -> dict:
    """Store one cleaned report. Returns {ok, id, item, surface, log, capture, picture}. Writes the capture folder, one log entry, one outbox line.
    ``fallback_html``: the stored version of a hub page, used for the picture only when the live page sent no copy of itself (no bridge,
    too big, timed out); the log says so."""
    rec = clean(body)
    kind, sid = rec["surface"]["kind"], rec["surface"]["id"]
    route = route_for(kind, sid, item_meta)
    when = _now_et(now)
    title = _plain((item_meta or {}).get("title") or space_title or rec["surface"]["title"] or sid, "title", MAX_TEXT) or sid
    surface_label = route["surface"] if route["via"] != "no route: catch-all" else f"{route['surface']} ({title})"
    stamp = when.strftime("%Y%m%d-%H%M%S") + "-" + secrets.token_hex(2)
    cdir = route["capture_dir"] / stamp
    log_path = route["log_dir"] / LOG_NAME
    snap = rec["snapshot"]
    stored = False
    if not (snap and snap["html"]) and fallback_html and len(fallback_html) <= MAX_FALLBACK:
        st_ = rec["state"]
        snap = {"html": fallback_html.decode("utf-8", errors="replace"), "sx": st_["scroll_x"], "sy": st_["scroll_y"], "dark": st_["theme"] == "dark",
                "vw": min(5000, (st_.get("frame") or {}).get("w") or 0), "vh": min(5000, (st_.get("frame") or {}).get("h") or 0)}
        stored = True
    has_pic = bool(snap and snap["html"])
    with _LOCK:
        fd = _lock()
        try:
            _mkdir(route["log_dir"])
            _mkdir(cdir)
            capture = {"id": stamp, "filed_at": when.isoformat(timespec="seconds"), "surface": {"kind": kind, "id": sid, "title": title, "label": surface_label},
                       "routed_by": route["via"], "words": rec["words"], "chips": rec["chips"], "state": rec["state"],
                       "snapshot": {k: v for k, v in (snap or {}).items() if k != "html"} | {"html_chars": len((snap or {}).get("html", ""))} if snap else None,
                       "picture": ("screen.png (drawn after filing; screen.picture-error.txt if it failed)" + ("; from the stored version of the page, the live copy did not come back" if stored else "")) if has_pic else None}
            _write_private(cdir / "capture.json", (json.dumps(capture, ensure_ascii=False, indent=1) + "\n").encode("utf-8"))
            if has_pic:
                _write_private(cdir / "screen.html", sanitize_html(snap["html"]).encode("utf-8"))
            old = ""
            if log_path.is_symlink():
                raise Refused("unwritable", "the feedback log is a symlink", 500)
            if log_path.exists():
                if log_path.stat().st_size > MAX_LOG_BYTES:
                    raise Refused("log_full", "the feedback log is full", 507)
                old = log_path.read_text(encoding="utf-8", errors="replace")
            n = _count_entries(old) + 1
            header = "" if old else (f"# {surface_label}: Andrew's screen feedback log\n\nEvery build round on this surface reads this file first. "
                                     "Newest at the bottom. Status: open / in round <card> / fixed (proof).\n")
            entry = _entry_text(n, title, rec, cdir, when, has_pic, stored)
            lfd = os.open(str(log_path), os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW, 0o644)
            try:
                os.write(lfd, (header + entry).encode("utf-8"))
                os.fsync(lfd)
            finally:
                os.close(lfd)
            line = {"id": stamp, "ts": when.isoformat(timespec="seconds"), "kind": kind, "surface_id": sid, "surface": surface_label, "title": title,
                    "item_no": n, "log": str(log_path), "capture": str(cdir), "words": (rec["words"] or "; ".join(rec["chips"]))[:400]}
            ofd = os.open(str(feedback_root() / OUTBOX), os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW, 0o600)
            try:
                os.write(ofd, (json.dumps(line, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8"))
                os.fsync(ofd)
            finally:
                os.close(ofd)
        finally:
            os.close(fd)
    return {"ok": True, "id": stamp, "item": n, "surface": surface_label, "log": str(log_path), "capture": str(cdir),
            "picture": "screen.png" if has_pic else None, "_state": rec["state"], "_snapshot": snap}


# ------------------------------------------------------------------ the picture
_STRIP_BLOCK = re.compile(r"<\s*(script|noscript|iframe|frame|frameset|object|embed|applet|base)\b[^>]*>.*?<\s*/\s*\1\s*>", re.I | re.S)
_STRIP_OPEN = re.compile(r"<\s*/?\s*(script|noscript|iframe|frame|frameset|object|embed|applet|base)\b[^>]*>", re.I)
_ON_ATTR = re.compile(r"""\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)""", re.I)
_JS_URL = re.compile(r"""(\s(?:href|src|action|formaction|xlink:href)\s*=\s*["']?)\s*javascript:""", re.I)
_META_REFRESH = re.compile(r"<meta\b[^>]*http-equiv\s*=\s*[\"']?refresh[^>]*>", re.I)


def sanitize_html(html: str) -> str:
    """Belt and braces: the page's bridge already strips these, and the picture is drawn with scripts off (CSP script-src 'none')."""
    out = _STRIP_BLOCK.sub("", html)
    out = _STRIP_OPEN.sub("", out)
    out = _META_REFRESH.sub("", out)
    for _ in range(3):           # an attribute inside an attribute value would survive one pass
        new = _ON_ATTR.sub("", out)
        if new == out:
            break
        out = new
    return _JS_URL.sub(r"\1blocked:", out)


def default_renderer(doc: bytes, size: tuple[int, int], dark: bool, scroll: tuple[int, int]) -> bytes:
    from . import export
    return export.render_snapshot_png(doc, size, dark, scroll, SNAP_CSP)


def render_picture(cdir: str | Path, snap: dict, state: dict, renderer=None, item_src: tuple | None = None) -> str | None:
    """Draw ``screen.html`` into ``screen.png`` next to it. Never raises; a failure leaves ``screen.picture-error.txt``. Returns the png path or None."""
    cdir = Path(cdir)
    try:
        html = (cdir / "screen.html").read_text(encoding="utf-8")
        w = snap.get("vw") or (state.get("frame") or {}).get("w") or (state.get("viewport") or {}).get("w") or 390
        h = snap.get("vh") or (state.get("frame") or {}).get("h") or (state.get("viewport") or {}).get("h") or 760
        size = (max(200, min(int(w), 2400)), max(200, min(int(h), 3000)))
        dark = bool(snap.get("dark")) or state.get("theme") == "dark"
        doc = html.encode("utf-8")
        if item_src is not None:                # a hub page: inline its relative assets the way the hub's own thumbnail does
            from . import render
            doc, _ = render.compose(doc, "", item_src[0], capture=True)
        png = (renderer or default_renderer)(doc, size, dark, (snap.get("sx") or 0, snap.get("sy") or 0))
        if not png:
            raise RuntimeError("empty picture")
        _write_private(cdir / "screen.png", png)
        return str(cdir / "screen.png")
    except Exception as exc:  # noqa: BLE001
        try:
            _write_private(cdir / "screen.picture-error.txt", f"{exc.__class__.__name__}: {exc}\n"[:600].encode("utf-8", "replace"))
        except OSError:
            pass
        return None


def render_in_background(result: dict, renderer=None, item_src=None) -> threading.Thread | None:
    snap = result.get("_snapshot")
    if not (snap and snap.get("html")):
        return None
    t = threading.Thread(target=render_picture, args=(result["capture"], snap, result["_state"], renderer, item_src), daemon=True, name="screen-feedback-picture")
    _THREADS[:] = [x for x in _THREADS if x.is_alive()]   # a long-lived server must not keep every finished thread
    _THREADS.append(t)
    t.start()
    return t


def public(result: dict) -> dict:
    return {k: v for k, v in result.items() if not k.startswith("_")}
