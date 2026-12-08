"""Hermes Spaces backend, mounted by Hermes at ``/api/plugins/hermes-spaces/``.

A *space* is a folder under the spaces root (default ``~/.hermes/spaces/<id>/``):

    space.json        meta: id, title, question, bot, icon, order
    artifact.html     the current bot-authored view (one self-contained HTML document)
    versions/*.html   previous artifacts, newest name sorts last (UTC stamp)
    data/latest.json  newest snapshot written by the space's collector
    data/history.jsonl  one snapshot summary per line, oldest first
    brief.json        the bot's latest narrative: headline, status, items

The desktop half renders ``artifact.html`` in a sandboxed frame and hands it the
space data. This module handles asks, approved bot jobs, and artifact reverts;
it does not execute files from the space directly. Hermes applies authentication
before a request reaches this module.

The dashboard imports this file by path (no parent package), so everything lives
in one module.
"""

from __future__ import annotations

import fcntl
import json
import logging
import os
import re
import shutil
import sqlite3
import stat
import tempfile
import time
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

import yaml
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from pydantic import BaseModel, Field

PLUGIN_ID = "hermes-spaces"
VERSION = "0.3.2"
log = logging.getLogger(__name__)

router = APIRouter()

MAX_ARTIFACT_BYTES = 1024 * 1024
MAX_JSON_BYTES = 2 * 1024 * 1024
# A collector's snapshot can legitimately outgrow the small-file cap (a multi-child space was
# 1.96 MB and growing); data/latest.json gets headroom, every other JSON file keeps MAX_JSON_BYTES.
MAX_LATEST_BYTES = 8 * 1024 * 1024
MAX_HISTORY_LINES = 2000
DEFAULT_HISTORY = 540
_ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,47}$")
_VERSION_RE = re.compile(r"^[0-9]{8}T[0-9]{6}(?:-[0-9]{1,3})?Z?\.html$")


def spaces_root() -> Path:
    """The global spaces root. Not profile-scoped: a space is shared by its bot
    (its own profile) and every desktop that renders it."""
    raw = os.environ.get("HERMES_SPACES_ROOT")
    return Path(raw).expanduser() if raw else Path.home() / ".hermes" / "spaces"


def _space_dir(space_id: str) -> Path:
    if not _ID_RE.fullmatch(space_id or ""):
        raise HTTPException(status_code=400, detail="invalid space id")
    root = spaces_root().resolve()
    path = (root / space_id)
    if path.is_symlink() or not path.is_dir():
        raise HTTPException(status_code=404, detail="space not found")
    resolved = path.resolve()
    if resolved.parent != root:
        raise HTTPException(status_code=404, detail="space not found")
    return resolved


def _inside(base: Path, rel: str) -> Path:
    target = (base / rel)
    if target.is_symlink():
        raise HTTPException(status_code=400, detail="symlinks are not served")
    resolved = target.resolve()
    if base not in resolved.parents:
        raise HTTPException(status_code=400, detail="path escapes space")
    return resolved


def _read_text(path: Path, cap: int) -> Optional[str]:
    try:
        if not path.is_file() or path.is_symlink():
            return None
        with open(path, "rb") as fh:
            data = fh.read(cap + 1)
        if len(data) > cap:
            raise HTTPException(status_code=413, detail=f"{path.name} exceeds {cap} bytes")
        return data.decode("utf-8", errors="replace")
    except OSError:
        return None


def _json_cap(path: Path) -> int:
    return MAX_LATEST_BYTES if path.name == "latest.json" else MAX_JSON_BYTES


def _too_large(path: Path) -> Optional[str]:
    """A message the UI can show when a JSON file is over its cap, else None."""
    try:
        size = path.stat().st_size if path.is_file() and not path.is_symlink() else 0
    except OSError:
        return None
    cap = _json_cap(path)
    if size <= cap:
        return None
    return f"data too large: {size / 1048576:.1f} MB ({path.name}, limit {cap // 1048576} MB)"


def _read_json_checked(path: Path) -> tuple:
    """(value, error): an over-cap file gives (None, 'data too large: N MB ...'), so the page can
    say why instead of failing the whole request or rendering blank."""
    err = _too_large(path)
    if err:
        return None, err
    try:
        return _read_json(path), None
    except HTTPException as exc:  # grew past the cap between the stat and the read
        return None, str(exc.detail)


def _read_json(path: Path) -> Any:
    text = _read_text(path, _json_cap(path))
    if text is None:
        return None
    try:
        return json.loads(text)
    except ValueError:
        return {"_error": f"{path.name} is not valid JSON"}


def _mtime(path: Path) -> Optional[float]:
    try:
        return path.stat().st_mtime
    except OSError:
        return None


def _history(base: Path, limit: int) -> list:
    path = base / "data" / "history.jsonl"
    text = _read_text(path, MAX_JSON_BYTES * 4)
    if not text:
        return []
    rows = []
    for line in text.splitlines()[-max(1, min(limit, MAX_HISTORY_LINES)):]:
        line = line.strip()
        if not line:
            continue
        try:
            rows.append(json.loads(line))
        except ValueError:
            continue
    return rows


def _meta(base: Path) -> dict:
    meta = _read_json(base / "space.json")
    if not isinstance(meta, dict):
        meta = {}
    meta = {k: v for k, v in meta.items() if not str(k).startswith("_")}
    meta["id"] = base.name
    meta.setdefault("title", base.name.replace("-", " ").title())
    return meta


def _summary(base: Path) -> dict:
    meta = _meta(base)
    brief, brief_err = _read_json_checked(base / "brief.json")
    brief = brief if isinstance(brief, dict) else {}
    latest = base / "data" / "latest.json"
    latest_json, latest_err = _read_json_checked(latest)
    status = brief.get("status")
    if not status and isinstance(latest_json, dict):
        status = latest_json.get("status")
    return {
        **meta,
        "headline": brief.get("headline"),
        "status": status,
        "data_error": latest_err or brief_err,
        "brief_updated_at": brief.get("updated_at"),
        "data_updated_at": _mtime(latest),
        "artifact_updated_at": _mtime(base / "artifact.html"),
        "has_artifact": (base / "artifact.html").is_file(),
    }


@router.get("/health")
async def health():
    root = spaces_root()
    return {"ok": True, "plugin": PLUGIN_ID, "version": VERSION, "root_exists": root.is_dir()}


@router.get("/spaces")
async def list_spaces():
    root = spaces_root()
    out = []
    if root.is_dir():
        for child in sorted(root.iterdir()):
            if child.is_symlink() or not child.is_dir() or not _ID_RE.fullmatch(child.name):
                continue
            if not (child / "space.json").is_file():
                continue
            try:
                out.append(_summary(child.resolve()))
            except HTTPException:
                continue
    out.sort(key=lambda s: (s.get("order", 100), s.get("title", "")))
    return {"spaces": out}


@router.get("/spaces/{space_id}")
async def get_space(space_id: str, history: int = Query(DEFAULT_HISTORY, ge=0, le=MAX_HISTORY_LINES)):
    base = _space_dir(space_id)
    artifact = _read_text(base / "artifact.html", MAX_ARTIFACT_BYTES)
    latest, latest_err = _read_json_checked(base / "data" / "latest.json")
    brief, brief_err = _read_json_checked(base / "brief.json")
    return {
        "space": _summary(base),
        "artifact": artifact,
        "data": {
            "latest": latest,
            "history": _history(base, history) if history else [],
            "brief": brief,
        },
        # Shown by the desktop page above the view; an over-cap file is named here, never just null.
        "data_error": latest_err or brief_err,
    }


# ---- asking the space's bot -------------------------------------------------
#
# A question asked from a space runs as one turn on the space's bot, in a
# conversation dedicated to that space (asks/thread.json holds its session id),
# so follow-ups keep context and the bot's alert inbox stays clean. Progress is
# streamed into asks/<id>.json, which the page polls.

MAX_QUESTION = 1500
ASK_TIMEOUT_S = 300
_ASK_ID_RE = re.compile(r"^[0-9]{13}-[0-9a-f]{6}$")
_running: dict = {}


def _asks_dir(base: Path) -> Path:
    d = base / "asks"
    if d.is_symlink():
        raise HTTPException(status_code=400, detail="asks folder is a symlink")
    d.mkdir(exist_ok=True)
    return d


def _write_json(path: Path, obj: Any) -> None:
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(obj, fh)
        os.replace(tmp, path)
    finally:
        Path(tmp).unlink(missing_ok=True)


MAX_THREAD_MESSAGES = 150


def _profile_dir(bot: str) -> Path:
    # Use the same profile location as `hermes -p`, not the caller's profile.
    try:
        from hermes_cli.profiles import get_profile_dir
    except ImportError:  # standalone router/test harness without Hermes on sys.path
        root = Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes")
        return root if bot == "default" else root / "profiles" / bot
    return get_profile_dir(bot)


def _rotate_thread(path: Path) -> None:
    if path.exists() or path.is_symlink():
        # Preserve both archives if two rotations land in the same second.
        os.replace(path, path.with_name(f"thread-{time.time_ns()}.json"))


def _resume_session(thread_file: Path, bot: str) -> str | None:
    thread = _read_json(thread_file)
    if not isinstance(thread, dict) or thread.get("bot") not in (None, bot):
        _rotate_thread(thread_file)
        return None
    session = thread.get("session_id")
    if isinstance(session, str) and session:
        try:
            profile = _profile_dir(bot)
            with (profile / "config.yaml").open(encoding="utf-8") as fh:
                cfg = yaml.safe_load(fh)
            model = cfg.get("model") if isinstance(cfg, dict) else None
            default = model.get("default") if isinstance(model, dict) else model
            if isinstance(default, str) and default.strip():
                db_path = (profile / "state.db").resolve().as_uri() + "?mode=ro"
                with closing(sqlite3.connect(db_path, uri=True, timeout=1.0)) as db:
                    row = db.execute("SELECT model, message_count FROM sessions WHERE id = ?", (session,)).fetchone()
                if row and row[0] == default.strip() and isinstance(row[1], int) and 0 <= row[1] <= MAX_THREAD_MESSAGES:
                    return session
        except (OSError, sqlite3.Error, yaml.YAMLError, ValueError):
            # Can't prove it is safe to resume. Never log the config or DB contents.
            pass
    _rotate_thread(thread_file)
    return None


def _digest(base: Path) -> str:
    """Compact context so simple questions need no tool calls."""
    latest = _read_json(base / "data" / "latest.json") or {}
    brief = _read_json(base / "brief.json") or {}
    hist = _history(base, 42)
    lines = []
    ctx = latest.get("ask_context") if isinstance(latest, dict) else None
    if isinstance(ctx, list) and ctx:
        # Causes the collector computed in code from status files and logs (file paths included): cite them as they are.
        lines.append("Causes found by the collector (cite these):")
        lines += [f"- {str(c)[:900]}" for c in ctx[:8] if c]
    if isinstance(brief, dict) and brief.get("headline"):
        lines.append(f"Your last brief ({brief.get('updated_at')}): {brief.get('headline')}")
    if isinstance(latest, dict):
        lines.append(f"Snapshot {latest.get('collected_at')}, status {latest.get('status')}:")
        for c in latest.get("checks", [])[:12]:
            lines.append(f"- {c.get('label')}: {c.get('status')} | {c.get('value')} | {c.get('detail', '')}")
        ops = latest.get("ops") or {}
        if ops.get("dream"):
            d = ops["dream"]
            lines.append(f"- dream: last start {d.get('last_start')}, exit {d.get('last_exit')}, next {d.get('next_run')}")
        w = latest.get("writes") or {}
        if w:
            lines.append(f"- writes by day: {json.dumps(w.get('by_day_14d'))}; by op 7d: {json.dumps(w.get('by_operation_7d'))}")
    if isinstance(latest, dict) and latest.get("nights"):
        lines.append("Nights (date: step results; facts learned):")
        for n in latest["nights"][-8:]:
            if n.get("missing"):
                lines.append(f"- {n['date']}: no run")
                continue
            st = ", ".join(f"{k}={v}" for k, v in (n.get("steps") or {}).items() if v != "na")
            extra = f"; {n.get('facts_learned')} facts" if n.get("facts_learned") is not None else ""
            extra += f" ({n['facts_why']})" if n.get("facts_why") else ""
            extra += f"; killed: {n['killed']}" if n.get("killed") else ""
            lines.append(f"- {n['date']}: {st or 'not tracked'}{extra}")
    if isinstance(latest, dict):
        pipe = latest.get("pipeline") or {}
        ch = pipe.get("changed_since_last_run") or []
        if ch:
            lines.append("Pipeline files changed since last night's run: " + ", ".join(f"{c['label']} ({c['file']}, {c['changed']})" for c in ch))
        if pipe.get("knobs"):
            lines.append("Current limits: " + ", ".join(f"{k['label']} {k['value']:g} {k['unit']}" for k in pipe["knobs"]))
        for k in ("restore", "backlog", "headroom", "downtime"):
            if latest.get(k):
                lines.append(f"{k}: {json.dumps(latest[k])[:400]}")
        pr = latest.get("predictions") or {}
        if pr.get("resolved"):
            lines.append(f"Your prediction record: {pr['right']} of {pr['resolved']} right")
    if hist:
        keys = ("pages", "orphans", "wanted", "unattributed", "writes_24h")
        first, last = hist[0], hist[-1]
        moves = ", ".join(f"{k} {first.get(k)}→{last.get(k)}" for k in keys if first.get(k) != last.get(k))
        lines.append(f"History {first.get('t')} → {last.get('t')} ({len(hist)} snapshots): {moves or 'no change'}")
    return "\n".join(lines)


def _prompt(base: Path, meta: dict, question: str, context: str) -> str:
    return (
        f"[{meta.get('title')} space] {question}\n\n"
        f"(Asked from the space page. Your reply renders in a narrow panel beside the view. Shape: first line is "
        f"the direct answer in bold (yes/no first when the question is yes/no), then at most 3 short bullets of "
        f"evidence that don't repeat each other or the page, then a final line starting '**Done/Next:**'. Under 90 "
        f"words. Plain language, no internal jargon unless the user used it.\n"
        f"Rules. (1) For any why / cause / fix / 'what do you mean' question, state a cause only if it is in the "
        f"digest's 'Causes found by the collector' lines or in a file you read in this turn (a status file, a log). "
        f"Never name a cause, setting or fix you have not read; if you could not find it, say what you checked and "
        f"that the cause is unverified. Cite the file. (2) Be proactive: do everything your tools allow in this turn "
        f"(read the logs, check the status files) before you reply. Never answer 'ask me to check X' or 'tell me to "
        f"X' for something you can do now; do it. (3) '**Done/Next:**' says what you did, what runs next on its own "
        f"(with the time), and only if something truly needs the user, the single exact action: the button to press, or "
        f"the exact sentence to paste into the main Hermes chat for what this bot cannot do (re-running a job, "
        f"changing a schedule). If the fix needs someone with more access than you, say so plainly. Nothing needed: "
        f"'**Done/Next:** nothing needed.' "
        f"Space folder: {base}.)\n"
        + (f"\nClicked element: {context[:500]}\n" if context else "")
        + f"\nDigest:\n{_digest(base)}"
    )


def _step_label(name: str, inp: Any) -> str:
    s = json.dumps(inp) if not isinstance(inp, str) else inp
    if "_read.py" in s:  # a space's own read-only helper script, e.g. <space>/<name>_read.py TOOL
        m = re.search(r"_read\.py\s+([a-z_]+)", s)
        return f"Querying the space data ({m.group(1).replace('_', ' ')})" if m else "Querying the space data"
    if "journalctl" in s:
        return "Reading service logs"
    if "systemctl" in s:
        return "Checking services"
    if name == "read_file":
        m = re.search(r"([\w.-]+)['\"]?\s*[,}]", s)
        return f"Reading {m.group(1)}" if m else "Reading a file"
    if name in ("search_files",):
        return "Searching files"
    if name == "terminal":
        return "Running a check"
    if name and name.startswith("mcp_"):
        return "Querying " + name.split("__")[0].replace("mcp_", "")
    return name.replace("_", " ").capitalize() if name else "Working"


def _run_ask(base: Path, meta: dict, ask_path: Path, record: dict, prompt: str) -> None:
    import shutil as _sh
    import subprocess
    import threading

    bot = str(meta["bot"])
    thread_file = base / "asks" / "thread.json"
    qfile = ask_path.with_suffix(".prompt.txt")
    text, last_flush = "", 0.0

    def flush(force=False):
        nonlocal last_flush
        if force or time.time() - last_flush > 0.4:
            record["answer"] = text.strip()
            _write_json(ask_path, record)
            last_flush = time.time()

    try:
        session = _resume_session(thread_file, bot)
        qfile.write_text(prompt, encoding="utf-8")
        exe = _sh.which("hermes") or "hermes"
        cmd = [exe, "-p", bot, "chat", "--query-file", str(qfile), "--format", "stream-json", "-s", "space-keeper"]
        if session:
            cmd += ["--resume", session]
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                cwd=str(base), env=dict(os.environ, HERMES_SPACE=base.name))
        killer = threading.Timer(ASK_TIMEOUT_S, proc.kill)
        killer.start()
        for line in proc.stdout:
            try:
                ev = json.loads(line)
            except ValueError:
                continue
            t = ev.get("type")
            if t == "text":
                text += ev.get("text", "")
                record["state"] = "answering"
                flush()
            elif t == "tool_use":
                record["steps"].append({"label": _step_label(ev.get("name", ""), ev.get("input")), "at": time.time()})
                record["state"] = "investigating"
                text = ""  # pre-tool narration is not the answer
                flush(True)
            elif t == "result":
                if ev.get("text"):
                    text = ev["text"]
                record["session_id"] = ev.get("session_id")
                record["tokens"] = (ev.get("tokens") or {}).get("total")
                record["duration_ms"] = ev.get("duration_ms")
                if ev.get("error"):
                    record["error"] = str(ev["error"])[:400]
        proc.wait()
        killer.cancel()
        if proc.returncode and not text.strip():
            record["error"] = record.get("error") or ("timed out" if proc.returncode < 0 else f"exit {proc.returncode}")
        record["state"] = "error" if record.get("error") and not text.strip() else "done"
        if record.get("session_id"):
            _write_json(thread_file, {"session_id": record["session_id"], "bot": bot, "updated_at": time.time()})
    except Exception as exc:  # noqa: BLE001 — surface any failure to the page
        record["state"], record["error"] = "error", str(exc)[:400]
    finally:
        record["finished_at"] = time.time()
        flush(True)
        try:
            qfile.unlink()
        except OSError:
            pass
        _running.pop(base.name, None)


class AskBody(BaseModel):
    question: str = Field(..., min_length=1, max_length=MAX_QUESTION)
    context: str = Field("", max_length=600)
    new_thread: bool = False


@router.post("/spaces/{space_id}/ask")
async def ask(space_id: str, body: AskBody):
    import secrets
    import threading

    base = _space_dir(space_id)
    meta = _meta(base)
    if not meta.get("bot") or not _ID_RE.fullmatch(str(meta["bot"])):
        raise HTTPException(status_code=400, detail="space has no valid bot")
    if space_id in _running:
        raise HTTPException(status_code=409, detail="the bot is still answering the previous question")
    adir = _asks_dir(base)
    if body.new_thread:
        _rotate_thread(adir / "thread.json")
    ask_id = f"{int(time.time() * 1000)}-{secrets.token_hex(3)}"
    record = {"id": ask_id, "question": body.question.strip(), "context": body.context.strip(),
              "state": "queued", "steps": [], "answer": "", "bot": meta["bot"], "asked_at": time.time()}
    path = adir / f"{ask_id}.json"
    _write_json(path, record)
    _running[space_id] = ask_id
    prompt = _prompt(base, meta, record["question"], record["context"])
    threading.Thread(target=_run_ask, args=(base, meta, path, record, prompt), daemon=True).start()
    return {"ok": True, "ask": record}


@router.get("/spaces/{space_id}/asks")
async def list_asks(space_id: str, limit: int = Query(20, ge=1, le=100)):
    base = _space_dir(space_id)
    adir = base / "asks"
    rows = []
    if adir.is_dir() and not adir.is_symlink():
        names = sorted(f.name for f in adir.iterdir() if f.suffix == ".json" and _ASK_ID_RE.fullmatch(f.stem))
        for n in names[-limit:]:
            r = _read_json(adir / n)
            if isinstance(r, dict):
                rows.append(r)
    thread = _read_json(adir / "thread.json") if adir.is_dir() else None
    return {"asks": rows, "running": _running.get(space_id),
            "thread_session": (thread or {}).get("session_id") if isinstance(thread, dict) else None}


# ---- approved actions --------------------------------------------------------
#
# An Approve button runs the exact fix the bot wrote in brief.json (items[i].approve),
# as a background job on the space's bot: no chat. The page passes the item index and
# a hash of the approve text it showed; a mismatch (the brief changed) is refused, so a
# click can only ever approve what was on screen. Progress lands in jobs/<id>.json.

JOB_TIMEOUT_S = 2 * 3600
_JOB_KEY_RE = re.compile(r"[0-9a-f]{8}")
_JOB_ACTIVE_STATES = ("queued", "running")
_INTERRUPTED = "The server stopped tracking this job. It may have made changes; check what happened before approving again."


def fnv1a(text: str) -> str:
    h = 0x811C9DC5
    for b in text.encode("utf-8"):
        h ^= b
        h = (h * 0x01000193) & 0xFFFFFFFF
    return f"{h:08x}"


def _jobs_dir(base: Path) -> Path:
    d = base / "jobs"
    if d.is_symlink():
        raise HTTPException(status_code=400, detail="jobs folder is a symlink")
    d.mkdir(exist_ok=True, mode=0o700)
    return d


def _open_job_file(path: Path, flags: int) -> int:
    # Audit and lock files are regular local files, never links or pipes.
    fd = os.open(path, flags | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    if not stat.S_ISREG(os.fstat(fd).st_mode):
        os.close(fd)
        raise OSError("job control file is not a regular file")
    return fd


def _job_lease(jdir: Path, key: str) -> int | None:
    fd = _open_job_file(jdir / f".lock-{key}", os.O_RDWR)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        os.close(fd)
        return None
    except OSError:
        os.close(fd)
        raise
    # Keep the inode in place: unlinking a lock file can permit two owners.
    return fd


def _write_interrupted(path: Path, row: dict) -> dict:
    row.update(state="interrupted", error=_INTERRUPTED, finished_at=time.time())
    _write_json(path, row)
    return row


def _job_paths(jdir: Path) -> list[Path]:
    return sorted(p for p in jdir.iterdir() if p.suffix == ".json" and _ASK_ID_RE.fullmatch(p.stem))


def _job_prompt(base: Path, meta: dict, item: dict) -> str:
    return (
        f"[{meta.get('title')} space] {item['approve']}\n\n"
        f"(Approved by the user with the Approve button on the space page, for the item "
        f"\"{item.get('title', '')}\". This is his explicit go-ahead for exactly this fix and nothing else. "
        f"Follow the space-keeper approval rules: back up anything you change, apply it, verify it, and roll "
        f"back if verification fails. Long steps: run them in the background and wait for them; don't stop early. "
        f"If a step is blocked or needs his decision, stop and say so. Your reply shows on the card, so it "
        f"must be: first line exactly one of DONE:, FAILED: or NEEDS YOU: followed by a plain result under 20 "
        f"words; then at most 3 short bullets of evidence (what you ran, what you verified, what was left as it was). "
        f"Before replying, update the space: run the space's collector if it has one, then rewrite brief.json "
        f"(versioned, atomic) so this item shows its new state (drop it if resolved) and the decision reflects what's left. "
        f"Space folder: {base}.)\n\nDigest:\n{_digest(base)}"
    )


def _run_job(base: Path, meta: dict, path: Path, record: dict, prompt: str, lease: int) -> None:
    import subprocess
    import threading

    qfile = path.with_suffix(".prompt.txt")
    text = ""
    killer = proc = None
    try:
        qfile.write_text(prompt, encoding="utf-8")
        exe = shutil.which("hermes") or "hermes"
        cmd = [exe, "-p", meta["bot"], "chat", "--query-file", str(qfile), "--format", "stream-json", "-s", "space-keeper"]
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                cwd=str(base), env=dict(os.environ, HERMES_SPACE=base.name), pass_fds=(lease,))
        killer = threading.Timer(JOB_TIMEOUT_S, proc.kill)
        killer.daemon = True
        killer.start()
        record["state"] = "running"
        _write_json(path, record)
        for line in proc.stdout:
            try:
                ev = json.loads(line)
            except ValueError:
                continue
            t = ev.get("type")
            if t == "text":
                text += ev.get("text", "")
            elif t == "tool_use":
                record["steps"].append({"label": _step_label(ev.get("name", ""), ev.get("input")), "at": time.time()})
                text = ""
                _write_json(path, record)
            elif t == "result":
                if ev.get("text"):
                    text = ev["text"]
                record["session_id"] = ev.get("session_id")
                if ev.get("error"):
                    record["error"] = str(ev["error"])[:400]
        proc.wait()
        out = text.strip()
        record["result"] = out
        head = out.splitlines()[0].upper() if out else ""
        if proc.returncode or record.get("error"):
            record["state"] = "failed"
            record["error"] = record.get("error") or ("timed out" if proc.returncode < 0 else f"exit {proc.returncode}")
        elif head.startswith("DONE:"):
            record["state"] = "done"
        elif head.startswith("NEEDS YOU:"):
            record["state"] = "needs_you"
        else:
            record["state"] = "failed"
            if not out:
                record["error"] = "The bot exited without recording a result."
    except Exception:  # noqa: BLE001
        log.exception("Spaces job worker failed for %s/%s", base.name, path.stem)
        record["state"], record["error"] = "failed", "The job worker stopped unexpectedly; check for partial changes."
        if proc is not None and proc.returncode is None:
            proc.kill()
            proc.wait()
    finally:
        if killer is not None:
            killer.cancel()
        record["finished_at"] = time.time()
        try:
            _write_json(path, record)
        finally:
            os.close(lease)
            try:
                qfile.unlink()
            except OSError:
                pass


class ActBody(BaseModel):
    index: int = Field(..., ge=0, le=20)
    key: str = Field(..., pattern=r"^[0-9a-f]{8}$")


class _AuditedActRoute(APIRoute):
    """Log one outcome even when FastAPI rejects the body before `act` runs."""

    def get_route_handler(self):
        handler = super().get_route_handler()

        async def audited(request: Request):
            space = request.path_params["space_id"]
            safe_space = space if _ID_RE.fullmatch(space) else None
            row = {"ts": datetime.now(timezone.utc).isoformat(), "space": safe_space,
                   "index": None, "key_prefix": None, "outcome": "internal_error"}
            request.state.act_row = row
            fd = None
            try:
                base = _space_dir(space)
                jdir = _jobs_dir(base)
                fd = _open_job_file(jdir / "act.log", os.O_WRONLY | os.O_APPEND)
                request.state.act_base = base
                return await handler(request)
            except RequestValidationError as exc:
                row["outcome"] = "invalid_body"
                if isinstance(exc.body, dict):
                    index, key = exc.body.get("index"), exc.body.get("key")
                    row["index"] = index if type(index) is int and 0 <= index <= 20 else None
                    row["key_prefix"] = key[:6] if isinstance(key, str) and _JOB_KEY_RE.fullmatch(key) else None
                raise
            except HTTPException as exc:
                if row["outcome"] == "internal_error":
                    row["outcome"] = f"http_{exc.status_code}"
                raise
            except OSError:
                row["outcome"] = "storage_unavailable"
                raise HTTPException(503, "Couldn't record the approval on this server.") from None
            finally:
                entry = json.dumps(row, separators=(",", ":"))
                if fd is None:
                    # No valid/writable per-space destination (e.g. unknown id).
                    log.warning("Spaces /act without audit file: %s", entry)
                else:
                    try:
                        data = (entry + "\n").encode("utf-8")
                        if os.write(fd, data) != len(data):
                            raise OSError("short audit write")
                    except OSError:
                        # Preserve the truthful HTTP result if an already-queued job exists.
                        log.exception("Spaces /act audit write failed: %s", entry)
                    finally:
                        os.close(fd)

        return audited


act_router = APIRouter(route_class=_AuditedActRoute)


@act_router.post("/spaces/{space_id}/act")
def act(space_id: str, body: ActBody, request: Request):
    import secrets
    import threading

    row = request.state.act_row
    row.update(index=body.index, key_prefix=body.key[:6])
    base = request.state.act_base
    meta = _meta(base)
    if not meta.get("bot") or not _ID_RE.fullmatch(str(meta["bot"])):
        row["outcome"] = "no_bot"
        raise HTTPException(status_code=400, detail="space has no valid bot")
    brief = _read_json(base / "brief.json") or {}
    items = brief.get("items") if isinstance(brief, dict) else None
    if not isinstance(items, list) or body.index >= len(items) or not isinstance(items[body.index], dict):
        row["outcome"] = "plan_missing"
        raise HTTPException(status_code=409, detail="that plan is no longer on the page; refresh")
    item = items[body.index]
    approve = str(item.get("approve") or "").strip()
    if not approve or fnv1a(approve) != body.key:
        row["outcome"] = "plan_changed"
        raise HTTPException(status_code=409, detail="the plan changed since the page loaded; refresh and check it")
    jdir = base / "jobs"
    lease = _job_lease(jdir, body.key)
    if lease is None:
        row["outcome"] = "already_running"
        raise HTTPException(status_code=409, detail="this fix is already running")
    try:
        # Mark old records before a new job claims this key. Never rerun them automatically.
        for path in _job_paths(jdir):
            old = _read_json(path)
            if isinstance(old, dict) and old.get("key") == body.key and old.get("state") in _JOB_ACTIVE_STATES:
                _write_interrupted(path, old)
        prompt = _job_prompt(base, meta, {**item, "approve": approve})
        job_id = f"{int(time.time() * 1000)}-{secrets.token_hex(3)}"
        record = {"id": job_id, "key": body.key, "title": item.get("title"), "fix": item.get("fix_summary"),
                  "approve": approve, "state": "queued", "steps": [], "result": "", "bot": meta["bot"],
                  "started_at": time.time()}
        path = jdir / f"{job_id}.json"
        _write_json(path, record)
        try:
            # The worker owns its copy; the HTTP acknowledgement must not race with its mutations.
            threading.Thread(target=_run_job, args=(base, meta, path, dict(record, steps=[]), prompt, lease), daemon=True).start()
        except RuntimeError:
            row["outcome"] = "worker_unavailable"
            record.update(state="failed", error="The server could not start the job worker.", finished_at=time.time())
            _write_json(path, record)
            raise HTTPException(status_code=503, detail=record["error"]) from None
        lease = None  # handed off; the worker closes it after persisting final state
        row["outcome"] = "queued"
        return {"ok": True, "job": record}
    finally:
        if lease is not None:
            os.close(lease)


router.include_router(act_router)


@router.get("/spaces/{space_id}/jobs")
def list_jobs(space_id: str, limit: int = Query(20, ge=1, le=100)):
    base = _space_dir(space_id)
    jdir = base / "jobs"
    rows = []
    running = set()
    if jdir.is_dir() and not jdir.is_symlink():
        for path in _job_paths(jdir):
            r = _read_json(path)
            if not isinstance(r, dict):
                continue
            if r.get("state") in _JOB_ACTIVE_STATES:
                key = r.get("key")
                if isinstance(key, str) and _JOB_KEY_RE.fullmatch(key):
                    lease = _job_lease(jdir, key)
                    # The worker may have finished while we acquired the lease.
                    try:
                        r = _read_json(path)
                        if not isinstance(r, dict):
                            continue
                        if r.get("state") in _JOB_ACTIVE_STATES:
                            if lease is None:
                                running.add(key)
                            else:
                                _write_interrupted(path, r)
                    finally:
                        if lease is not None:
                            os.close(lease)
                else:
                    _write_interrupted(path, r)
            rows.append(r)
    return {"jobs": rows[-limit:], "running": sorted(running)}


@router.get("/spaces/{space_id}/versions")
async def list_versions(space_id: str):
    base = _space_dir(space_id)
    vdir = base / "versions"
    rows = []
    if vdir.is_dir() and not vdir.is_symlink():
        for f in sorted(vdir.iterdir()):
            if _VERSION_RE.fullmatch(f.name) and f.is_file() and not f.is_symlink():
                rows.append({"name": f.name, "bytes": f.stat().st_size, "mtime": f.stat().st_mtime})
    return {"versions": rows[::-1]}


class RevertBody(BaseModel):
    version: str = Field(..., max_length=64)


@router.post("/spaces/{space_id}/revert")
async def revert(space_id: str, body: RevertBody):
    """Restore an older artifact. The current one is versioned first, so a
    revert is itself undoable."""
    base = _space_dir(space_id)
    if not _VERSION_RE.fullmatch(body.version):
        raise HTTPException(status_code=400, detail="invalid version name")
    vdir = _inside(base, "versions")
    source = _inside(vdir, body.version)
    if not source.is_file():
        raise HTTPException(status_code=404, detail="version not found")
    text = _read_text(source, MAX_ARTIFACT_BYTES)
    if text is None:
        raise HTTPException(status_code=404, detail="version unreadable")
    current = base / "artifact.html"
    if current.is_file() and not current.is_symlink():
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        dest = vdir / f"{stamp}.html"
        n = 1
        while dest.exists():
            dest = vdir / f"{stamp[:-1]}-{n}Z.html"
            n += 1
        shutil.copy2(current, dest)
    fd, tmp = tempfile.mkstemp(dir=base, prefix=".artifact-", suffix=".html")
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(text)
    os.replace(tmp, current)
    return {"ok": True, "restored": body.version, "at": time.time()}
