"""File-backed store for artifact-hub: items, versions, comments, events, jobs, prefs, feedback.

Layout (see the build spec): ``<root>/items/<id>/{meta.json,versions/,comments.json,events.jsonl,jobs/,thumb.png}``.
Every write is tmp + rename. One process-wide RLock serialises mutations; the dashboard and the gateway may both
mount this router, so readers always re-read files rather than caching.
"""

from __future__ import annotations

import base64
import fcntl
import hashlib
import json
import os
import re
import secrets
import shutil
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

from . import htmlscan, paths
from .deliverables import DeliverableMixin
from .paths import Refused

MAX_VERSIONS = 200
MAX_TITLE = 200
MAX_BODY = 4000
SNIPPET_MAX = 2000
TEXT_MAX = 120
B32 = "abcdefghijklmnopqrstuvwxyz234567"
ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,40}-[a-z2-7]{4}$")
TID_RE = re.compile(r"^t_[0-9a-f]{8}$")
JOB_RE = re.compile(r"^j_[0-9a-f]{10}$")
EVENT_TYPES = {"published", "version", "renamed", "pinned", "archived", "restored", "duplicated", "moved",
               "comment", "reply", "decisions", "resolved", "reopened", "job_error", "thumbnail"}

_LOCK = threading.RLock()


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def slugify(title: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", (title or "").lower()).strip("-")
    return (s[:32].strip("-")) or "artifact"


def new_id(title: str, exists=lambda i: False) -> str:
    for _ in range(50):
        cand = f"{slugify(title)}-{''.join(secrets.choice(B32) for _ in range(4))}"
        if not exists(cand):
            return cand
    raise RuntimeError("could not allocate an id")


def write_atomic(path: Path, data: bytes, mode: int = 0o600) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{secrets.token_hex(4)}.tmp")
    fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def write_json(path: Path, obj) -> None:
    write_atomic(path, json.dumps(obj, indent=1, ensure_ascii=False).encode("utf-8"))


def read_json(path: Path, default=None):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def layout_of(html: bytes) -> str:
    """Cheap heuristic for the card's kind label: 'deck' when the page has .slide sections, else 'page'."""
    return "deck" if htmlscan.has_slide_class(html[:2 * 1024 * 1024].decode("latin-1")) else "page"


_TITLE_COMMENT = re.compile(r"<!--\s*title\s*:\s*(.{1,200}?)\s*-->", re.I | re.S)


def extract_title(html: bytes, fallback: str) -> str:
    """The page's own name: <title>, an author's ``<!--title: …-->`` marker (page fragments carry one), then <h1>, then <h2>;
    the fallback (a filename) only when the page says nothing."""
    import html as _h
    text = html[:200_000].decode("utf-8", "replace")
    found = {}
    for tag in ("title", "h1", "h2"):
        t = htmlscan.element_text(text, tag)
        t = re.sub(r"\s+", " ", t).strip() if t is not None else ""
        if t:
            found[tag] = t
    m = _TITLE_COMMENT.search(text)
    marker = re.sub(r"\s+", " ", m.group(1)).strip() if m else ""
    for t in (found.get("title"), marker, found.get("h1"), found.get("h2")):
        if t:
            return _h.unescape(t)[:MAX_TITLE]
    return fallback[:MAX_TITLE]


def clean_text(v, limit: int, field: str, required: bool = False) -> str:
    if v is None:
        v = ""
    if not isinstance(v, str):
        raise Refused("bad_" + field, f"{field} must be a string")
    v = v.strip()
    if required and not v:
        raise Refused("bad_" + field, f"{field} is required")
    if len(v) > limit:
        raise Refused("bad_" + field, f"{field} is longer than {limit} characters")
    return v


def normalize_author(author):
    """Comment authors are 'hermes' (the agent) or 'owner' (the person using the hub). Anything else found in
    stored comments (older versions wrote a personal name) is read as 'owner'."""
    return "hermes" if author == "hermes" else "owner"


class Store(DeliverableMixin):
    def __init__(self, root: Path | str | None = None):
        self.root = Path(root) if root else paths.store_root()
        self.items_dir = self.root / "items"
        self.items_dir.mkdir(parents=True, exist_ok=True)

    # ---------- locations ----------
    def idir(self, item_id: str) -> Path:
        if not isinstance(item_id, str) or not ID_RE.match(item_id):
            raise Refused("not_found", "no such artifact", 404)
        d = self.items_dir / item_id
        if not (d / "meta.json").is_file():
            raise Refused("not_found", "no such artifact", 404)
        return d

    def owned_file(self, item_id: str) -> Path:
        return self.items_dir / item_id / "files" / "index.html"

    def source_file(self, meta: dict) -> Path:
        return self.owned_file(meta["id"]) if meta.get("owned") else Path(meta["source_path"])

    def verified_source(self, meta: dict) -> Path:
        """``source_file`` after re-checking the stored path against the allowed roots. A parent folder swapped for a
        symlink since publish makes the real path differ from the stored one: refused."""
        if meta.get("owned"):
            return self.owned_file(meta["id"])
        stored = meta.get("source_path")
        real = paths.check_source_path(stored)
        if str(real) != stored:
            raise Refused("source_moved", "the source path now resolves somewhere else (a symlink?)", 409)
        return real

    # ---------- meta ----------
    def meta(self, item_id: str) -> dict:
        d = self.idir(item_id)
        m = read_json(d / "meta.json")
        if not isinstance(m, dict):
            raise Refused("not_found", "artifact record is unreadable", 404)
        return m

    def _save(self, meta: dict, touch: bool = True) -> dict:
        if touch:
            meta["updated_at"] = now_iso()
        write_json(self.items_dir / meta["id"] / "meta.json", meta)
        return meta

    def all_meta(self) -> list[dict]:
        out = []
        try:
            names = sorted(os.listdir(self.items_dir))
        except OSError:
            return out
        for n in names:
            if ID_RE.match(n):
                m = read_json(self.items_dir / n / "meta.json")
                if isinstance(m, dict) and m.get("id") == n:
                    out.append(m)
        return out

    # ---------- events ----------
    def event(self, item_id: str, type_: str, summary: str, **extra) -> None:
        row = {"ts": now_iso(), "type": type_, "summary": summary[:300], **{k: v for k, v in extra.items() if v is not None}}
        p = self.items_dir / item_id / "events.jsonl"
        with _LOCK:
            with open(p, "a", encoding="utf-8") as fh:
                fh.write(json.dumps(row, ensure_ascii=False) + "\n")

    def activity(self, item_id: str, limit: int = 100) -> list[dict]:
        self.idir(item_id)
        rows = []
        try:
            for line in (self.items_dir / item_id / "events.jsonl").read_text(encoding="utf-8").splitlines():
                try:
                    rows.append(json.loads(line))
                except ValueError:
                    pass
        except OSError:
            pass
        return list(reversed(rows))[: max(1, min(int(limit), 500))]

    # ---------- versions ----------
    def versions(self, item_id: str) -> list[dict]:
        rows = []
        try:
            for line in (self.items_dir / item_id / "versions" / "index.jsonl").read_text(encoding="utf-8").splitlines():
                try:
                    rows.append(json.loads(line))
                except ValueError:
                    pass
        except OSError:
            pass
        return rows

    def snapshot_path(self, item_id: str, n: int) -> Path:
        return self.items_dir / item_id / "versions" / f"{int(n):04d}.html"

    def read_snapshot(self, item_id: str, n: int) -> bytes:
        self.idir(item_id)
        p = self.snapshot_path(item_id, n)
        try:
            return p.read_bytes()
        except OSError:
            raise Refused("not_found", f"no version {n}", 404)

    def _write_version(self, meta: dict, data: bytes, h: str, by: str, note: str | None) -> int:
        n = int(meta.get("current_version") or 0) + 1
        vdir = self.items_dir / meta["id"] / "versions"
        vdir.mkdir(parents=True, exist_ok=True)
        write_atomic(self.snapshot_path(meta["id"], n), data)
        row = {"n": n, "hash": h, "ts": now_iso(), "by": by, "note": note}
        rows = self.versions(meta["id"]) + [row]
        if len(rows) > MAX_VERSIONS:
            # never delete the first; drop the oldest of the rest
            drop = rows[1]
            rows = [rows[0]] + rows[2:]
            try:
                self.snapshot_path(meta["id"], drop["n"]).unlink()
            except OSError:
                pass
        write_atomic(vdir / "index.jsonl", ("".join(json.dumps(r) + "\n" for r in rows)).encode())
        meta["current_version"] = n
        meta["source_hash"] = h
        meta["layout"] = layout_of(data)
        return n

    # ---------- summaries ----------
    def _open_count(self, item_id: str) -> int:
        c = read_json(self.items_dir / item_id / "comments.json", {}) or {}
        return sum(1 for t in c.get("threads", []) if t.get("status") == "open")

    def _thumb_url(self, meta: dict) -> str | None:
        p = self.items_dir / meta["id"] / "thumb.png"
        if p.is_file():
            return f"/api/plugins/{paths.PLUGIN_ID}/items/{meta['id']}/thumb.png?t={int(p.stat().st_mtime)}"
        return None

    def summary(self, meta: dict) -> dict:
        from .shares import active
        return {
            "id": meta["id"], "title": meta["title"], "updated_at": meta["updated_at"], "created_at": meta["created_at"],
            "pinned": bool(meta.get("pinned")), "archived": bool(meta.get("archived")), "project": meta.get("project"),
            "current_version": meta["current_version"], "open_comments": self._open_count(meta["id"]),
            "thumb_url": self._thumb_url(meta), "viewer_url": paths.viewer_url(meta["id"]),
            "source_status": meta.get("source_status", "ok"), "layout": self._layout(meta),
            "share": active(meta.get('share')),
        }

    def _layout(self, meta: dict) -> str:
        lay = meta.get("layout")
        if lay in ("deck", "page"):
            return lay
        try:  # items created before the field existed: derive once per read, never raise
            return layout_of(self.read_snapshot(meta["id"], meta["current_version"]))
        except Exception:  # noqa: BLE001
            return "page"

    def item(self, meta: dict) -> dict:
        d = self.summary(meta)
        d.update({
            "source_path": meta.get("source_path"), "owned": bool(meta.get("owned")),
            "versions": [{"n": v["n"], "ts": v["ts"], "by": v.get("by"), "note": v.get("note")} for v in self.versions(meta["id"])],
            "origin": meta.get("origin"), "thumb": meta.get("thumb") or {"version": None, "custom": False},
            "deliverable": self.deliverable_ref(meta["id"]),
        })
        return d

    # ---------- listing ----------
    def list_items(self, q: str = "", archived: bool = False, project: str | None = None) -> list[dict]:
        out = []
        ql = (q or "").strip().lower()
        for m in self.all_meta():
            if bool(m.get("archived")) != bool(archived):
                continue
            if project and m.get("project") != project:
                continue
            if ql and ql not in (m.get("title") or "").lower() and ql not in (m.get("project") or "").lower():
                continue
            out.append(m)
        out.sort(key=lambda m: m.get("updated_at", ""), reverse=True)
        owner = self.item_ids_with_deliverable()
        return [dict(self.summary(m), deliverable_id=owner.get(m["id"])) for m in out]

    # ---------- publish / refresh ----------
    def find_by_source(self, real: Path) -> dict | None:
        s = str(real)
        for m in self.all_meta():
            if not m.get("owned") and m.get("source_path") == s:
                return m
        return None

    def publish(self, path: str, title: str | None = None, project: str | None = None, origin: dict | None = None,
                deliverable: str | None = None, cover: bool | None = None) -> tuple[dict, bool]:
        """Publish (or refresh) one HTML file as a page. A new page is also placed in a deliverable (see
        ``DeliverableMixin.place_new_page``); a page that already exists only gets a new version and never moves."""
        real = paths.check_source_path(path)
        try:
            data, st = paths.read_regular(real)
        except FileNotFoundError:
            raise Refused("not_found", "the file does not exist", 404)
        title = clean_text(title, MAX_TITLE, "title") or None
        project = self._clean_project(project)
        with _LOCK:
            existing = self.find_by_source(real)
            if not existing and paths.is_job_scratch(real):
                raise Refused("scratch_path", "files under the comment-job work folders are scratch copies, never published", 400)
            if existing:
                if origin and not existing.get("origin"):
                    existing["origin"] = origin
                if title and title != existing["title"]:
                    self.event(existing["id"], "renamed", f"Renamed to {title}")
                    existing["title"] = title
                if project and project != existing.get("project"):
                    existing["project"] = project
                    self.event(existing["id"], "moved", f"Moved to {project}")
                self._save(existing, touch=False)
                meta = self.refresh(existing["id"], by="edit")
                return meta, False
            final_title = title or extract_title(data, real.stem)
            item_id = new_id(final_title, lambda i: (self.items_dir / i).exists())
            ts = now_iso()
            meta = {"id": item_id, "title": final_title, "kind": "html", "source_path": str(real), "owned": False,
                    "created_at": ts, "updated_at": ts, "current_version": 0, "source_hash": "", "source_status": "ok",
                    "pinned": False, "archived": False, "project": project, "origin": origin or None,
                    "thumb": {"version": None, "custom": False},
                    "src_stat": [st.st_mtime_ns, st.st_size]}
            (self.items_dir / item_id).mkdir(parents=True)
            self._write_version(meta, data, sha(data), "publish", None)
            write_json(self.items_dir / item_id / "comments.json", {"threads": []})
            self._save(meta, touch=False)
            self.event(item_id, "published", f"Published {final_title}", version=1)
            self.place_new_page(meta, real, deliverable, cover)
            self._after_version(meta)
            return meta, True

    def _clean_project(self, project) -> str | None:
        if project in (None, ""):
            return None
        p = clean_text(project, 64, "project")
        if "/" in p or "\\" in p or p.startswith("."):
            raise Refused("bad_project", "project must be a plain folder name")
        return p

    def active_jobs(self, item_id: str) -> bool:
        return any(j.get("status") in ("queued", "running") for j in self.list_jobs(item_id, mark=False))

    def refresh(self, item_id: str, by: str | None = None, note: str | None = None, force_by: str | None = None) -> dict:
        """Stat the source; on change hash it and snapshot a new version. Returns meta."""
        with _LOCK:
            meta = self.meta(item_id)
            try:
                src = self.verified_source(meta)
                st = paths.stat_regular(src)
            except FileNotFoundError:
                if meta.get("source_status") != "missing":
                    meta["source_status"] = "missing"
                    self._save(meta, touch=False)
                return meta
            except Refused:
                if meta.get("source_status") != "missing":
                    meta["source_status"] = "missing"
                    self._save(meta, touch=False)
                return meta
            changed = False
            if meta.get("source_status") != "ok":
                meta["source_status"] = "ok"
                changed = True
            sig = [st.st_mtime_ns, st.st_size]
            if meta.get("src_stat") != sig or force_by:
                try:
                    data, _ = paths.read_regular(src)
                except (FileNotFoundError, Refused):
                    meta["source_status"] = "missing"
                    self._save(meta, touch=False)
                    return meta
                meta["src_stat"] = sig
                changed = True
                h = sha(data)
                if h != meta.get("source_hash"):
                    who = force_by or by or ("hermes" if self.active_jobs(item_id) else "edit")
                    n = self._write_version(meta, data, h, who, note)
                    self._save(meta)
                    self.event(item_id, "version", f"Version {n} saved ({who})", version=n)
                    self._after_version(meta)
                    return meta
            if changed:
                self._save(meta, touch=False)
            return meta

    def _after_version(self, meta: dict) -> None:
        hook = AFTER_VERSION
        if hook:
            try:
                hook(self, meta["id"])
            except Exception:  # noqa: BLE001 - best effort
                pass

    # ---------- mutations ----------
    def patch(self, item_id: str, body: dict, mirror: bool = True) -> dict:
        with _LOCK:
            meta = self.meta(item_id)
            if "title" in body:
                t = clean_text(body["title"], MAX_TITLE, "title", required=True)
                if t != meta["title"]:
                    self.event(item_id, "renamed", f"Renamed from {meta['title']} to {t}")
                    meta["title"] = t
            if "pinned" in body:
                v = bool(body["pinned"])
                if v != bool(meta.get("pinned")):
                    meta["pinned"] = v
                    self.event(item_id, "pinned", "Pinned" if v else "Unpinned")
            if "archived" in body:
                v = bool(body["archived"])
                if v != bool(meta.get("archived")):
                    meta["archived"] = v
                    self.event(item_id, "archived", "Archived" if v else "Restored from archive")
            if "project" in body:
                p = self._clean_project(body["project"])
                if p != meta.get("project"):
                    meta["project"] = p
                    self.event(item_id, "moved", f"Moved to {p}" if p else "Removed from project")
            saved = self._save(meta)
            keys = [k for k in ("pinned", "archived", "project") if k in body]
            if mirror and keys:
                self.mirror_from_item(item_id, keys)
            return saved

    def restore(self, item_id: str, n) -> dict:
        try:
            n = int(n)
        except (TypeError, ValueError):
            raise Refused("bad_version", "version must be a number")
        with _LOCK:
            meta = self.meta(item_id)
            data = self.read_snapshot(item_id, n)
            self.refresh(item_id)  # capture outside edits first so nothing is lost
            meta = self.meta(item_id)
            if meta.get("owned"):
                src = self.owned_file(item_id)
                src.parent.mkdir(parents=True, exist_ok=True)
            else:
                try:
                    src = self.verified_source(meta)
                except Refused as exc:
                    raise Refused(exc.code, exc.detail, 409 if exc.status < 500 else exc.status)
                if not src.parent.is_dir():
                    raise Refused("source_missing", "the source folder no longer exists", 409)
            try:
                mode = os.stat(src).st_mode & 0o777
            except OSError:
                mode = 0o644
            if meta.get("source_status") == "ok" and sha(data) == meta.get("source_hash"):
                return meta
            paths.safe_write(src, data, mode)
            meta = self.refresh(item_id, force_by="restore", note=f"restored v{n}")
            self.event(item_id, "restored", f"Restored version {n}", version=n)
            return meta

    def duplicate(self, item_id: str, title: str | None = None) -> dict:
        with _LOCK:
            src_meta = self.meta(item_id)
            self.refresh(item_id)
            src_meta = self.meta(item_id)
            data = self.read_snapshot(item_id, src_meta["current_version"])
            data = self._self_contained(src_meta, data)
            t = clean_text(title, MAX_TITLE, "title") or f"{src_meta['title']} copy"[:MAX_TITLE]
            new = new_id(t, lambda i: (self.items_dir / i).exists())
            ts = now_iso()
            meta = {"id": new, "title": t, "kind": "html", "source_path": None, "owned": True, "created_at": ts,
                    "updated_at": ts, "current_version": 0, "source_hash": "", "source_status": "ok", "pinned": False,
                    "archived": False, "project": src_meta.get("project"), "origin": src_meta.get("origin"),
                    "thumb": {"version": None, "custom": False}, "src_stat": None}
            (self.items_dir / new).mkdir(parents=True)
            write_atomic(self.owned_file(new), data)
            st = os.stat(self.owned_file(new))
            meta["src_stat"] = [st.st_mtime_ns, st.st_size]
            self._write_version(meta, data, sha(data), "duplicate", f"copy of {item_id}")
            write_json(self.items_dir / new / "comments.json", {"threads": []})
            self._save(meta, touch=False)
            self.event(new, "published", f"Duplicated from {src_meta['title']}", version=1)
            self.event(item_id, "duplicated", f"Duplicated as {new}")
            self._after_version(meta)
            return meta

    def _self_contained(self, meta: dict, data: bytes) -> bytes:
        """A duplicate lives in its own folder, so relative assets (images, css) are inlined as data URIs."""
        from . import render
        try:
            src_dir = self.verified_source(meta).parent
            html, _skipped, _left = render.inline_assets(data.decode("utf-8", errors="replace"), src_dir)
            return html.encode("utf-8")
        except Exception:  # noqa: BLE001 - never block a duplicate on asset trouble
            return data

    # ---------- comments ----------
    def comments(self, item_id: str) -> dict:
        self.idir(item_id)
        c = read_json(self.items_dir / item_id / "comments.json", None)
        if not isinstance(c, dict) or not isinstance(c.get("threads"), list):
            c = {"threads": []}
        for thread in c["threads"]:
            for message in thread.get("messages", []):
                message["author"] = normalize_author(message.get("author"))
        return c

    def _save_comments(self, item_id: str, c: dict) -> None:
        write_json(self.items_dir / item_id / "comments.json", c)

    @staticmethod
    def clean_anchor(anchor, version: int) -> dict | None:
        if anchor in (None, {}):
            return None
        if not isinstance(anchor, dict):
            raise Refused("bad_anchor", "anchor must be an object or null")
        def s(k, n):
            v = anchor.get(k)
            return v[:n] if isinstance(v, str) else ""
        def pct(k):
            v = anchor.get(k)
            return min(1.0, max(0.0, float(v))) if isinstance(v, (int, float)) and not isinstance(v, bool) else 0.5
        return {"selector": s("selector", 500), "text": s("text", TEXT_MAX), "xpct": pct("xpct"), "ypct": pct("ypct"),
                "snippet": s("snippet", SNIPPET_MAX), "version": int(anchor.get("version") or version)}

    def add_thread(self, item_id: str, anchor, body: str, author: str = "owner") -> dict:
        body = clean_text(body, MAX_BODY, "body", required=True)
        with _LOCK:
            meta = self.meta(item_id)
            c = self.comments(item_id)
            ts = now_iso()
            thread = {"id": "t_" + secrets.token_hex(4), "anchor": self.clean_anchor(anchor, meta["current_version"]),
                      "status": "open", "created_at": ts,
                      "messages": [{"id": "m_" + secrets.token_hex(4), "author": author, "body": body, "ts": ts}]}
            c["threads"].append(thread)
            self._save_comments(item_id, c)
            self.event(item_id, "comment", body[:120], thread_id=thread["id"])
            meta["updated_at"] = ts
            write_json(self.items_dir / item_id / "meta.json", meta)
            return thread

    def add_message(self, item_id: str, tid: str, body: str, author: str = "owner", job_id: str | None = None) -> dict:
        body = clean_text(body, MAX_BODY, "body", required=True)
        with _LOCK:
            meta = self.meta(item_id)
            c = self.comments(item_id)
            t = self._thread(c, tid)
            msg = {"id": "m_" + secrets.token_hex(4), "author": author, "body": body, "ts": now_iso()}
            if job_id:
                msg["job_id"] = job_id
            t["messages"].append(msg)
            self._save_comments(item_id, c)
            self.event(item_id, "reply", f"{author}: {body[:100]}", thread_id=tid)
            meta["updated_at"] = msg["ts"]
            write_json(self.items_dir / item_id / "meta.json", meta)
            return t

    def add_decisions(self, item_id: str, data: dict, body: str) -> dict:
        """Store one decisions submission (``data`` cleaned by ``decisions.clean``, ``body`` its formatted text) as an owner
        message in the page's ``kind: decisions`` thread; the first submission creates the thread, later ones append (latest
        wins). Never starts a comment job. Also writes one line to ``decisions-outbox.jsonl`` for whoever reads the hub on
        behalf of the publishing session (see README, "Decisions forms"). Returns {thread, message, resubmitted, delivery}."""
        with _LOCK:
            meta = self.meta(item_id)
            c = self.comments(item_id)
            ts = now_iso()
            origin = meta.get("origin") if isinstance(meta.get("origin"), dict) else {}
            sid = origin.get("session_id") or None
            delivery = {"mode": "session" if sid else "thread", "session_id": sid, "platform": origin.get("platform") or None}
            msg = {"id": "m_" + secrets.token_hex(4), "author": "owner", "kind": "decisions", "body": body, "ts": ts,
                   "decisions": {"study": data["study"], "answers": data["answers"], "note": data["note"]}, "delivery": delivery}
            thread = next((t for t in c["threads"] if t.get("kind") == "decisions"), None)
            resubmitted = thread is not None
            if thread is None:
                thread = {"id": "t_" + secrets.token_hex(4), "anchor": None, "status": "open", "kind": "decisions",
                          "created_at": ts, "messages": []}
                c["threads"].append(thread)
            elif thread.get("status") == "resolved":
                thread["status"] = "open"
            thread["messages"].append(msg)
            self._save_comments(item_id, c)
            self.event(item_id, "decisions", ("Decisions sent again: " if resubmitted else "Decisions sent: ") + body.split("\n", 1)[0][:100], thread_id=thread["id"])
            meta["updated_at"] = ts
            write_json(self.items_dir / item_id / "meta.json", meta)
            row = {"ts": ts, "item_id": item_id, "title": meta.get("title"), "thread_id": thread["id"], "message_id": msg["id"],
                   "resubmitted": resubmitted, "session_id": sid, "platform": delivery["platform"], "study": data["study"],
                   "answers": data["answers"], "note": data["note"], "text": body}
            with open(self.root / "decisions-outbox.jsonl", "a", encoding="utf-8") as fh:
                fh.write(json.dumps(row, ensure_ascii=False) + "\n")
            return {"thread": thread, "message": msg, "resubmitted": resubmitted, "delivery": delivery}

    @staticmethod
    def _thread(c: dict, tid: str) -> dict:
        for t in c["threads"]:
            if t.get("id") == tid:
                return t
        raise Refused("not_found", "no such thread", 404)

    def get_thread(self, item_id: str, tid: str) -> dict:
        return self._thread(self.comments(item_id), tid)

    def set_status(self, item_id: str, tid: str, status: str) -> dict:
        if status not in ("open", "resolved"):
            raise Refused("bad_status", "status must be open or resolved")
        with _LOCK:
            c = self.comments(item_id)
            t = self._thread(c, tid)
            if t["status"] != status:
                t["status"] = status
                self._save_comments(item_id, c)
                self.event(item_id, "resolved" if status == "resolved" else "reopened", f"Thread {status}", thread_id=tid)
            return t

    def delete_thread(self, item_id: str, tid: str) -> dict:
        """Undo of a quick reply: remove a thread that is still exactly one owner message nobody has answered.
        Refused (409) once the thread has a second message, any Hermes message (author or ``Hermes:`` body, the same
        test the Desk gate uses), or a job. Returns the removed thread."""
        with _LOCK:
            c = self.comments(item_id)
            t = self._thread(c, tid)
            msgs = t.get("messages") or []
            hermes = any(m.get("author") == "hermes" or str(m.get("body") or "").lstrip().startswith("Hermes:") for m in msgs)
            if hermes or len(msgs) != 1 or msgs[0].get("author") != "owner":
                raise Refused("not_undoable", "Hermes has already answered this, or it has more than one message", 409)
            try:
                for p in self.jobs_dir(item_id).glob("j_*.json"):
                    if (read_json(p, {}) or {}).get("thread_id") == tid:
                        raise Refused("not_undoable", "a request for this thread has already started", 409)
            except OSError:
                pass
            c["threads"] = [x for x in c["threads"] if x.get("id") != tid]
            self._save_comments(item_id, c)
            self.event(item_id, "comment_deleted", "Undid: " + str(msgs[0].get("body") or "")[:100], thread_id=tid)
            return t

    # ---------- jobs ----------
    def jobs_dir(self, item_id: str) -> Path:
        d = self.items_dir / item_id / "jobs"
        d.mkdir(exist_ok=True)
        return d

    def create_job(self, item_id: str, thread_id: str) -> dict:
        self.idir(item_id)
        job = {"id": "j_" + secrets.token_hex(5), "thread_id": thread_id, "status": "queued", "created_at": now_iso(),
               "created_ns": time.time_ns(), "started_at": None, "ended_at": None, "reply": None, "error": None}
        self.save_job(item_id, job)
        return job

    def save_job(self, item_id: str, job: dict) -> None:
        write_json(self.jobs_dir(item_id) / f"{job['id']}.json", job)

    def lease(self, item_id: str, job_id: str):
        """Take the job's lock file (held while the job is alive in some process). Returns an fd or None."""
        fd = os.open(str(self.jobs_dir(item_id) / f".lock-{job_id}"), os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            os.close(fd)
            return None
        return fd

    def _lease_free(self, item_id: str, job_id: str) -> bool:
        p = self.jobs_dir(item_id) / f".lock-{job_id}"
        try:
            fd = os.open(str(p), os.O_RDWR | os.O_NOFOLLOW)
        except OSError:
            return True
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return True
        except OSError:
            return False
        finally:
            os.close(fd)

    def get_job(self, item_id: str, job_id: str, mark: bool = True) -> dict:
        self.idir(item_id)
        if not isinstance(job_id, str) or not JOB_RE.match(job_id):
            raise Refused("not_found", "no such job", 404)
        job = read_json(self.jobs_dir(item_id) / f"{job_id}.json")
        if not isinstance(job, dict):
            raise Refused("not_found", "no such job", 404)
        if mark and job.get("status") in ("queued", "running") and self._lease_free(item_id, job_id):
            with _LOCK:
                job = read_json(self.jobs_dir(item_id) / f"{job_id}.json") or job
                if job.get("status") in ("queued", "running") and self._lease_free(item_id, job_id):
                    job["status"] = "interrupted"
                    job["ended_at"] = now_iso()
                    job["error"] = "The server restarted before this finished. Ask again to retry; nothing was rerun."
                    self.save_job(item_id, job)
        return job

    def list_jobs(self, item_id: str, mark: bool = True) -> list[dict]:
        d = self.jobs_dir(item_id)
        out = []
        for p in sorted(d.glob("j_*.json")):
            try:
                out.append(self.get_job(item_id, p.stem, mark=mark))
            except Refused:
                pass
        out.sort(key=lambda j: (j.get("created_at", ""), j.get("created_ns", 0)))
        return out

    # ---------- thumbs ----------
    def thumb_path(self, item_id: str) -> Path:
        return self.items_dir / item_id / "thumb.png"

    def set_thumb(self, item_id: str, png: bytes, custom: bool) -> dict:
        with _LOCK:
            meta = self.meta(item_id)
            write_atomic(self.thumb_path(item_id), png, 0o644)
            meta["thumb"] = {"version": meta["current_version"], "custom": bool(custom)}
            self._save(meta, touch=False)
            self.event(item_id, "thumbnail", "Thumbnail updated" if custom else "Thumbnail captured")
            return meta

    # ---------- prefs / feedback ----------
    def prefs(self) -> dict:
        p = read_json(self.root / "prefs.json", {}) or {}
        sp = p.get("pinned_spaces")
        return {"pinned_spaces": [x for x in sp if isinstance(x, str)] if isinstance(sp, list) else []}

    def set_prefs(self, body: dict) -> dict:
        sp = body.get("pinned_spaces")
        if not isinstance(sp, list) or len(sp) > 200 or not all(isinstance(x, str) and 0 < len(x) <= 64 for x in sp):
            raise Refused("bad_prefs", "pinned_spaces must be a list of up to 200 short strings")
        with _LOCK:
            write_json(self.root / "prefs.json", {"pinned_spaces": sp})
        return self.prefs()

    def feedback(self, text: str, item_id: str | None) -> None:
        text = clean_text(text, 4000, "text", required=True)
        if item_id:
            self.idir(item_id)
        with _LOCK:
            with open(self.root / "feedback.jsonl", "a", encoding="utf-8") as fh:
                fh.write(json.dumps({"ts": now_iso(), "text": text, "item_id": item_id}, ensure_ascii=False) + "\n")


AFTER_VERSION = None  # set by plugin_api: schedules a debounced thumbnail capture


_stores: dict[str, Store] = {}


def get_store() -> Store:
    root = paths.store_root()
    k = str(root)
    s = _stores.get(k)
    if s is None:
        s = _stores[k] = Store(root)
    return s


def parse_data_url(url: str, max_bytes: int = 2 * 1024 * 1024) -> bytes:
    m = re.match(r"^data:image/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$", url or "")
    if not m:
        raise Refused("bad_image", "data_url must be a base64 png, jpeg or webp data URL")
    if len(m.group(2)) > max_bytes * 4 // 3 + 8:
        raise Refused("too_large", "image is larger than 2 MB", 413)
    try:
        raw = base64.b64decode(m.group(2), validate=False)
    except Exception:  # noqa: BLE001
        raise Refused("bad_image", "image data is not valid base64")
    if len(raw) > max_bytes:
        raise Refused("too_large", "image is larger than 2 MB", 413)
    return raw
