"""Space feedback: a page in a Space asks to dismiss an item, restore it, or add / remove a standing rule.

The page (an opaque-origin frame) can only ask the viewer through ``window.space.feedback(...)``; the viewer cleans and caps the
request and POSTs it to ``/spaces/<id>/feedback``; this module validates it AGAIN and appends one JSON line per event to
``<space>/feedback.jsonl`` (mode 600, append-only) under a lock. Nothing else is ever written: a refused request writes nothing.

Only a Space that opts in (``"feedback": true`` in its space.json) has the route. The same rules (event names, scope forms, caps)
are written in the Space's own reader, school-monitor ``feedback.py``; ``tests/test_space_feedback.py`` pins them from this side.
Notes are free text that Andrew types about his family: stored as plain text, never put into a prompt by this module.
"""
from __future__ import annotations

import fcntl
import json
import os
import re
import stat
from datetime import datetime, timezone
from pathlib import Path

from . import store as storemod
from .paths import Refused

ID_RX = re.compile(r"^[a-z0-9][a-z0-9-]{0,47}$")
ITEM_ID_RX = re.compile(r"^[a-z]{2,3}-[a-z_]{1,24}-[0-9a-f]{10}$")
SIG_RX = re.compile(r"^[A-Za-z0-9:._|+-]{0,40}$")
SCOPE_RX = re.compile(r"^(item|app:[a-z0-9._+-]{1,60}|new_app:[a-z0-9._+-]{1,60}|notice:[a-z0-9._+-]{1,80})$")
ACTIONS = ("dismiss", "restore", "rule_add", "rule_remove")
SOURCES = ("phone", "desktop")
FIELDS = {"kid", "action", "item_id", "sig", "scope", "note", "label", "source"}
MAX_NOTE = 500
MAX_LABEL = 140
MAX_KID = 40
MAX_LOG_BYTES = 4 * 1024 * 1024
MAX_LATEST = 2 * 1024 * 1024
FILE_NAME = "feedback.jsonl"
_CTL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u2028\u2029]")


def root() -> Path:
    from hermes_constants import get_hermes_home
    return Path(os.environ.get("HERMES_SPACES_ROOT") or get_hermes_home() / "spaces").expanduser().resolve()


def space_dir(space_id) -> Path:
    if not isinstance(space_id, str) or not ID_RX.fullmatch(space_id):
        raise Refused("bad_space", "invalid space id", 400)
    base = root()
    path = base / space_id
    if path.is_symlink() or not path.is_dir() or path.resolve().parent != base:
        raise Refused("not_found", "space not found", 404)
    return path.resolve()


def _read_json(path: Path, limit: int) -> dict:
    try:
        if path.is_symlink() or not path.is_file():
            return {}
        with path.open("rb") as f:
            raw = f.read(limit + 1)
        if len(raw) > limit:
            return {}
        obj = json.loads(raw)
        return obj if isinstance(obj, dict) else {}
    except (OSError, ValueError):
        return {}


def enabled(base: Path) -> bool:
    return _read_json(base / "space.json", 256 * 1024).get("feedback") is True


def kids_of(base: Path) -> list[str]:
    latest = _read_json(base / "data" / "latest.json", MAX_LATEST)
    order = latest.get("kids_order")
    if not isinstance(order, list):
        order = list(((latest.get("awareness") or {}).get("kids") or {}))
    return [k for k in order if isinstance(k, str) and 0 < len(k) <= MAX_KID]


def _text(v, field: str, limit: int, multiline: bool = False) -> str:
    if v is None:
        return ""
    if not isinstance(v, str):
        raise Refused("bad_request", f"{field} must be text")
    if len(v) > limit * 4:
        raise Refused("too_large", f"{field} is too long (at most {limit} characters)", 413)
    out = _CTL.sub("", v).replace("\r\n", "\n").replace("\r", "\n")
    out = out.strip() if multiline else re.sub(r"\s+", " ", out).strip()
    if len(out) > limit:
        raise Refused("too_large", f"{field} is too long (at most {limit} characters)", 413)
    return out


def clean(body, kids: list[str]) -> list[dict]:
    """Validate one request -> the events to append (1 or 2). Raises Refused; nothing is changed by a refused request."""
    if not isinstance(body, dict):
        raise Refused("bad_request", "send an object {kid, action, ...}")
    unknown = sorted(set(body) - FIELDS)
    if unknown:
        raise Refused("bad_request", "unknown field: " + ", ".join(str(u)[:30] for u in unknown[:3]))
    action = body.get("action")
    if action not in ACTIONS:
        raise Refused("bad_action", "action must be one of " + ", ".join(ACTIONS))
    kid = body.get("kid")
    if not isinstance(kid, str) or not kid:
        raise Refused("bad_kid", "kid is required")
    scope = body.get("scope")
    if scope is not None and (not isinstance(scope, str) or not SCOPE_RX.fullmatch(scope)):
        raise Refused("bad_scope", "scope is not one of item, app:<name>, new_app:<name>, notice:<id>")
    source = body.get("source", "phone")
    if source not in SOURCES:
        raise Refused("bad_source", "source must be phone or desktop")
    note = _text(body.get("note"), "note", MAX_NOTE, multiline=True)
    label = _text(body.get("label"), "label", MAX_LABEL)
    ts = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    base_ev = {"ts": ts, "kid": kid, "source": source}

    def rule_kid() -> str:
        # a notice rule covers every kid; everything else is for the one kid
        return "*" if scope.startswith("notice:") else kid

    if action in ("dismiss", "restore"):
        if kid not in kids:
            raise Refused("bad_kid", "kid is not one of this Space's kids")
        item_id = body.get("item_id")
        if not isinstance(item_id, str) or not ITEM_ID_RX.fullmatch(item_id):
            raise Refused("bad_item", "item_id is not an item id")
        if action == "restore":
            if scope not in (None, "item") or body.get("sig") or note or label:
                raise Refused("bad_request", "restore takes only kid and item_id")
            return [dict(base_ev, event="restore", item_id=item_id)]
        sig = body.get("sig", "")
        if not isinstance(sig, str) or not SIG_RX.fullmatch(sig):
            raise Refused("bad_sig", "sig is not a signature")
        out = [dict(base_ev, event="dismiss", item_id=item_id, sig=sig, **({"note": note} if note else {}))]
        if scope not in (None, "item"):
            out.append(dict(base_ev, kid=rule_kid(), event="rule_add", scope=scope, **({"note": note} if note else {}), **({"label": label} if label else {})))
        return out
    if scope in (None, "item"):
        raise Refused("bad_scope", f"{action} needs a scope (app:<name>, new_app:<name> or notice:<id>)")
    if kid != "*" and kid not in kids:
        raise Refused("bad_kid", "kid is not one of this Space's kids")
    if kid == "*" and not scope.startswith("notice:"):
        raise Refused("bad_kid", "only a notice rule can cover every kid")
    kk = rule_kid()
    if body.get("item_id") or body.get("sig"):
        raise Refused("bad_request", f"{action} takes kid and scope only")
    if action == "rule_remove":
        return [dict(base_ev, kid=kk, event="rule_remove", scope=scope)]
    return [dict(base_ev, kid=kk, event="rule_add", scope=scope, **({"note": note} if note else {}), **({"label": label} if label else {}))]


def append(s, base: Path, events: list[dict]) -> None:
    """Append the events as one write under the store lock plus a file lock (the dashboard and the collector's own reader never
    block each other: the reader only reads). Mode 600; refuses a log that is already at its cap or not a regular file."""
    lines = "".join(json.dumps(e, ensure_ascii=False, separators=(",", ":")) + "\n" for e in events).encode("utf-8")
    path = base / FILE_NAME
    lock_path = Path(s.root) / f".space-feedback-{base.name}.lock"
    with storemod._LOCK:
        lfd = os.open(str(lock_path), os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        try:
            fcntl.flock(lfd, fcntl.LOCK_EX)
            try:
                fd = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW, 0o600)
            except OSError as exc:
                raise Refused("unwritable", f"cannot write the feedback log ({exc.strerror})", 500)
            try:
                st = os.fstat(fd)
                if not stat.S_ISREG(st.st_mode):
                    raise Refused("unwritable", "the feedback log is not a regular file", 500)
                if st.st_size + len(lines) > MAX_LOG_BYTES:
                    raise Refused("log_full", "the feedback log is full", 507)
                os.fchmod(fd, 0o600)
                os.write(fd, lines)
                os.fsync(fd)
            finally:
                os.close(fd)
        finally:
            os.close(lfd)


def post(s, space_id: str, body) -> dict:
    base = space_dir(space_id)
    if not enabled(base):
        raise Refused("not_enabled", "this Space does not take feedback", 403)
    events = clean(body, kids_of(base))
    append(s, base, events)
    return {"ok": True, "events": events}
