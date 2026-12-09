"""Deliverables: one Artifacts-page entry per thing the user asked for, with its HTML pages grouped inside.

A deliverable sits ABOVE the page items; pages keep their ids, versions, comments, comment jobs and share links.
Layout: ``<root>/deliverables/<did>.json`` (atomic write, the store's process lock). A store that has no deliverable
data reads as one deliverable per page ("virtual": id ``d-<page id>``, nothing is written until it is changed), so
old stores need no migration to be read.

Record: {id, title, title_auto, pages:[item ids, in order], cover, cover_explicit, project, created_at, updated_at,
         pinned, archived, origin:{session_id,...}|None, group_key}
``title_auto``: the title is the cover page's own title (or the folder name when the page has none), read live.
"""

from __future__ import annotations

import os
import re
from datetime import datetime, timezone
from pathlib import Path

from . import paths
from .paths import Refused

DID_RE = re.compile(r"^d-[a-z0-9][a-z0-9-]{0,40}-[a-z2-7]{4}$")
COVER_WORDS = re.compile(r"deck|index|walkthrough|cover|main", re.I)
GROUP_WINDOW_S = 24 * 3600
GENERIC_FOLDERS = {"work", "src", "tmp", "html", "dist", "build", "out", "output", "public", "pages", "files", "deck", "routes"}


def _st():
    from . import store
    return store


def group_key(real, projects_root=None) -> str:
    """The folder two pages must share to group implicitly: for ``~/projects/<project>/...`` the project plus the
    next two folder names ("acme/board/walkthrough-src"); anywhere else, the parent folder."""
    p = Path(real)
    base = Path(projects_root) if projects_root else Path.home() / "projects"
    try:
        rel = p.relative_to(base)
    except ValueError:
        return str(p.parent)
    dirs = rel.parts[:-1]
    return "/".join(dirs[:3]) if dirs else str(base)


def _stem(meta: dict) -> str:
    sp = meta.get("source_path")
    return Path(sp).stem if sp else str(meta.get("title") or "")


def is_cover_name(meta: dict) -> bool:
    return bool(COVER_WORDS.search(_stem(meta)))


def auto_title(meta: dict) -> str:
    """The page's own title; the folder name when the page only has its filename for a title."""
    t = str(meta.get("title") or "").strip()
    sp = meta.get("source_path")
    if sp and (not t or t == Path(sp).stem):
        folder = Path(sp).parent.name
        if folder and folder.lower() not in GENERIC_FOLDERS:
            return folder
    return t or "Artifact"


def _age_s(iso: str) -> float:
    try:
        d = datetime.fromisoformat(iso)
        if d.tzinfo is None:
            d = d.replace(tzinfo=timezone.utc)
        return (datetime.now(timezone.utc) - d).total_seconds()
    except (TypeError, ValueError):
        return 1e12


def _sid(origin) -> str | None:
    s = (origin or {}).get("session_id") if isinstance(origin, dict) else None
    return str(s) if s else None


class DeliverableMixin:
    """Mixed into ``store.Store``; every method here holds the store lock when it writes."""

    # ---------- storage ----------
    @property
    def deliv_dir(self) -> Path:
        return self.root / "deliverables"

    def _dpath(self, did: str) -> Path:
        return self.deliv_dir / f"{did}.json"

    def _read_records(self) -> list[dict]:
        st, out = _st(), []
        try:
            names = sorted(os.listdir(self.deliv_dir))
        except OSError:
            return out
        for n in names:
            if n.endswith(".json") and DID_RE.match(n[:-5]):
                r = st.read_json(self.deliv_dir / n)
                if isinstance(r, dict) and r.get("id") == n[:-5] and isinstance(r.get("pages"), list):
                    out.append(r)
        return out

    def _put(self, rec: dict, touch: bool = True) -> dict:
        st = _st()
        rec = {k: v for k, v in rec.items() if k != "virtual"}
        if touch:
            rec["updated_at"] = st.now_iso()
        st.write_json(self._dpath(rec["id"]), rec)
        rec["virtual"] = False
        return rec

    def _drop(self, did: str) -> None:
        try:
            self._dpath(did).unlink()
        except OSError:
            pass

    def _virtual(self, m: dict) -> dict:
        return {"id": "d-" + m["id"], "title": m.get("title") or "Artifact", "title_auto": True, "pages": [m["id"]],
                "cover": m["id"], "cover_explicit": False, "project": m.get("project"), "created_at": m.get("created_at"),
                "updated_at": m.get("updated_at"), "pinned": bool(m.get("pinned")), "archived": bool(m.get("archived")),
                "origin": m.get("origin"), "group_key": None, "virtual": True}

    def _effective(self):
        """-> (records oldest first, page id -> deliverable id, metas by id). Pages that belong to no stored deliverable
        come back as virtual one-page deliverables; stored pages that no longer exist are dropped."""
        metas = {m["id"]: m for m in self.all_meta()}
        recs, owner = [], {}
        for r in sorted(self._read_records(), key=lambda r: (str(r.get("created_at") or ""), r["id"])):
            pages = []
            for pid in r["pages"]:
                if isinstance(pid, str) and pid in metas and pid not in owner and pid not in pages:
                    pages.append(pid)
            if not pages:
                continue
            r = dict(r, pages=pages, virtual=False)
            if r.get("cover") not in pages:
                r["cover"] = pages[0]
            for pid in pages:
                owner[pid] = r["id"]
            recs.append(r)
        for pid in sorted(metas):
            if pid not in owner:
                v = self._virtual(metas[pid])
                recs.append(v)
                owner[pid] = v["id"]
        return recs, owner, metas

    def deliverable_rec(self, did):
        if not isinstance(did, str) or not DID_RE.match(did):
            raise Refused("not_found", "no such deliverable", 404)
        recs, _o, metas = self._effective()
        for r in recs:
            if r["id"] == did:
                return r, metas
        raise Refused("not_found", "no such deliverable", 404)

    def deliverable_of(self, item_id: str) -> dict:
        recs, owner, metas = self._effective()
        did = owner.get(item_id)
        if not did:
            raise Refused("not_found", "no such artifact", 404)
        return next(r for r in recs if r["id"] == did)

    # ---------- derived fields ----------
    def _eff_title(self, r: dict, metas: dict) -> str:
        if r.get("title_auto", True):
            return auto_title(metas[r["cover"]])
        return str(r.get("title") or auto_title(metas[r["cover"]]))

    def _vis_pages(self, r: dict, metas: dict) -> list[str]:
        """Pages the switcher shows: archived pages stay out of sight unless every page is archived or the deliverable is."""
        if r.get("archived"):
            return list(r["pages"])
        live = [p for p in r["pages"] if not metas[p].get("archived")]
        return live or list(r["pages"])

    def _ordered(self, r: dict, metas: dict) -> list[str]:
        vis = self._vis_pages(r, metas)
        cover = r["cover"] if r["cover"] in vis else vis[0]
        return [cover] + [p for p in vis if p != cover]

    def _page_row(self, meta: dict, cover: str) -> dict:
        s = self.summary(meta)
        row = {k: s[k] for k in ("id", "title", "updated_at", "layout", "archived", "open_comments", "thumb_url", "viewer_url",
                                 "current_version", "source_status", "share", "pinned")}
        row["is_cover"] = meta["id"] == cover
        return row

    def deliverable_summary(self, r: dict, metas: dict, q: str = "") -> dict:
        order = self._ordered(r, metas)
        cover = order[0]
        rows = [self._page_row(metas[p], cover) for p in order]
        out = {
            "id": r["id"], "title": self._eff_title(r, metas), "title_auto": bool(r.get("title_auto", True)),
            "page_count": len(rows), "cover_id": cover, "thumb_url": rows[0]["thumb_url"], "layout": rows[0]["layout"],
            "current_version": rows[0]["current_version"], "pinned": bool(r.get("pinned")), "archived": bool(r.get("archived")),
            "project": r.get("project"), "created_at": r.get("created_at"),
            "updated_at": max([str(r.get("updated_at") or "")] + [x["updated_at"] for x in rows]),
            "open_comments": sum(x["open_comments"] for x in rows), "viewer_url": paths.deliverable_url(r["id"]),
            "cover_url": rows[0]["viewer_url"], "share": rows[0]["share"], "virtual": bool(r.get("virtual")), "pages": rows,
        }
        ql = (q or "").strip().lower()
        if ql:
            out["matched_pages"] = [{"id": x["id"], "title": x["title"]} for x in rows if ql in (x["title"] or "").lower()]
        return out

    def get_deliverable(self, did: str) -> dict:
        r, metas = self.deliverable_rec(did)
        return self.deliverable_summary(r, metas)

    def deliverable_ref(self, item_id: str) -> dict:
        """The small block an item carries: which deliverable it is in and how its siblings are listed."""
        recs, owner, metas = self._effective()
        r = next(x for x in recs if x["id"] == owner[item_id])
        order = self._ordered(r, metas)
        return {"id": r["id"], "title": self._eff_title(r, metas), "page_count": len(order), "is_cover": r["cover"] == item_id,
                "viewer_url": paths.deliverable_url(r["id"])}

    def list_deliverables(self, q: str = "", archived: bool = False, project: str | None = None) -> list[dict]:
        recs, _o, metas = self._effective()
        ql = (q or "").strip().lower()
        out = []
        for r in recs:
            if bool(r.get("archived")) != bool(archived):
                continue
            if project and r.get("project") != project and not any(metas[p].get("project") == project for p in r["pages"]):
                continue
            if ql:
                title = self._eff_title(r, metas).lower()
                if ql not in title and ql not in str(r.get("project") or "").lower() \
                        and not any(ql in str(metas[p].get("title") or "").lower() for p in r["pages"]):
                    continue
            out.append(self.deliverable_summary(r, metas, ql))
        out.sort(key=lambda s: (s["updated_at"], str(s["created_at"] or "")), reverse=True)
        out.sort(key=lambda s: not s["pinned"])  # stable: pinned first, newest first inside each half
        return out

    def item_ids_with_deliverable(self) -> dict:
        _r, owner, _m = self._effective()
        return owner

    # ---------- creating ----------
    def _rec_key(self, r: dict, metas: dict) -> str | None:
        if r.get("group_key"):
            return r["group_key"]
        sp = metas[r["cover"]].get("source_path")
        return group_key(sp) if sp else None

    def _new_rec(self, title: str | None, meta: dict, key: str | None, explicit_cover: bool) -> dict:
        st = _st()
        auto = not title
        t = title or auto_title(meta)
        did = "d-" + st.new_id(t, lambda i: (self.items_dir / i).exists() or self._dpath("d-" + i).exists())
        ts = st.now_iso()
        return {"id": did, "title": t, "title_auto": auto, "pages": [meta["id"]], "cover": meta["id"], "cover_explicit": bool(explicit_cover),
                "project": meta.get("project"), "created_at": ts, "updated_at": ts, "pinned": False, "archived": False,
                "origin": meta.get("origin") or None, "group_key": key, "virtual": False}

    def place_new_page(self, meta: dict, real, deliverable=None, cover=None) -> dict:
        """Put a page that was just published into a deliverable (call with the store lock held, meta already saved).
        Explicit ``deliverable`` (an id, or a title reused only within the same origin session) wins; without it the page
        joins the newest deliverable created by the same non-null session, in the same folder group, under 24 h old."""
        st = _st()
        recs, _o, metas = self._effective()
        own = "d-" + meta["id"]
        recs = [r for r in recs if r["id"] != own]
        sid = _sid(meta.get("origin"))
        key = group_key(real)
        want_cover = cover is True
        target, new_title = None, None
        if deliverable not in (None, ""):
            d = st.clean_text(deliverable, st.MAX_TITLE, "deliverable")
            if DID_RE.match(d):
                target = next((r for r in recs if r["id"] == d), None)
            if target is None:
                same = [r for r in recs if not r.get("archived") and _sid(r.get("origin")) == sid
                        and self._eff_title(r, metas).strip().lower() == d.lower()]
                target = max(same, key=lambda r: str(r.get("created_at") or ""), default=None)
                new_title = d
        elif sid:
            same = [r for r in recs if _sid(r.get("origin")) == sid and not r.get("archived")
                    and _age_s(str(r.get("created_at"))) < GROUP_WINDOW_S and self._rec_key(r, metas) == key]
            target = max(same, key=lambda r: str(r.get("created_at") or ""), default=None)
        if target is None:
            return self._put(self._new_rec(new_title, meta, key, want_cover))
        metas = dict(metas, **{meta["id"]: meta})
        target = dict(target)
        target["pages"] = list(target["pages"]) + [meta["id"]]
        if want_cover:
            target["cover"], target["cover_explicit"] = meta["id"], True
        elif not target.get("cover_explicit") and is_cover_name(meta) and not is_cover_name(metas[target["cover"]]):
            target["cover"] = meta["id"]
        if not target.get("group_key"):
            target["group_key"] = self._rec_key(target, metas)
        target = self._put(target)
        self.event(meta["id"], "moved", "Added to " + self._eff_title(target, metas)[:120])
        return target

    # ---------- editing ----------
    def _mirror_to_item(self, rec: dict, keys) -> None:
        """A one-page deliverable and its page share pin / archive / project, so the old item endpoints agree."""
        if len(rec["pages"]) != 1:
            return
        body = {k: rec.get(k) for k in keys}
        try:
            self.patch(rec["pages"][0], body, mirror=False)
        except Refused:
            pass

    def mirror_from_item(self, item_id: str, keys) -> None:
        """Called by ``patch`` after an item changed pin / archive / project."""
        recs, owner, metas = self._effective()
        r = next((x for x in recs if x["id"] == owner.get(item_id)), None)
        if not r or r.get("virtual") or len(r["pages"]) != 1:
            return
        m = metas[item_id]
        changed = False
        for k in keys:
            v = bool(m.get(k)) if k in ("pinned", "archived") else m.get(k)
            if r.get(k) != v:
                r[k] = v
                changed = True
        if changed:
            self._put(r)

    def patch_deliverable(self, did: str, body: dict) -> dict:
        st = _st()
        if not isinstance(body, dict):
            raise Refused("bad_request", "send a JSON object")
        with st._LOCK:
            r, metas = self.deliverable_rec(did)
            r = dict(r)
            mirror = []
            if "title" in body:
                t = st.clean_text(body["title"], st.MAX_TITLE, "title", required=True)
                if t != self._eff_title(r, metas):
                    self.event(r["cover"], "renamed", f"Deliverable renamed to {t}")
                    r["title"], r["title_auto"] = t, False
            if "pinned" in body:
                v = bool(body["pinned"])
                if v != bool(r.get("pinned")):
                    r["pinned"] = v
                    self.event(r["cover"], "pinned", "Deliverable pinned" if v else "Deliverable unpinned")
                mirror.append("pinned")
            if "archived" in body:
                v = bool(body["archived"])
                if v != bool(r.get("archived")):
                    r["archived"] = v
                    self.event(r["cover"], "archived", "Deliverable archived" if v else "Deliverable restored from archive")
                mirror.append("archived")
            if "project" in body:
                r["project"] = self._clean_project(body["project"])
                mirror.append("project")
            if "pages" in body:
                want = body["pages"]
                if not isinstance(want, list) or not all(isinstance(x, str) and x in r["pages"] for x in want):
                    raise Refused("bad_pages", "pages must list page ids that belong to this deliverable")
                first = list(dict.fromkeys(want))
                r["pages"] = first + [p for p in r["pages"] if p not in first]
            if "cover" in body:
                if body["cover"] not in r["pages"]:
                    raise Refused("bad_cover", "the cover must be one of the deliverable's pages")
                r["cover"], r["cover_explicit"] = body["cover"], True
            r = self._put(r)
            if mirror:
                self._mirror_to_item(r, mirror)
            return self.get_deliverable(did)

    def _leave(self, src: dict, item_id: str) -> None:
        """Take a page out of its deliverable (lock held): drop the deliverable when it is empty, keep its cover valid."""
        pages = [p for p in src["pages"] if p != item_id]
        if not pages:
            self._drop(src["id"])
            return
        src = dict(src, pages=pages)
        if src["cover"] == item_id:
            src["cover"], src["cover_explicit"] = pages[0], False
        self._put(src)

    def move_page(self, item_id: str, to: str | None) -> dict:
        """Move a page into deliverable ``to``; ``to=None`` splits it out into a deliverable of its own."""
        st = _st()
        self.idir(item_id)
        with st._LOCK:
            recs, owner, metas = self._effective()
            by_id = {r["id"]: r for r in recs}
            src = by_id[owner[item_id]]
            meta = metas[item_id]
            if to is None:
                if len(src["pages"]) == 1:
                    return self.get_deliverable(src["id"])
                self._leave(src, item_id)
                new = self._new_rec(None, meta, group_key(meta["source_path"]) if meta.get("source_path") else None, False)
                new["pinned"], new["archived"] = bool(meta.get("pinned")), bool(meta.get("archived"))
                new = self._put(new)
                self.event(item_id, "moved", "Split out into its own deliverable")
                return self.get_deliverable(new["id"])
            if not isinstance(to, str) or to not in by_id:
                raise Refused("not_found", "no such deliverable", 404)
            if to == src["id"]:
                return self.get_deliverable(to)
            tgt = dict(by_id[to])
            self._leave(src, item_id)
            tgt["pages"] = list(tgt["pages"]) + [item_id]
            tgt = self._put(tgt)
            self.event(item_id, "moved", "Moved into " + self._eff_title(tgt, metas)[:120])
            return self.get_deliverable(tgt["id"])

    def merge_deliverables(self, src_id: str, into_id: str) -> dict:
        st = _st()
        if src_id == into_id:
            raise Refused("bad_request", "pick a different deliverable to merge into")
        with st._LOCK:
            src, metas = self.deliverable_rec(src_id)
            tgt, _m = self.deliverable_rec(into_id)
            tgt = dict(tgt)
            tgt["pages"] = list(tgt["pages"]) + [p for p in src["pages"] if p not in tgt["pages"]]
            tgt = self._put(tgt)
            self._drop(src_id)
            for p in src["pages"]:
                self.event(p, "moved", "Merged into " + self._eff_title(tgt, metas)[:120])
            return self.get_deliverable(into_id)

    def create_deliverable(self, pages: list, title: str | None = None, cover: str | None = None, project: str | None = None,
                           pinned: bool = False, archived: bool = False, origin: dict | None = None, key: str | None = None,
                           created_at: str | None = None, updated_at: str | None = None) -> dict:
        """Write a deliverable holding ``pages`` (taken out of whatever deliverable they were in). Used by the migration."""
        st = _st()
        if not pages or not all(isinstance(p, str) for p in pages):
            raise Refused("bad_pages", "a deliverable needs at least one page")
        with st._LOCK:
            recs, owner, metas = self._effective()
            by_id = {r["id"]: r for r in recs}
            pages = list(dict.fromkeys(pages))
            for p in pages:
                if p not in metas:
                    raise Refused("not_found", f"no such artifact {p}", 404)
            if cover is not None and cover not in pages:
                raise Refused("bad_cover", "the cover must be one of the pages")
            for p in pages:
                src = by_id[owner[p]]
                if not src.get("virtual"):
                    self._leave(src, p)
                    by_id = {r["id"]: r for r in self._effective()[0]}
            first = metas[cover or pages[0]]
            rec = self._new_rec(title, first, key, cover is not None)
            rec.update(pages=pages, cover=first["id"], project=project if project is not None else first.get("project"),
                       pinned=bool(pinned), archived=bool(archived), origin=origin if origin is not None else (first.get("origin") or None))
            if created_at:
                rec["created_at"] = created_at
            rec = self._put(rec, touch=updated_at is None)
            if updated_at:
                rec["updated_at"] = updated_at
                rec = self._put(rec, touch=False)
            return rec

    def materialize_all(self) -> int:
        """Write every virtual deliverable (the migration uses this); returns how many were written."""
        st = _st()
        n = 0
        with st._LOCK:
            recs, _o, _m = self._effective()
            for r in recs:
                if r.get("virtual"):
                    self._put(r, touch=False)
                    n += 1
        return n
