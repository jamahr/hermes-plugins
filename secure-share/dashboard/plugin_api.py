"""Secure Share API, mounted by the Hermes dashboard at ``/api/plugins/secure-share/``.

Authentication comes from the dashboard's cookie session (401 when signed out); every route also needs the
per-link id + token, so a signed-in session alone reveals nothing. All routes are POST with a JSON body.
No response, error or log line ever contains a secret value, except ``/reveal``'s one-time success body.
"""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

from fastapi import APIRouter, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse

router = APIRouter()

_CORE_PATH = Path(__file__).resolve().parent.parent / "secure_share_core.py"
_core = None

HEADERS = {"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer"}
MAX_BODY = 200 * 1024  # a 64 KB value plus JSON escaping and the other fields
STATUS = {"invalid": 404, "bad_input": 400, "too_large": 413, "not_pending": 409, "already_revealed": 409,
          "store_failed": 500, "unavailable": 410, "busy": 503, "store_corrupt": 503, "state_unsafe": 500,
          "key_unusable": 500}


def core():
    global _core
    if _core is None:
        name = "secure_share_core_api"
        spec = importlib.util.spec_from_file_location(name, _CORE_PATH)
        mod = importlib.util.module_from_spec(spec)
        sys.modules[name] = mod
        spec.loader.exec_module(mod)
        _core = mod
    return _core


def _reply(payload: dict, status: int = 200) -> JSONResponse:
    return JSONResponse(payload, status_code=status, headers=HEADERS)


async def _read_body(request: Request):
    """The JSON body as bytes, refusing early: wrong content type (415) or more than MAX_BODY (413). The size is
    checked against Content-Length first and again while streaming, so a big body is never buffered whole."""
    media = request.headers.get("content-type", "").split(";")[0].strip().lower()
    if media != "application/json":
        return None, _reply({"ok": False, "code": "bad_content_type", "message": "Send JSON."}, 415)
    too_big = _reply({"ok": False, "code": "too_large", "message": "That's larger than 64 KB."}, 413)
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > MAX_BODY:
        return None, too_big
    raw = bytearray()
    async for chunk in request.stream():
        raw += chunk
        if len(raw) > MAX_BODY:
            return None, too_big
    return bytes(raw), None


async def _call(request: Request, name: str, **mapping: str):
    """Run core.<name>(**{arg: body[key]}) in a worker thread and map ShareError to a JSON error reply."""
    raw, refusal = await _read_body(request)
    if refusal is not None:
        return refusal
    try:
        data = json.loads(raw or b"{}")
    except ValueError:
        data = {}
    if not isinstance(data, dict):
        data = {}
    c = core()
    kwargs = {arg: data.get(key) for arg, key in mapping.items()}
    try:
        result = await run_in_threadpool(getattr(c, name), **kwargs)
    except c.ShareError as exc:
        return _reply({"ok": False, "code": exc.code, "message": exc.message}, STATUS.get(exc.code, 400))
    except Exception:  # deliberately no detail: it could carry a value
        return _reply({"ok": False, "code": "error", "message": "Something went wrong."}, 500)
    return _reply(result)


@router.post("/describe")
async def describe(request: Request):
    return await _call(request, "describe", item_id="id", token="token")


@router.post("/submit")
async def submit(request: Request):
    return await _call(request, "submit", item_id="id", token="token", value="value", identifier="identifier",
                       password="password", otp_secret="otp_secret")


@router.post("/decline")
async def decline(request: Request):
    return await _call(request, "decline", item_id="id", token="token")


@router.post("/reveal")
async def reveal(request: Request):
    return await _call(request, "reveal", item_id="id", token="token")
