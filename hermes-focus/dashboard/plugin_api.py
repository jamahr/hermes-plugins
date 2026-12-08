"""hermes-focus backend, mounted by the Hermes dashboard at ``/api/plugins/hermes-focus/``.

The dashboard authenticates every request (this module adds no auth of its own). All logic lives in
``../focus_core.py``; this file is routing and HTTP shaping. The dashboard imports it by path with no parent
package, so the core is loaded by file path, the same way artifact-hub does.
"""

from __future__ import annotations

import importlib.util
import logging
import sys
from pathlib import Path

from fastapi import APIRouter, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse


def _load_core():
    name = "hermes_focus_core"
    mod = sys.modules.get(name)
    if mod is not None:
        return mod
    spec = importlib.util.spec_from_file_location(name, Path(__file__).resolve().parent.parent / "focus_core.py")
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


core = _load_core()
Refused = core.Refused
router = APIRouter()
log = logging.getLogger("hermes_focus")


class Req:
    def __init__(self, params, query, body):
        self.p, self.q, self.body = params, query, body


async def _read_body(request: Request) -> bytes:
    """The request body, never holding more than the cap: refuses on the declared length and again while reading."""
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > core.MAX_BODY:
        raise Refused("too_large", "request body is too large", 413)
    chunks, size = [], 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > core.MAX_BODY:
            raise Refused("too_large", "request body is too large", 413)
        chunks.append(chunk)
    return b"".join(chunks)


def route(method: str, path: str):
    """Register a sync handler ``fn(req) -> dict | (status, dict)``; Refused becomes ``{error, detail, ...}``."""
    def deco(fn):
        @router.api_route(path, methods=[method])
        async def endpoint(request: Request):
            try:
                body = {}
                if method in ("POST", "PUT", "PATCH", "DELETE"):
                    # A JSON content type cannot be sent cross-site without a CORS preflight this app never answers.
                    ctype = (request.headers.get("content-type") or "").split(";", 1)[0].strip().lower()
                    if ctype != "application/json":
                        raise Refused("unsupported_media_type", "send Content-Type: application/json", 415)
                    raw = await _read_body(request)
                    try:
                        body = core.parse_json(raw) if raw.strip() else {}
                    except ValueError:
                        raise Refused("bad_json", "request body is not valid JSON") from None
                    if not isinstance(body, dict):
                        raise Refused("bad_json", "request body must be a JSON object")
                res = await run_in_threadpool(fn, Req(request.path_params, dict(request.query_params), body))
            except Refused as exc:
                return JSONResponse(exc.body(), status_code=exc.status)
            except core.DbUnavailable:
                return JSONResponse({"error": "sessions_unavailable", "detail": "Chat history is unavailable right now."}, status_code=503)
            except Exception as exc:  # noqa: BLE001
                log.error("unhandled %s in %s %s: %s", exc.__class__.__name__, method, path, core.redact(exc))
                return JSONResponse({"error": "internal", "detail": "Something went wrong on the server. See the server log."}, status_code=500)
            if isinstance(res, tuple):
                return JSONResponse(res[1], status_code=res[0])
            return JSONResponse(res)
        endpoint.__name__ = fn.__name__
        return fn
    return deco


@route("GET", "/health")
def health(r):
    p = core.state_path()
    # the same verification dispatch runs before every send, never the cached copy
    return {"ok": True, "version": core.VERSION, "state": "present" if p.is_file() else "new", "summarizer": core.summary_status(use_cache=False)}


@route("GET", "/desktop/state")
def get_state(r):
    return core.read_state()


@route("GET", "/desktop/sessions")
def get_sessions(r):
    in_focus = {k: v.get("status") for k, v in core.read_peek()["items"].items()}
    try:
        limit = int(r.q.get("limit", 40))
    except ValueError:
        limit = 40
    return core.list_sessions(r.q.get("q", ""), limit, in_focus)


@route("POST", "/desktop/items")
def add_item(r):
    return 201, core.add_item(r.body)


@route("PATCH", "/desktop/items/{item_id}")
def patch_item(r):
    return core.patch_item(r.p["item_id"], r.body)


@route("DELETE", "/desktop/items/{item_id}")
def delete_item(r):
    rev = r.body.get("rev")
    if rev is None and "rev" in r.q:  # query strings are text: a whole number is fine, anything else is refused by check_rev
        rev = int(r.q["rev"]) if r.q["rev"].isdigit() else r.q["rev"]
    return core.delete_item(r.p["item_id"], rev, r.body.get("op", r.q.get("op")))


@route("POST", "/desktop/items/{item_id}/restore")
def restore_item(r):
    return core.restore_item(r.p["item_id"], r.body)


@route("POST", "/desktop/items/{item_id}/undo")
def undo_item(r):
    return core.undo_item(r.p["item_id"], r.body)


@route("POST", "/desktop/items/{item_id}/dismiss-return")
def dismiss_return(r):
    return core.dismiss_return(r.p["item_id"], r.body)


@route("POST", "/desktop/items/{item_id}/summarize")
def summarize(r):
    out = core.summarize(r.p["item_id"], r.body)
    return (202, out) if out.get("status") in ("pending", "cooldown", "superseded") else out
