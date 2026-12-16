"""artifact-hub backend, mounted by the Hermes dashboard at ``/api/plugins/artifact-hub/``.

The dashboard authenticates every request here (cookie, 401 JSON when signed out); this module adds no auth.
Agent-authored HTML is only ever returned by the render and asset routes, always with a CSP ``sandbox`` header that
lacks ``allow-same-origin``. All logic lives in ``../artifact_hub_core``; this file is routing and HTTP shaping.
"""

from __future__ import annotations

import importlib.util
import json
import os
import re
import sys
from pathlib import Path
from urllib.parse import quote

from fastapi import APIRouter, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, JSONResponse, Response


def _load_core():
    name = "artifact_hub_core"
    mod = sys.modules.get(name)
    if mod is not None:
        return mod
    d = Path(__file__).resolve().parent.parent / "artifact_hub_core"
    spec = importlib.util.spec_from_file_location(name, d / "__init__.py", submodule_search_locations=[str(d)])
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


_load_core()
from artifact_hub_core import decisions, export, jobs, paths, render, screen_feedback, shares, space_feedback, store as storemod  # noqa: E402
from artifact_hub_core.paths import Refused  # noqa: E402

router = APIRouter()
storemod.AFTER_VERSION = lambda s, item_id: export.schedule_thumb(s, item_id)

PLUGIN = paths.PLUGIN_ID
API = f"/api/plugins/{PLUGIN}"
SPACES_RENDER_DIR: Path | None = None  # tests point this at a temp dir holding a stub spaces_render.py
_SPACE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
_spaces_mod: tuple[float, object] | None = None


def S() -> "storemod.Store":
    return storemod.get_store()


class Req:
    def __init__(self, params, query, body):
        self.p, self.q, self.body = params, query, body


def route(method: str, path: str):
    """Register a sync handler ``fn(req) -> dict | (status, dict) | Response``; errors become ``{error, detail}``."""
    def deco(fn):
        @router.api_route(path, methods=[method])
        async def endpoint(request: Request):
            try:
                body = None
                if method in ("POST", "PUT", "PATCH", "DELETE"):
                    # Defence in depth on top of the dashboard's SameSite cookie + Sec-Fetch-Site gate: a JSON content
                    # type cannot be sent cross-site without a CORS preflight, which this app never answers.
                    ctype = (request.headers.get("content-type") or "").split(";", 1)[0].strip().lower()
                    if ctype != "application/json":
                        raise Refused("unsupported_media_type", "send Content-Type: application/json", 415)
                if method in ("POST", "PUT", "PATCH"):
                    raw = await request.body()
                    if len(raw) > 4 * 1024 * 1024:
                        raise Refused("too_large", "request body is too large", 413)
                    try:
                        body = json.loads(raw) if raw.strip() else {}
                    except ValueError:
                        raise Refused("bad_json", "request body is not valid JSON")
                    if not isinstance(body, dict):
                        raise Refused("bad_json", "request body must be a JSON object")
                res = await run_in_threadpool(fn, Req(request.path_params, dict(request.query_params), body))
            except Refused as exc:
                return JSONResponse({"error": exc.code, "detail": exc.detail}, status_code=exc.status)
            except Exception as exc:  # noqa: BLE001
                return JSONResponse({"error": "internal", "detail": f"{exc.__class__.__name__}: {exc}"[:300]}, status_code=500)
            if isinstance(res, Response):
                return res
            if isinstance(res, tuple):
                return JSONResponse(res[1], status_code=res[0])
            return JSONResponse(res)
        endpoint.__name__ = fn.__name__
        return fn
    return deco


def _bool(v) -> bool:
    return v in (True, 1, "1", "true", "True")


def _src_dir(meta: dict) -> Path | None:
    """The folder relative assets live in, re-checked against the allowed roots on every use (a parent swapped for a
    symlink after publish must not widen what the artifact can read). None when the check fails."""
    try:
        return S().verified_source(meta).parent
    except Refused:
        return None


_CTL = re.compile(r"[\x00-\x1f\x7f-\x9f\u2028\u2029]")


def _hdr(v: str) -> str:
    """A value that is safe in any response header: no CR/LF or other control characters, ASCII only."""
    return _CTL.sub("", str(v)).encode("ascii", "replace").decode("ascii")


def _disposition(name: str) -> str:
    """RFC 6266: an ASCII ``filename`` fallback plus a percent-encoded ``filename*``."""
    name = _CTL.sub("", str(name)).replace("/", "_").replace("\\", "_")
    ascii_name = re.sub(r'[^A-Za-z0-9._-]+', "_", name) or "artifact"
    return f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(name, safe='')}"


# ------------------------------------------------------------------ basics
@route("GET", "/health")
def health(r):
    return {"ok": True, "version": paths.VERSION, "root": str(S().root), "features": ["screen-feedback"]}


@route("GET", "/items")
def list_items(r):
    return {"items": S().list_items(r.q.get("q", ""), _bool(r.q.get("archived")), r.q.get("project") or None)}


@route("POST", "/publish")
def publish(r):
    b = r.body
    origin = b.get("origin") if isinstance(b.get("origin"), dict) else None
    if origin:
        origin = {k: (str(origin.get(k))[:200] if origin.get(k) is not None else None) for k in ("session_id", "platform", "tool")}
    meta, created = S().publish(b.get("path"), b.get("title"), b.get("project"), origin, b.get("deliverable") or None, b.get("cover") is True)
    return (201 if created else 200), S().item(meta)


# ------------------------------------------------------------------ deliverables (the Artifacts page lists these)
@route("GET", "/deliverables")
def list_deliverables(r):
    return {"deliverables": S().list_deliverables(r.q.get("q", ""), _bool(r.q.get("archived")), r.q.get("project") or None)}


@route("GET", "/deliverables/{did}")
def get_deliverable(r):
    return S().get_deliverable(r.p["did"])


@route("PATCH", "/deliverables/{did}")
def patch_deliverable(r):
    return S().patch_deliverable(r.p["did"], r.body)


@route("POST", "/deliverables/{did}/merge")
def merge_deliverable(r):
    into = r.body.get("into")
    if not isinstance(into, str):
        raise Refused("bad_request", "send {into: <deliverable id>}")
    return S().merge_deliverables(r.p["did"], into)


@route("POST", "/items/{item_id}/move")
def move_item(r):
    """Move a page into another deliverable ({deliverable: id}) or split it into a deliverable of its own ({split: true})."""
    if _bool(r.body.get("split")):
        return S().move_page(r.p["item_id"], None)
    to = r.body.get("deliverable")
    if not isinstance(to, str):
        raise Refused("bad_request", "send {deliverable: <id>} or {split: true}")
    return S().move_page(r.p["item_id"], to)


@route("GET", "/items/{item_id}")
def get_item(r):
    return S().item(S().refresh(r.p["item_id"]))


@route("GET", "/items/{item_id}/poll")
def poll(r):
    s = S()
    meta = s.refresh(r.p["item_id"])
    jobs_ = s.list_jobs(meta["id"])
    shown = [j for j in jobs_ if j["status"] in ("queued", "running")] + [j for j in jobs_[-5:] if j["status"] not in ("queued", "running")]
    out, ahead = [], 0
    for j in shown:  # list_jobs is oldest first, so "ahead" = active jobs created before this one
        active = j["status"] in ("queued", "running")
        out.append({"id": j["id"], "thread_id": j["thread_id"], "status": j["status"], "ahead": ahead if active else 0})
        ahead += 1 if active else 0
    return {"current_version": meta["current_version"], "updated_at": meta["updated_at"], "open_comments": s._open_count(meta["id"]),
            "source_status": meta.get("source_status", "ok"), "jobs": out}


@route("PATCH", "/items/{item_id}")
def patch_item(r):
    s = S()
    return s.item(s.patch(r.p["item_id"], r.body))


@route("POST", "/items/{item_id}/duplicate")
def duplicate(r):
    s = S()
    return 201, s.item(s.duplicate(r.p["item_id"], r.body.get("title")))


@route("POST", "/items/{item_id}/restore")
def restore(r):
    s = S()
    return s.item(s.restore(r.p["item_id"], r.body.get("version")))


@route("GET", "/items/{item_id}/share")
def get_share(r):
    return {"share": shares.current(S(), r.p["item_id"])}


@route("POST", "/items/{item_id}/share")
def create_share(r):
    if r.body.get('change_expiry') is True:
        return {"share": shares.set_expiry(S(), r.p["item_id"], r.body.get("expires_in_days"))}
    return {"share": shares.create(S(), r.p["item_id"], r.body.get("expires_in_days"))}


@route("POST", "/items/{item_id}/share/update")
def update_share(r):
    return {"share": shares.update(S(), r.p["item_id"])}


@route("DELETE", "/items/{item_id}/share")
def delete_share(r):
    shares.revoke(S(), r.p["item_id"])
    return {"share": None}


@route("GET", "/items/{item_id}/activity")
def activity(r):
    try:
        limit = int(r.q.get("limit", 100))
    except ValueError:
        limit = 100
    return {"events": S().activity(r.p["item_id"], limit)}


# ------------------------------------------------------------------ rendering
def _version_arg(s, meta: dict, r) -> int:
    v = r.q.get("v")
    if v in (None, ""):
        return meta["current_version"]
    try:
        n = int(v)
    except ValueError:
        raise Refused("bad_version", "v must be a number")
    return n


@route("GET", "/items/{item_id}/render")
def render_item(r):
    s = S()
    meta = s.refresh(r.p["item_id"])
    n = _version_arg(s, meta, r)
    snap = s.read_snapshot(meta["id"], n)
    base = f"{API}/items/{meta['id']}/asset/"
    doc, skipped = render.compose(snap, meta["id"], _src_dir(meta), base_href=base,
                                  quick_reply=jobs.quick_reply_ready(meta["id"], meta))
    headers = render.render_headers()
    if skipped:  # attacker-controlled URLs: percent-encode each so no CR/LF or non-ASCII ever reaches a header
        headers["X-Artifact-Hub-Uninlined"] = _hdr(",".join(quote(u, safe="/:._-") for u in skipped))[:900]
    headers["X-Artifact-Hub-Version"] = str(n)
    return Response(doc, media_type="text/html; charset=utf-8", headers=headers)


@route("GET", "/items/{item_id}/asset/{path:path}")
def asset(r):
    s = S()
    meta = s.meta(r.p["item_id"])
    src_dir = _src_dir(meta)
    if src_dir is None:
        raise Refused("source_moved", "the source folder is not where it was published", 403)
    real = render.asset_file(src_dir, r.p["path"])
    try:
        os.close(paths.open_regular(real, render.ASSET_MAX)[0])
    except FileNotFoundError:
        raise Refused("not_found", "no such asset", 404)
    headers = render.render_headers()
    headers["Cross-Origin-Resource-Policy"] = "cross-origin"
    return FileResponse(str(real), media_type=render.asset_type(real), headers=headers)


@route("GET", "/items/{item_id}/export")
def export_item(r):
    s = S()
    meta = s.refresh(r.p["item_id"])
    fmt = r.q.get("fmt", "html")
    if fmt not in ("html", "pdf", "png"):
        raise Refused("bad_format", "fmt must be html, pdf or png")
    n = _version_arg(s, meta, r)
    snap = s.read_snapshot(meta["id"], n)
    name = f"{storemod.slugify(meta['title'])}.{fmt}"
    # Always a download, never a document: attachment + the frame's sandbox CSP + nosniff, on every format.
    headers = {"Content-Disposition": _disposition(name), "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store",
              "Content-Security-Policy": render.frame_csp(), "Referrer-Policy": "no-referrer"}
    if fmt == "html":
        return Response(snap, media_type="text/html; charset=utf-8", headers=headers)
    body = export.render_file(snap, _src_dir(meta), fmt)
    return Response(body, media_type="application/pdf" if fmt == "pdf" else "image/png", headers=headers)


# ------------------------------------------------------------------ thumbnails, manifest, icons
@route("GET", "/items/{item_id}/thumb.png")
def thumb(r):
    s = S()
    s.idir(r.p["item_id"])
    p = s.thumb_path(r.p["item_id"])
    if not p.is_file():
        raise Refused("not_found", "no thumbnail yet", 404)
    return Response(p.read_bytes(), media_type="image/png",
                    headers={"Cache-Control": "private, max-age=60", "X-Content-Type-Options": "nosniff"})


@route("POST", "/items/{item_id}/thumbnail")
def set_thumbnail(r):
    s = S()
    meta = s.refresh(r.p["item_id"])
    b = r.body
    if b.get("data_url"):
        png = export.normalise_upload(storemod.parse_data_url(b["data_url"]))
        custom = True
    elif b.get("mode") in ("capture", "auto"):
        snap = s.read_snapshot(meta["id"], meta["current_version"])
        png = export.capture_thumb(snap, _src_dir(meta))
        custom = b["mode"] == "capture"
    else:
        raise Refused("bad_request", "send {mode:'capture'} or {data_url}")
    s.set_thumb(meta["id"], png, custom)
    return {"thumb_url": s._thumb_url(s.meta(meta["id"]))}


@route("GET", "/items/{item_id}/manifest.json")
def manifest(r):
    s = S()
    meta = s.meta(r.p["item_id"])
    icons = [{"src": f"{API}/items/{meta['id']}/icon-{n}.png", "sizes": f"{n}x{n}", "type": "image/png"} for n in (192, 512)]
    body = {"name": meta["title"], "short_name": meta["title"][:12], "start_url": paths.viewer_url(meta["id"]),
            "display": "standalone", "background_color": "#ffffff", "theme_color": "#ffffff", "icons": icons}
    return Response(json.dumps(body), media_type="application/manifest+json", headers={"Cache-Control": "no-store"})


@route("GET", "/items/{item_id}/icon-{size}.png")
def icon(r):
    s = S()
    meta = s.meta(r.p["item_id"])
    if r.p["size"] not in ("192", "512"):
        raise Refused("not_found", "no such icon", 404)
    p = s.thumb_path(meta["id"])
    png = export.square_icon(p.read_bytes() if p.is_file() else None, int(r.p["size"]), meta["title"])
    return Response(png, media_type="image/png", headers={"Cache-Control": "private, max-age=60"})


# ------------------------------------------------------------------ comments and jobs
@route("GET", "/items/{item_id}/comments")
def get_comments(r):
    return {"threads": S().comments(r.p["item_id"])["threads"]}


def _maybe_job(s, item_id: str, tid: str, send: bool):
    if send and jobs.routed_to_desk(item_id, s.meta(item_id)):
        return None  # Desk artifact: the Desk heartbeat reads the thread; no generic edit job
    return jobs.start(s, item_id, tid) if send else None


@route("POST", "/items/{item_id}/comments")
def post_comment(r):
    s = S()
    iid = r.p["item_id"]
    s.refresh(iid)
    thread = s.add_thread(iid, r.body.get("anchor"), r.body.get("body"))
    job = _maybe_job(s, iid, thread["id"], _bool(r.body.get("send_to_agent")))
    return 201, {"thread": thread, "job": job}


@route("POST", "/items/{item_id}/decisions")
def post_decisions(r):
    """A decisions form's Submit. One ``kind: decisions`` thread per page; re-submitting appends (latest wins). It is
    stored and handed over (outbox + the thread) but never starts the page-edit job."""
    s = S()
    iid = r.p["item_id"]
    data = decisions.clean(r.body)
    meta = s.refresh(iid)
    if meta.get("archived"):
        raise Refused("archived", "this page is archived", 409)
    return 201, s.add_decisions(iid, data, decisions.format_body(data))


@route("POST", "/items/{item_id}/comments/{tid}/reply")
def reply(r):
    s = S()
    iid, tid = r.p["item_id"], r.p["tid"]
    s.refresh(iid)
    s.add_message(iid, tid, r.body.get("body"), "owner")
    if s.get_thread(iid, tid)["status"] == "resolved":
        s.set_status(iid, tid, "open")
    job = _maybe_job(s, iid, tid, _bool(r.body.get("send_to_agent")))
    return 201, {"thread": s.get_thread(iid, tid), "job": job}


@route("PATCH", "/items/{item_id}/comments/{tid}")
def patch_thread(r):
    return {"thread": S().set_status(r.p["item_id"], r.p["tid"], r.body.get("status"))}


@route("DELETE", "/items/{item_id}/comments/{tid}")
def delete_thread(r):
    """Undo of a Desk quick reply. Desk items only; only while the thread is one unanswered owner message."""
    iid = r.p["item_id"]
    if not jobs.routed_to_desk(iid, S().meta(iid)):
        raise Refused("not_allowed", "only Desk quick replies can be undone", 403)
    S().refresh(iid)
    return {"deleted": S().delete_thread(iid, r.p["tid"])["id"]}


@route("GET", "/items/{item_id}/jobs/{job_id}")
def get_job(r):
    return S().get_job(r.p["item_id"], r.p["job_id"])


@route("DELETE", "/items/{item_id}/jobs/{job_id}")
def cancel_job(r):
    return jobs.cancel(S(), r.p["item_id"], r.p["job_id"])


# ------------------------------------------------------------------ misc
@route("GET", "/projects")
def projects(r):
    base = Path.home() / "projects"
    try:
        names = sorted(p.name for p in base.iterdir() if p.is_dir() and not p.name.startswith("."))
    except OSError:
        names = []
    return {"projects": names}


@route("GET", "/prefs")
def get_prefs(r):
    return S().prefs()


@route("PUT", "/prefs")
def put_prefs(r):
    return S().set_prefs(r.body)


@route("POST", "/feedback")
def feedback(r):
    S().feedback(r.body.get("text"), r.body.get("item_id") or None)
    return {"ok": True}


# ------------------------------------------------------------------ "This screen isn't working"
@route("GET", "/screen-feedback")
def screen_feedback_status(r):
    """The viewer asks this once to learn the route is live (an older server answers 404, so the menu item stays hidden)."""
    return {"ok": True, "chips": list(screen_feedback.CHIPS), "max_words": screen_feedback.MAX_WORDS, "max_html": screen_feedback.MAX_HTML}


@route("POST", "/screen-feedback")
def post_screen_feedback(r):
    """File Andrew's words + the exact screen state under that screen's feedback log (see artifact_hub_core/screen_feedback.py).
    Answers at once; the picture is drawn in the background. A refused request writes nothing."""
    kind, sid = screen_feedback.peek_surface(r.body)
    meta, space_title, src, stored = None, None, None, None
    if kind == "item":
        try:
            meta = S().meta(sid)
            src = _src_dir(meta)
        except Refused:
            meta = None
        if meta and not (isinstance(r.body.get("snapshot"), dict) and r.body["snapshot"].get("html")):
            try:
                stored = S().read_snapshot(meta["id"], meta["current_version"])   # the picture's fallback when the live page sent no copy
            except Refused:
                stored = None
    else:
        try:
            space_title = space_feedback._read_json(space_feedback.space_dir(sid) / "space.json", 256 * 1024).get("title")
        except Refused:
            space_title = None
    res = screen_feedback.file_report(r.body, item_meta=meta, space_title=space_title if isinstance(space_title, str) else None, fallback_html=stored)
    screen_feedback.render_in_background(res, item_src=(src,) if src is not None else None)
    out = screen_feedback.public(res)
    out["message"] = f"Filed to {res['surface']} feedback (item {res['item']}). Hermes will pick it up."
    return 201, out


# ------------------------------------------------------------------ Spaces: same-origin sandboxed render
def _spaces_module():
    """Import ``spaces_render.py`` (written on another branch) from this file's directory, by path."""
    global _spaces_mod
    d = SPACES_RENDER_DIR or Path(__file__).resolve().parent
    f = d / "spaces_render.py"
    if not f.is_file():
        return None
    mtime = f.stat().st_mtime
    if _spaces_mod and _spaces_mod[0] == mtime and getattr(_spaces_mod[1], "__file__", None) == str(f):
        return _spaces_mod[1]
    name = "artifact_hub_spaces_render"
    spec = importlib.util.spec_from_file_location(name, f)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    _spaces_mod = (mtime, mod)
    return mod


@route("GET", "/spaces/{space_id}/render")
def render_space(r):
    sid = r.p["space_id"]
    if not _SPACE_ID.match(sid):
        raise Refused("bad_space", "bad space id")
    theme = r.q.get("theme", "light")
    if theme not in ("light", "dark"):
        raise Refused("bad_theme", "theme must be light or dark")
    seen = r.q.get("seen") or None
    if seen is not None and (len(seen) > 40 or not re.match(r"^[0-9A-Za-z:.+\-_ ]+$", seen)):
        raise Refused("bad_seen", "seen must be an ISO timestamp")
    mod = _spaces_module()
    if mod is None:
        return 501, {"error": "spaces_render missing", "detail": "spaces_render.py is not installed next to plugin_api.py"}
    try:
        html = mod.render_space_document(sid, theme=theme, seen=seen, feedback_route=True)   # this process has the feedback route below
    except KeyError:
        raise Refused("not_found", "no such space", 404)
    except ValueError as exc:
        raise Refused("bad_request", str(exc)[:200] or "bad request")
    return Response(html.encode("utf-8") if isinstance(html, str) else html, media_type="text/html; charset=utf-8",
                    headers=render.render_headers())


@route("POST", "/spaces/{space_id}/feedback")
def post_space_feedback(r):
    """Dismiss / restore an item or add / remove a standing rule in a Space that opted in (space.json ``feedback: true``).
    Validated again here (the viewer already did); a refused request writes nothing. One line per event goes to the Space's
    ``feedback.jsonl``."""
    sid = r.p["space_id"]
    if not _SPACE_ID.match(sid):
        raise Refused("bad_space", "bad space id")
    return 201, space_feedback.post(S(), sid, r.body)


# Desktop JSON bridge. Authentication is enforced by the dashboard plugin mount.
@route("GET", "/desktop/items")
def desktop_items(r):
    return list_items(r)


@route("GET", "/desktop/deliverables")
def desktop_deliverables(r):
    return list_deliverables(r)


@route("GET", "/desktop/deliverables/{did}")
def desktop_deliverable(r):
    return get_deliverable(r)


@route("PATCH", "/desktop/deliverables/{did}")
def desktop_patch_deliverable(r):
    return patch_deliverable(r)


@route("POST", "/desktop/deliverables/{did}/merge")
def desktop_merge_deliverable(r):
    return merge_deliverable(r)


@route("POST", "/desktop/items/{item_id}/move")
def desktop_move_item(r):
    return move_item(r)


@route("GET", "/desktop/items/{item_id}")
def desktop_item(r):
    return get_item(r)


@route("GET", "/desktop/items/{item_id}/document")
def desktop_item_document(r):
    s = S()
    meta = s.refresh(r.p["item_id"])
    n = _version_arg(s, meta, r)
    doc, _ = render.compose(s.read_snapshot(meta["id"], n), meta["id"], _src_dir(meta), capture=True)
    return {"html": doc.decode("utf-8"), "version": n, "csp": render.frame_csp()}


@route("GET", "/desktop/items/{item_id}/thumb")
def desktop_thumb(r):
    import base64
    s = S()
    s.idir(r.p["item_id"])
    p = s.thumb_path(r.p["item_id"])
    if not p.is_file():
        raise Refused("not_found", "no thumbnail yet", 404)
    return {"data_url": "data:image/png;base64," + base64.b64encode(p.read_bytes()).decode("ascii")}


@route("GET", "/desktop/spaces")
def desktop_spaces(r):
    from artifact_hub_core import desktop
    return {"spaces": desktop.spaces(), "hub_url": f"{paths.public_base()}/dashboard-plugins/{PLUGIN}/app/index.html"}


@route("GET", "/desktop/spaces/{space_id}/document")
def desktop_space_document(r):
    from artifact_hub_core import desktop
    sid = r.p["space_id"]
    desktop.space_dir(sid)
    theme = r.q.get("theme", "light")
    if theme not in ("light", "dark"):
        raise Refused("bad_theme", "theme must be light or dark")
    mod = _spaces_module()
    if mod is None:
        raise Refused("not_found", "spaces renderer unavailable", 404)
    try:
        return {"html": mod.render_space_document(sid, theme=theme, seen=None), "csp": render.frame_csp()}
    except KeyError:
        raise Refused("not_found", "space not found", 404)
    except ValueError as exc:
        raise Refused("bad_request", str(exc)[:200])
