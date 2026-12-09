#!/usr/bin/env python3
"""Contract-faithful MOCK of the artifact-hub API (build-spec.md) + static server for the web app.

    python3 mock_api.py PORT [--static DIR]

Stdlib only, 127.0.0.1 only, no auth, no model calls (comment jobs use a fake runner).
Test-only control routes live under /__mock/ : reset, bump/<id>, signout, signin, nospaces, spaces, slow/<ms>.
"""
import base64
import hashlib
import json
import mimetypes
import os
import re
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_STATIC = os.path.abspath(os.path.join(HERE, "..", "..", "dashboard"))
API = "/api/plugins/artifact-hub"
STATIC = "/dashboard-plugins/artifact-hub/"
LOCK = threading.RLock()
STATE = {}
CTRL = {"signed_out": False, "spaces": True, "slow_ms": 0, "fail": False}
BRIDGE = open(os.path.join(HERE, "mock_bridge.js"), encoding="utf-8").read()
PRELUDE = ("<style>:root{--foreground:#1b1b1a;--muted-foreground:#6b6b66;--accent:#b4532f;--border:#ddd;--card:#fafafa;--background:#fff}"
           "@media(prefers-color-scheme:dark){:root{--foreground:#f1f1ee;--muted-foreground:#a9a9a3;--accent:#e8895f;--border:#333;--card:#1c1c1d;--background:#111}}</style>")


def now(delta_min=0):
    return (datetime.now(timezone.utc) - timedelta(minutes=delta_min)).isoformat().replace("+00:00", "Z")


def fx(name):
    return open(os.path.join(HERE, "fixtures", name), encoding="utf-8").read()


def new_thread_id():
    STATE["seq"] += 1
    return "t%d" % STATE["seq"]


def reset():
    with LOCK:
        STATE.clear()
        STATE.update({"seq": 0, "items": {}, "feedback": [], "uploads": 0})
        def add(id_, title, html, mins, pinned=False, project=None, versions=1):
            vs = [{"n": i + 1, "ts": now(mins + (versions - i) * 30), "by": "agent" if i else "publish", "note": "" if i == 0 else "Edited", "html": html.replace("</body>", "<!--v%d--></body>" % (i + 1))} for i in range(versions)]
            STATE["items"][id_] = {"id": id_, "title": title, "kind": "html", "source_path": "~/projects/demo/%s.html" % id_, "owned": False,
                                   "created_at": now(mins + 600), "updated_at": now(mins), "pinned": pinned, "archived": False, "project": project,
                                   "versions": vs, "threads": [], "jobs": {}, "events": [], "origin": None, "source_status": "ok", "thumb": {"version": None, "custom": False}, "has_thumb": False}
            ev(id_, "published", "Published", 1)
            for v in vs[1:]:
                ev(id_, "version", "New version v%d" % v["n"], v["n"], ts=v["ts"])
        add("nightly-sync-a1b2", "How the nightly sync works", fx("explainer.html"), 18, pinned=True, project="demo", versions=3)
        add("q4-strategy-deck-c3d4", "Q4 strategy deck", fx("deck.html"), 60 * 18, versions=2)
        add("revenue-dashboard-e5f6", "Revenue dashboard", fx("broken.html"), 60 * 50)


def ev(id_, type_, summary, version=None, thread_id=None, ts=None):
    e = {"ts": ts or now(), "type": type_, "summary": summary}
    if version is not None:
        e["version"] = version
    if thread_id:
        e["thread_id"] = thread_id
    STATE["items"][id_]["events"].append(e)


def summary(it, host):
    cur = it["versions"][-1]["n"]
    return {"id": it["id"], "title": it["title"], "updated_at": it["updated_at"], "created_at": it["created_at"], "pinned": it["pinned"], "archived": it["archived"],
            "project": it["project"], "current_version": cur, "open_comments": sum(1 for t in it["threads"] if t["status"] == "open"),
            "thumb_url": ("%s/items/%s/thumb.png" % (API, it["id"])) if it["has_thumb"] else None,
            "viewer_url": "http://%s%sapp/index.html#/a/%s" % (host, STATIC, it["id"]), "source_status": it["source_status"]}


def dsum(it, host):
    """A one-page deliverable for a mock item (the mock has no grouping: every page is its own deliverable)."""
    s = summary(it, host)
    return dict(s, id="d-" + it["id"], cover_id=it["id"], page_count=1, title_auto=True, virtual=True, layout="page", share=None,
                viewer_url="http://%s%sapp/index.html#/d/d-%s" % (host, STATIC, it["id"]), pages=[dict(s, is_cover=True, layout="page", share=None)])


def full(it, host):
    d = summary(it, host)
    d["deliverable"] = {"id": "d-" + it["id"], "title": it["title"], "page_count": 1, "is_cover": True}
    d.update({"source_path": it["source_path"], "owned": it["owned"], "versions": [{k: v[k] for k in ("n", "ts", "by", "note")} for v in it["versions"]], "origin": it["origin"], "thumb": it["thumb"]})
    return d


def run_fake_job(id_, tid, job_id):
    def work():
        time.sleep(0.6)
        with LOCK:
            it = STATE["items"].get(id_)
            if not it:
                return
            j = it["jobs"][job_id]; j["status"] = "running"; j["started_at"] = now()
        time.sleep(3.0)
        with LOCK:
            j["status"] = "done"; j["ended_at"] = now(); j["reply"] = "Done (fake)"
            th = next(t for t in it["threads"] if t["id"] == tid)
            th["messages"].append({"id": "m%d" % (len(th["messages"]) + 1), "author": "hermes", "body": "Done (fake)", "ts": now(), "job_id": job_id})
            ev(id_, "reply", "Hermes replied", thread_id=tid)
    threading.Thread(target=work, daemon=True).start()


def start_job(it, tid):
    job_id = "j%d" % (len(it["jobs"]) + 1)
    it["jobs"][job_id] = {"id": job_id, "thread_id": tid, "status": "queued", "started_at": None, "ended_at": None, "reply": None, "error": None}
    run_fake_job(it["id"], tid, job_id)
    return it["jobs"][job_id]


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "mock"

    def log_message(self, *a):
        pass

    def send(self, code, body=b"", ctype="application/json", headers=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
        elif isinstance(body, str):
            body = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def err(self, code, error, detail=""):
        self.send(code, {"error": error, "detail": detail})

    def body_cached(self):
        if not hasattr(self, "_b"): self._b = self.body()
        return self._b

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if not n:
            return {}
        try:
            return json.loads(self.rfile.read(n))
        except Exception:
            return {}

    def do_GET(self): self.route("GET")
    def do_POST(self): self.route("POST")
    def do_PATCH(self): self.route("PATCH")
    def do_PUT(self): self.route("PUT")
    def do_HEAD(self): self.route("GET")

    def route(self, method):
        u = urlparse(self.path)
        path, q = unquote(u.path), {k: v[0] for k, v in parse_qs(u.query).items()}
        host = self.headers.get("Host", "127.0.0.1")
        try:
            if path.startswith("/__mock/"):
                return self.control(path[8:], q)
            if path == "/login":
                return self.send(200, "<!doctype html><title>Login</title><h1>Mock login</h1><p>next=%s</p>" % q.get("next", ""), "text/html")
            if path.startswith(STATIC):
                return self.static(path[len(STATIC):])
            if path.startswith("/api/plugins/hermes-spaces/"):
                if CTRL["signed_out"]:
                    return self.send(401, {"error": "unauthenticated"})
                if path.endswith("/spaces") and CTRL["spaces"]:
                    return self.send(200, {"spaces": [
                        {"id": "sample-space", "title": "Sample Space", "icon": "brain", "status": "All systems normal", "headline": "All checks passed", "artifact_updated_at": now(35), "data_updated_at": now(35)},
                        {"id": "demo-checkins", "title": "Demo check-ins", "icon": "leaf", "status": "Needs a look", "headline": "Two reviews are overdue", "artifact_updated_at": now(60 * 30), "data_updated_at": now(60 * 30)}]})
                return self.err(404, "not_found")
            if path.startswith(API + "/"):
                if CTRL["signed_out"]:
                    return self.send(401, {"error": "unauthenticated", "login_url": "/login"})
                if CTRL["slow_ms"]:
                    time.sleep(CTRL["slow_ms"] / 1000)
                if CTRL["fail"]:
                    return self.err(500, "server_error", "Simulated failure")
                with LOCK:
                    return self.api(method, path[len(API):], q, host)
            self.err(404, "not_found")
        except BrokenPipeError:
            pass
        except Exception as e:  # pragma: no cover
            import traceback; traceback.print_exc()
            self.err(500, "server_error", str(e))

    def control(self, what, q):
        parts = what.split("/")
        if parts[0] == "reset":
            reset(); CTRL.update({"signed_out": False, "spaces": True, "slow_ms": 0, "fail": False})
        elif parts[0] == "signout": CTRL["signed_out"] = True
        elif parts[0] == "signin": CTRL["signed_out"] = False
        elif parts[0] == "nospaces": CTRL["spaces"] = False
        elif parts[0] == "slow": CTRL["slow_ms"] = int(parts[1])
        elif parts[0] == "fail": CTRL["fail"] = parts[1] == "1"
        elif parts[0] == "empty":
            with LOCK: STATE["items"].clear()
        elif parts[0] == "bump":
            with LOCK:
                it = STATE["items"][parts[1]]; n = it["versions"][-1]["n"] + 1
                html = it["versions"][-1]["html"].replace("</body>", "<!--v%d--></body>" % n)
                html = html.replace("<body", '<body data-v="%d"' % n, 1) if q.get("title") is None else html
                it["versions"].append({"n": n, "ts": now(), "by": "agent", "note": "Edited", "html": html}); it["updated_at"] = now(); ev(parts[1], "version", "New version v%d" % n, n)
        elif parts[0] == "missing":
            with LOCK: STATE["items"][parts[1]]["source_status"] = "missing"
        self.send(200, {"ok": True})

    def static(self, rel):
        root = os.environ.get("MOCK_STATIC", DEFAULT_STATIC)
        target = os.path.realpath(os.path.join(root, rel))
        if not target.startswith(os.path.realpath(root) + os.sep) or not os.path.isfile(target):
            return self.send(404, {"error": "not_found"})
        ext = os.path.splitext(target)[1].lower()
        types = {".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".html": "text/html", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png"}
        self.send(200, open(target, "rb").read(), types.get(ext) or mimetypes.guess_type(target)[0] or "application/octet-stream")

    # ---- API ----
    def api(self, method, p, q, host):
        items = STATE["items"]
        if p == "/health": return self.send(200, {"ok": True, "version": "mock", "root": "/tmp/mock"})
        if p == "/items" and method == "GET":
            out = [summary(i, host) for i in items.values() if bool(i["archived"]) == (q.get("archived") == "1")]
            if q.get("q"): out = [i for i in out if q["q"].lower() in i["title"].lower()]
            if q.get("project"): out = [i for i in out if i["project"] == q["project"]]
            out.sort(key=lambda i: i["updated_at"], reverse=True)
            return self.send(200, {"items": out})
        if p == "/deliverables" and method == "GET":
            out = [dsum(i, host) for i in items.values() if bool(i["archived"]) == (q.get("archived") == "1")]
            if q.get("q"): out = [d for d in out if q["q"].lower() in d["title"].lower()]
            out.sort(key=lambda d: d["updated_at"], reverse=True); out.sort(key=lambda d: not d["pinned"])
            return self.send(200, {"deliverables": out})
        md = re.match(r"^/deliverables/d-([^/]+)$", p)
        if md:
            it = items.get(md.group(1))
            if not it: return self.err(404, "not_found", "no such deliverable")
            if method == "PATCH":
                for k in ("pinned", "archived", "project"):
                    if k in self.body_cached(): it[k] = self.body_cached()[k]
                if "title" in self.body_cached(): it["title"] = self.body_cached()["title"]
            return self.send(200, dsum(it, host))
        if p == "/projects": return self.send(200, {"projects": ["artifact-hub", "demo", "hermes-site", "notes"]})
        if p == "/prefs":
            if method == "PUT": STATE["prefs"] = self.body()
            return self.send(200, STATE.get("prefs", {"pinned_spaces": []}))
        if p == "/feedback" and method == "POST":
            STATE["feedback"].append(self.body()); return self.send(200, {"ok": True})
        m = re.match(r"^/items/([^/]+)(/.*)?$", p)
        if not m: return self.err(404, "not_found")
        id_, sub = m.group(1), m.group(2) or ""
        it = items.get(id_)
        if not it: return self.err(404, "not_found", "No such artifact")
        cur = it["versions"][-1]
        b = self.body() if method in ("POST", "PATCH", "PUT") else {}
        if sub == "" and method == "GET": return self.send(200, full(it, host))
        if sub == "" and method == "PATCH":
            for k in ("title", "pinned", "archived", "project"):
                if k in b:
                    if k == "title" and b[k] != it["title"]: ev(id_, "renamed", "Renamed to “%s”" % b[k])
                    if k == "pinned": ev(id_, "pinned", "Pinned" if b[k] else "Unpinned")
                    if k == "archived": ev(id_, "archived", "Archived" if b[k] else "Restored from archive")
                    if k == "project": ev(id_, "moved", "Moved to %s" % (b[k] or "no project"))
                    it[k] = b[k]
            return self.send(200, full(it, host))
        if sub == "/poll":
            return self.send(200, {"current_version": cur["n"], "updated_at": it["updated_at"], "open_comments": sum(1 for t in it["threads"] if t["status"] == "open"),
                                   "jobs": [{"id": j["id"], "thread_id": j["thread_id"], "status": j["status"]} for j in it["jobs"].values() if j["status"] in ("queued", "running")]})
        if sub == "/render":
            v = int(q["v"]) if q.get("v", "").isdigit() else cur["n"]
            snap = next((x for x in it["versions"] if x["n"] == v), None)
            if not snap: return self.err(404, "not_found", "No such version")
            html = snap["html"]
            html = re.sub(r"(<head[^>]*>)", lambda mm: mm.group(1) + PRELUDE, html, count=1, flags=re.I) if re.search(r"<head", html, re.I) else PRELUDE + html
            idx = html.lower().rfind("</body>")
            html = (html[:idx] + "<script>" + BRIDGE + "</script>" + html[idx:]) if idx >= 0 else html + "<script>" + BRIDGE + "</script>"
            return self.send(200, html, "text/html; charset=utf-8", {
                "Content-Security-Policy": "sandbox allow-scripts allow-popups allow-modals allow-forms allow-downloads",
                "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer"})
        if sub == "/duplicate" and method == "POST":
            nid = "copy-of-%s-%04d" % (re.sub(r"[^a-z0-9]+", "-", it["title"].lower())[:16], len(items))
            items[nid] = json.loads(json.dumps(it)); n = items[nid]
            n.update({"id": nid, "title": b.get("title") or it["title"] + " copy", "owned": True, "source_path": None, "threads": [], "jobs": {}, "events": [], "updated_at": now(), "pinned": False})
            n["versions"] = [{"n": 1, "ts": now(), "by": "duplicate", "note": "", "html": cur["html"]}]
            ev(nid, "published", "Duplicated from “%s”" % it["title"], 1); ev(id_, "duplicated", "Duplicated as “%s”" % n["title"])
            return self.send(201, full(n, host))
        if sub == "/restore" and method == "POST":
            v = next((x for x in it["versions"] if x["n"] == b.get("version")), None)
            if not v: return self.err(404, "not_found", "No such version")
            n = cur["n"] + 1
            it["versions"].append({"n": n, "ts": now(), "by": "restore", "note": "Restored v%d" % v["n"], "html": v["html"]}); it["updated_at"] = now()
            ev(id_, "restored", "Restored v%d as v%d" % (v["n"], n), n)
            return self.send(200, full(it, host))
        if sub == "/activity":
            evs = sorted(it["events"], key=lambda e: e["ts"], reverse=True)[: int(q.get("limit", 100))]
            return self.send(200, {"events": evs})
        if sub == "/comments" and method == "GET": return self.send(200, {"threads": it["threads"]})
        if sub == "/comments" and method == "POST":
            if not (b.get("body") or "").strip(): return self.err(400, "bad_request", "Empty comment")
            t = {"id": new_thread_id(), "anchor": b.get("anchor"), "status": "open", "created_at": now(), "messages": [{"id": "m1", "author": "owner", "body": b["body"], "ts": now()}]}
            it["threads"].append(t); ev(id_, "comment", "You commented", thread_id=t["id"])
            job = start_job(it, t["id"]) if b.get("send_to_agent") else None
            return self.send(201, {"thread": t, "job": job})
        m2 = re.match(r"^/comments/([^/]+)(/reply)?$", sub)
        if m2:
            t = next((x for x in it["threads"] if x["id"] == m2.group(1)), None)
            if not t: return self.err(404, "not_found", "No such thread")
            if m2.group(2) and method == "POST":
                t["messages"].append({"id": "m%d" % (len(t["messages"]) + 1), "author": "owner", "body": b.get("body", ""), "ts": now()}); ev(id_, "comment", "You replied", thread_id=t["id"])
                job = start_job(it, t["id"]) if b.get("send_to_agent") else None
                return self.send(200, {"thread": t, "job": job})
            if method == "PATCH":
                t["status"] = b.get("status", t["status"]); ev(id_, "resolved" if t["status"] == "resolved" else "reopened", "Thread " + t["status"], thread_id=t["id"])
                return self.send(200, {"thread": t})
        m3 = re.match(r"^/jobs/([^/]+)$", sub)
        if m3:
            j = it["jobs"].get(m3.group(1))
            return self.send(200, j) if j else self.err(404, "not_found")
        if sub == "/export":
            fmt = q.get("fmt", "html"); name = re.sub(r"[^a-z0-9]+", "-", it["title"].lower()).strip("-")
            data, ct = {"html": (cur["html"].encode(), "text/html"), "pdf": (b"%PDF-1.4\n%mock\n", "application/pdf"), "png": (base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="), "image/png")}[fmt]
            return self.send(200, data, ct, {"Content-Disposition": 'attachment; filename="%s.%s"' % (name, fmt)})
        if sub == "/thumb.png":
            if not it["has_thumb"]: return self.err(404, "not_found")
            return self.send(200, base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="), "image/png")
        if sub == "/thumbnail" and method == "POST":
            it["has_thumb"] = True; it["thumb"] = {"version": cur["n"], "custom": "data_url" in b}; ev(id_, "thumbnail", "Thumbnail updated")
            return self.send(200, {"thumb_url": "%s/items/%s/thumb.png" % (API, id_)})
        if sub == "/manifest.json":
            return self.send(200, {"name": it["title"], "short_name": it["title"][:12], "start_url": summary(it, host)["viewer_url"], "display": "standalone", "icons": []}, "application/manifest+json")
        return self.err(404, "not_found")


def main():
    port = int(sys.argv[1])
    if "--static" in sys.argv:
        os.environ["MOCK_STATIC"] = os.path.abspath(sys.argv[sys.argv.index("--static") + 1])
    reset()
    srv = ThreadingHTTPServer(("127.0.0.1", port), H)
    srv.daemon_threads = True
    print("mock api on http://127.0.0.1:%d%sapp/index.html" % (port, STATIC), flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
