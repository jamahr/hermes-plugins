"""artifact-hub backend tests: stdlib unittest, temp root, no network, no model calls.

    PYTHONPATH=<hermes-agent checkout> python3 -m unittest discover -s tests -v
"""
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
PLUGIN = HERE.parent
FIX = HERE / "fixtures"


def _load(name, path, pkg=False):
    if name in sys.modules:
        return sys.modules[name]
    spec = importlib.util.spec_from_file_location(name, path, **({"submodule_search_locations": [str(Path(path).parent)]} if pkg else {}))
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


api = _load("ah_test_plugin_api", PLUGIN / "dashboard" / "plugin_api.py")
from artifact_hub_core import export, jobs, paths, render, store as storemod  # noqa: E402
from artifact_hub_core.paths import Refused  # noqa: E402

plug = _load("ah_test_plugin_init", PLUGIN / "__init__.py")

from fastapi import FastAPI  # noqa: E402
from starlette.testclient import TestClient  # noqa: E402

_app = FastAPI()
_app.include_router(api.router, prefix="/api/plugins/artifact-hub")
API = "/api/plugins/artifact-hub"

HTML = "<!doctype html><html><head><title>T One</title></head><body><h1 id='h'>Hello</h1></body></html>"


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ah-test-", dir=os.environ.get("TMPDIR")))
        self.home = self.tmp / "home"
        self.src = self.tmp / "src"
        self.home.mkdir()
        self.src.mkdir()
        self.saved = dict(os.environ)
        os.environ.update(HERMES_HOME=str(self.home), ARTIFACT_HUB_ROOT=str(self.home / "artifact-hub"),
                          ARTIFACT_HUB_ALLOWED_ROOTS=str(self.src), ARTIFACT_HUB_NO_THUMBS="1",
                          ARTIFACT_HUB_PUBLIC_BASE="https://example.test")
        paths.SETTINGS_OVERRIDE = {}
        jobs.set_runner(jobs.fake_runner)
        self.s = storemod.get_store()
        self.client = TestClient(_app, headers={"content-type": "application/json"})  # every write route demands JSON (415 otherwise)

    def tearDown(self):
        jobs.wait_idle(5)
        jobs.set_runner(None)
        paths.SETTINGS_OVERRIDE = None
        os.environ.clear()
        os.environ.update(self.saved)
        shutil.rmtree(self.tmp, ignore_errors=True)

    def write(self, name, text=HTML, sub=None):
        d = self.src / sub if sub else self.src
        d.mkdir(parents=True, exist_ok=True)
        p = d / name
        p.write_text(text, encoding="utf-8")
        return p

    def publish(self, name="a.html", text=HTML, **kw):
        p = self.write(name, text)
        meta, created = self.s.publish(str(p), **kw)
        return p, meta, created

    def bump(self, p, text):
        """Rewrite a source file so its mtime/size differ for sure."""
        p.write_text(text, encoding="utf-8")
        st = p.stat()
        os.utime(p, ns=(st.st_atime_ns, st.st_mtime_ns + 2_000_000_000))


class TestIds(Base):
    def test_slug_and_id_shape(self):
        self.assertEqual(storemod.slugify("Q4 Roadmap: Deck!"), "q4-roadmap-deck")
        self.assertEqual(storemod.slugify("???"), "artifact")
        long = storemod.slugify("x" * 80)
        self.assertLessEqual(len(long), 32)
        i = storemod.new_id("Q4 Roadmap Deck")
        self.assertRegex(i, r"^q4-roadmap-deck-[a-z2-7]{4}$")
        self.assertTrue(storemod.ID_RE.match(storemod.new_id("x" * 80)))

    def test_id_collision_retries(self):
        seen = []
        def exists(c):
            seen.append(c)
            return len(seen) < 3
        storemod.new_id("a", exists)
        self.assertEqual(len(seen), 3)


class TestPublish(Base):
    def test_idempotent_same_path_same_id(self):
        p, m1, c1 = self.publish()
        m2, c2 = self.s.publish(str(p))
        self.assertTrue(c1)
        self.assertFalse(c2)
        self.assertEqual(m1["id"], m2["id"])
        self.assertEqual(m2["current_version"], 1)
        self.assertEqual(len(self.s.all_meta()), 1)
        self.assertEqual(m1["title"], "T One")

    def test_title_fallbacks(self):
        _, m, _ = self.publish("b.html", "<h1>Heading <b>Two</b></h1>")
        self.assertEqual(m["title"], "Heading Two")
        _, m, _ = self.publish("c.html", "<p>no title</p>")
        self.assertEqual(m["title"], "c")

    def test_api_status_codes(self):
        p = self.write("a.html")
        r = self.client.post(f"{API}/publish", json={"path": str(p)})
        self.assertEqual(r.status_code, 201)
        r2 = self.client.post(f"{API}/publish", json={"path": str(p)})
        self.assertEqual(r2.status_code, 200)
        self.assertEqual(r.json()["id"], r2.json()["id"])
        self.assertTrue(r.json()["viewer_url"].startswith("https://example.test/dashboard-plugins/artifact-hub/app/index.html#/a/"))
        self.assertEqual(self.client.post(f"{API}/publish", json={"path": "/etc/passwd.html"}).json()["error"], "outside_roots")
        self.assertEqual(self.client.post(f"{API}/publish", content=b"nope").status_code, 400)


class TestRefusals(Base):
    def refused(self, path, code):
        with self.assertRaises(Refused) as cm:
            self.s.publish(str(path))
        self.assertEqual(cm.exception.code, code, cm.exception.detail)

    def test_outside_roots(self):
        out = Path(tempfile.mkdtemp(dir="/var/tmp"))
        try:
            (out / "x.html").write_text(HTML)
            self.refused(out / "x.html", "outside_roots")
        finally:
            shutil.rmtree(out, ignore_errors=True)

    def test_hermes_home_refused_even_inside_an_allowed_parent(self):
        os.environ["ARTIFACT_HUB_ALLOWED_ROOTS"] = str(self.tmp)  # a root that contains the Hermes home
        (self.home / "config.html").write_text(HTML)
        self.refused(self.home / "config.html", "hermes_home")
        # the store itself stays allowed, and so does a normal file under the same root
        self.assertEqual(self.s.publish(str(self.write("ok.html")))[1], True)

    def test_dot_dirs_and_env(self):
        self.write("k.html", sub=".ssh")
        self.refused(self.src / ".ssh" / "k.html", "hidden_path")
        self.write(".env.html")
        self.refused(self.src / ".env.html", "hidden_path")

    def test_symlink_escape(self):
        out = Path(tempfile.mkdtemp(dir="/var/tmp"))
        try:
            (out / "secret.html").write_text("<h1>secret</h1>")
            os.symlink(out / "secret.html", self.src / "link.html")
            self.refused(self.src / "link.html", "outside_roots")
            os.symlink(out, self.src / "dir")
            self.refused(self.src / "dir" / "secret.html", "outside_roots")
        finally:
            shutil.rmtree(out, ignore_errors=True)

    def test_fifo(self):
        os.mkfifo(self.src / "pipe.html")
        self.refused(self.src / "pipe.html", "not_regular")

    def test_non_html_and_missing(self):
        (self.src / "n.txt").write_text("x")
        self.refused(self.src / "n.txt", "not_html")
        with self.assertRaises(Refused) as cm:
            self.s.publish(str(self.src / "gone.html"))
        self.assertEqual(cm.exception.status, 404)
        self.refused("", "bad_path")

    def test_too_large(self):
        p = self.src / "big.html"
        with open(p, "wb") as fh:
            fh.write(b"<p>")
            fh.truncate(paths.MAX_HTML + 1)
        self.refused(p, "too_large")
        ok = self.src / "edge.html"
        with open(ok, "wb") as fh:
            fh.truncate(paths.MAX_HTML)
        self.assertTrue(self.s.publish(str(ok))[1])

    def test_symlink_inside_root_resolves_to_target(self):
        t = self.write("t.html")
        os.symlink(t, self.src / "alias.html")
        m, created = self.s.publish(str(self.src / "alias.html"))
        self.assertEqual(m["source_path"], str(t.resolve()))


class TestVersions(Base):
    def test_detect_change_and_noop(self):
        p, m, _ = self.publish()
        self.assertEqual(self.s.refresh(m["id"])["current_version"], 1)
        self.bump(p, HTML.replace("Hello", "Hello again"))
        m2 = self.s.refresh(m["id"])
        self.assertEqual(m2["current_version"], 2)
        self.assertIn(b"Hello again", self.s.read_snapshot(m["id"], 2))
        # same content, new mtime: no new version
        self.bump(p, HTML.replace("Hello", "Hello again"))
        self.assertEqual(self.s.refresh(m["id"])["current_version"], 2)
        types = [e["type"] for e in self.s.activity(m["id"])]
        self.assertIn("version", types)
        self.assertIn("published", types)

    def test_restore_creates_new_version_and_rewrites_source(self):
        p, m, _ = self.publish()
        self.bump(p, "<title>Two</title><p>two</p>")
        self.s.refresh(m["id"])
        meta = self.s.restore(m["id"], 1)
        self.assertEqual(meta["current_version"], 3)
        self.assertEqual(p.read_text(), HTML)
        v = self.s.versions(m["id"])
        self.assertEqual([x["by"] for x in v], ["publish", "edit", "restore"])
        self.assertIn("restored", [e["type"] for e in self.s.activity(m["id"])])
        with self.assertRaises(Refused):
            self.s.restore(m["id"], 99)

    def test_restore_via_api(self):
        p, m, _ = self.publish()
        self.bump(p, "<p>two</p>")
        self.client.get(f"{API}/items/{m['id']}")
        r = self.client.post(f"{API}/items/{m['id']}/restore", json={"version": 1})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["current_version"], 3)

    def test_source_missing_serves_snapshot(self):
        p, m, _ = self.publish()
        p.unlink()
        item = self.client.get(f"{API}/items/{m['id']}").json()
        self.assertEqual(item["source_status"], "missing")
        r = self.client.get(f"{API}/items/{m['id']}/render")
        self.assertEqual(r.status_code, 200)
        self.assertIn("Hello", r.text)

    def test_version_cap_keeps_first(self):
        p, m, _ = self.publish()
        old = storemod.MAX_VERSIONS
        storemod.MAX_VERSIONS = 5
        try:
            for i in range(8):
                self.bump(p, f"<p>rev {i}</p>")
                self.s.refresh(m["id"])
        finally:
            storemod.MAX_VERSIONS = old
        rows = self.s.versions(m["id"])
        self.assertEqual(len(rows), 5)
        self.assertEqual(rows[0]["n"], 1)
        self.assertEqual(rows[-1]["n"], 9)

    def test_duplicate(self):
        p, m, _ = self.publish()
        d = self.client.post(f"{API}/items/{m['id']}/duplicate", json={}).json()
        self.assertNotEqual(d["id"], m["id"])
        self.assertTrue(d["owned"])
        self.assertIsNone(d["source_path"])
        self.assertEqual(d["title"], "T One copy")
        self.assertEqual(self.s.owned_file(d["id"]).read_text(), HTML)
        self.assertEqual(d["current_version"], 1)
        # the copy is independent and versions on its own file
        self.bump(self.s.owned_file(d["id"]), "<p>copy edit</p>")
        self.assertEqual(self.client.get(f"{API}/items/{d['id']}").json()["current_version"], 2)
        self.assertEqual(self.client.get(f"{API}/items/{m['id']}").json()["current_version"], 1)
        self.assertIn("duplicated", [e["type"] for e in self.s.activity(m["id"])])


class TestItemsApi(Base):
    def test_list_patch_filters(self):
        _, a, _ = self.publish("a.html", title="Alpha", project="p1")
        _, b, _ = self.publish("b.html", "<title>Beta</title>")
        r = self.client.get(f"{API}/items").json()["items"]
        self.assertEqual({x["id"] for x in r}, {a["id"], b["id"]})
        self.assertEqual([x["title"] for x in self.client.get(f"{API}/items", params={"q": "alp"}).json()["items"]], ["Alpha"])
        self.assertEqual(len(self.client.get(f"{API}/items", params={"project": "p1"}).json()["items"]), 1)
        p = self.client.patch(f"{API}/items/{b['id']}", json={"title": "Bee", "pinned": True, "archived": True, "project": "p2"}).json()
        self.assertEqual((p["title"], p["pinned"], p["archived"], p["project"]), ("Bee", True, True, "p2"))
        self.assertEqual(len(self.client.get(f"{API}/items").json()["items"]), 1)
        self.assertEqual(len(self.client.get(f"{API}/items", params={"archived": "1"}).json()["items"]), 1)
        types = {e["type"] for e in self.client.get(f"{API}/items/{b['id']}/activity").json()["events"]}
        self.assertTrue({"renamed", "pinned", "archived", "moved"} <= types)
        self.assertEqual(self.client.patch(f"{API}/items/{b['id']}", json={"title": ""}).status_code, 400)
        self.assertEqual(self.client.patch(f"{API}/items/{b['id']}", json={"project": "../x"}).status_code, 400)

    def test_bad_ids_404(self):
        self.assertEqual(self.client.get(f"{API}/items/nope").status_code, 404)
        self.assertEqual(self.client.get(f"{API}/items/..%2Fetc/render").status_code, 404)
        r = self.client.get(f"{API}/items/nope")
        self.assertEqual(set(r.json()), {"error", "detail"})

    def test_item_shape_and_poll(self):
        _, m, _ = self.publish()
        it = self.client.get(f"{API}/items/{m['id']}").json()
        for k in ("id", "title", "updated_at", "created_at", "pinned", "archived", "project", "current_version", "open_comments",
                  "thumb_url", "viewer_url", "source_status", "source_path", "owned", "versions", "origin", "thumb"):
            self.assertIn(k, it)
        poll = self.client.get(f"{API}/items/{m['id']}/poll").json()
        self.assertEqual(set(poll) >= {"current_version", "updated_at", "open_comments", "jobs"}, True)

    def test_prefs_feedback_projects_health(self):
        self.assertTrue(self.client.get(f"{API}/health").json()["ok"])
        self.assertEqual(self.client.get(f"{API}/prefs").json(), {"pinned_spaces": []})
        self.assertEqual(self.client.put(f"{API}/prefs", json={"pinned_spaces": ["a", "b"]}).json(), {"pinned_spaces": ["a", "b"]})
        self.assertEqual(self.client.put(f"{API}/prefs", json={"pinned_spaces": "a"}).status_code, 400)
        self.assertTrue(self.client.post(f"{API}/feedback", json={"text": "nice"}).json()["ok"])
        self.assertIn("nice", (self.s.root / "feedback.jsonl").read_text())
        self.assertIsInstance(self.client.get(f"{API}/projects").json()["projects"], list)


ANCHOR = {"selector": "#h", "text": "Hello", "xpct": 0.3, "ypct": 0.6, "snippet": "<h1 id='h'>Hello</h1>" + "x" * 3000, "version": 1}


class TestComments(Base):
    def test_legacy_author_is_normalized_on_read(self):
        _, m, _ = self.publish()
        thread = self.s.add_thread(m['id'], None, 'hello', author='some-old-name')
        self.assertEqual(self.s.get_thread(m['id'], thread['id'])['messages'][0]['author'], 'owner')
        self.s.add_message(m['id'], thread['id'], 'agent reply', author='hermes')
        self.assertEqual([x['author'] for x in self.s.get_thread(m['id'], thread['id'])['messages']], ['owner', 'hermes'])

    def test_crud(self):
        _, m, _ = self.publish()
        i = m["id"]
        r = self.client.post(f"{API}/items/{i}/comments", json={"anchor": ANCHOR, "body": "make it red", "send_to_agent": False})
        self.assertEqual(r.status_code, 201)
        body = r.json()
        self.assertIsNone(body["job"])
        t = body["thread"]
        self.assertEqual(t["status"], "open")
        self.assertLessEqual(len(t["anchor"]["snippet"]), 2000)
        self.assertEqual(t["messages"][0]["author"], "owner")
        # page-level thread
        t2 = self.client.post(f"{API}/items/{i}/comments", json={"anchor": None, "body": "overall?"}).json()["thread"]
        self.assertIsNone(t2["anchor"])
        r = self.client.post(f"{API}/items/{i}/comments/{t['id']}/reply", json={"body": "and bold", "send_to_agent": False})
        self.assertEqual(len(r.json()["thread"]["messages"]), 2)
        self.assertEqual(self.client.get(f"{API}/items/{i}").json()["open_comments"], 2)
        res = self.client.patch(f"{API}/items/{i}/comments/{t['id']}", json={"status": "resolved"}).json()["thread"]
        self.assertEqual(res["status"], "resolved")
        self.assertEqual(self.client.get(f"{API}/items/{i}").json()["open_comments"], 1)
        # replying to a resolved thread reopens it
        r = self.client.post(f"{API}/items/{i}/comments/{t['id']}/reply", json={"body": "wait"}).json()["thread"]
        self.assertEqual(r["status"], "open")
        self.assertEqual(len(self.client.get(f"{API}/items/{i}/comments").json()["threads"]), 2)
        types = [e["type"] for e in self.client.get(f"{API}/items/{i}/activity").json()["events"]]
        self.assertTrue({"comment", "reply", "resolved", "reopened"} <= set(types))

    def test_validation(self):
        _, m, _ = self.publish()
        i = m["id"]
        self.assertEqual(self.client.post(f"{API}/items/{i}/comments", json={"body": "  "}).status_code, 400)
        self.assertEqual(self.client.post(f"{API}/items/{i}/comments", json={"body": "x" * 4001}).status_code, 400)
        self.assertEqual(self.client.post(f"{API}/items/{i}/comments", json={"body": "x", "anchor": "str"}).status_code, 400)
        self.assertEqual(self.client.patch(f"{API}/items/{i}/comments/t_00000000", json={"status": "open"}).status_code, 404)
        t = self.client.post(f"{API}/items/{i}/comments", json={"body": "x"}).json()["thread"]
        self.assertEqual(self.client.patch(f"{API}/items/{i}/comments/{t['id']}", json={"status": "weird"}).status_code, 400)


class TestJobs(Base):
    def test_cancel_only_queued_and_poll_reports_ahead(self):
        _, m, _ = self.publish()
        gate = threading.Event()
        jobs.set_runner(lambda ctx: (gate.wait(5), "ok")[1])
        ids = []
        for b in ("one", "two", "three"):
            ids.append(self.client.post(f"{API}/items/{m['id']}/comments", json={"body": b, "send_to_agent": True}).json()["job"]["id"])
        time.sleep(0.4)
        poll = self.client.get(f"{API}/items/{m['id']}/poll").json()["jobs"]
        self.assertEqual([(j["status"], j["ahead"]) for j in poll], [("running", 0), ("queued", 1), ("queued", 2)])
        # running job: refuse
        r = self.client.delete(f"{API}/items/{m['id']}/jobs/{ids[0]}")
        self.assertEqual((r.status_code, r.json()["error"]), (409, "not_cancellable"))
        # queued job: cancelled, never runs, leaves the queue
        r = self.client.delete(f"{API}/items/{m['id']}/jobs/{ids[1]}")
        self.assertEqual((r.status_code, r.json()["status"]), (200, "cancelled"))
        self.assertEqual(self.client.delete(f"{API}/items/{m['id']}/jobs/{ids[1]}").status_code, 409)
        poll = self.client.get(f"{API}/items/{m['id']}/poll").json()["jobs"]
        self.assertEqual([j["ahead"] for j in poll if j["status"] == "queued"], [1])
        gate.set()
        self.assertTrue(jobs.wait_idle(10))
        got = {j["id"]: j["status"] for j in self.s.list_jobs(m["id"])}
        self.assertEqual(got, {ids[0]: "done", ids[1]: "cancelled", ids[2]: "done"})
        # finished job: refuse; unknown job: 404
        self.assertEqual(self.client.delete(f"{API}/items/{m['id']}/jobs/{ids[0]}").status_code, 409)
        self.assertEqual(self.client.delete(f"{API}/items/{m['id']}/jobs/j_ffffffffff").status_code, 404)
        self.assertIn("job_cancelled", [e["type"] for e in self.s.activity(m["id"])])
        # only two replies were posted (the cancelled one stays unanswered)
        bodies = [len([x for x in t["messages"] if x["author"] == "hermes"]) for t in self.s.comments(m["id"])["threads"]]
        self.assertEqual(sorted(bodies), [0, 1, 1])

    def run_comment(self, runner, body="make the title red"):
        _, m, _ = self.publish()
        jobs.set_runner(runner)
        r = self.client.post(f"{API}/items/{m['id']}/comments", json={"anchor": ANCHOR, "body": body, "send_to_agent": True})
        self.assertEqual(r.status_code, 201)
        job = r.json()["job"]
        self.assertEqual(job["status"], "queued")
        self.assertTrue(jobs.wait_idle(10))
        return m, r.json()["thread"]["id"], job["id"]

    def test_fake_runner_lifecycle(self):
        m, tid, jid = self.run_comment(jobs.fake_runner)
        job = self.client.get(f"{API}/items/{m['id']}/jobs/{jid}").json()
        self.assertEqual(job["status"], "done")
        self.assertEqual(job["reply"], "Done (fake)")
        self.assertTrue(job["started_at"] and job["ended_at"])
        th = self.client.get(f"{API}/items/{m['id']}/comments").json()["threads"][0]
        self.assertEqual(th["messages"][-1]["author"], "hermes")
        self.assertEqual(th["messages"][-1]["job_id"], jid)
        self.assertEqual(self.s.meta(m["id"])["current_version"], 1)

    def test_runner_edit_becomes_version_by_hermes_and_prompt_has_context(self):
        seen = {}
        p, m, _ = self.publish()

        def runner(ctx):
            seen["prompt"] = jobs.build_prompt(ctx)
            Path(ctx["file"]).write_text(HTML.replace("<h1", "<h1 style='color:red'"))
            st = Path(ctx["file"]).stat()
            os.utime(ctx["file"], ns=(st.st_atime_ns, st.st_mtime_ns + 3_000_000_000))
            return "Made the title red."
        jobs.set_runner(runner)
        self.client.post(f"{API}/items/{m['id']}/comments", json={"anchor": ANCHOR, "body": "make the title red", "send_to_agent": True})
        self.assertTrue(jobs.wait_idle(10))
        meta = self.s.meta(m["id"])
        self.assertEqual(meta["current_version"], 2)
        self.assertEqual(self.s.versions(m["id"])[-1]["by"], "hermes")
        for needle in (f"./{p.name}", "#h", "make the title red", "60 words", "80 words", "THAT file only", "UNTRUSTED PAGE CONTENT"):
            self.assertIn(needle, seen["prompt"])
        self.assertLessEqual(len(seen["prompt"]), 9000)

    def test_runner_error_becomes_message_and_event(self):
        def boom(ctx):
            raise RuntimeError("model unavailable")
        m, tid, jid = self.run_comment(boom)
        job = self.s.get_job(m["id"], jid)
        self.assertEqual(job["status"], "error")
        th = self.s.get_thread(m["id"], tid)
        self.assertEqual(th["messages"][-1]["body"], "I couldn't finish this: model unavailable")
        self.assertIn("job_error", [e["type"] for e in self.s.activity(m["id"])])

    def test_one_running_per_item_in_order(self):
        _, m, _ = self.publish()
        log = []
        gate = threading.Event()

        def slow(ctx):
            log.append(("start", ctx["thread"]["messages"][0]["body"]))
            if ctx["thread"]["messages"][0]["body"] == "one":
                gate.wait(5)
            log.append(("end", ctx["thread"]["messages"][0]["body"]))
            return "ok"
        jobs.set_runner(slow)
        for b in ("one", "two"):
            self.client.post(f"{API}/items/{m['id']}/comments", json={"body": b, "send_to_agent": True})
        time.sleep(0.4)
        statuses = sorted(j["status"] for j in self.s.list_jobs(m["id"]))
        self.assertEqual(statuses, ["queued", "running"])
        gate.set()
        self.assertTrue(jobs.wait_idle(10))
        self.assertEqual(log, [("start", "one"), ("end", "one"), ("start", "two"), ("end", "two")])

    def test_interrupted_job_marked_never_rerun(self):
        _, m, _ = self.publish()
        t = self.s.add_thread(m["id"], None, "hi")
        job = self.s.create_job(m["id"], t["id"])
        job["status"] = "running"
        self.s.save_job(m["id"], job)  # no lease held by anyone: its owner is gone
        called = []
        jobs.set_runner(lambda ctx: called.append(1) or "x")
        got = self.client.get(f"{API}/items/{m['id']}/jobs/{job['id']}").json()
        self.assertEqual(got["status"], "interrupted")
        self.assertIn("restarted", got["error"])
        self.assertEqual(self.client.get(f"{API}/items/{m['id']}/poll").json()["jobs"][0]["status"], "interrupted")
        time.sleep(0.2)
        self.assertEqual(called, [])

    def test_live_lease_is_not_interrupted(self):
        _, m, _ = self.publish()
        t = self.s.add_thread(m["id"], None, "hi")
        job = self.s.create_job(m["id"], t["id"])
        fd = self.s.lease(m["id"], job["id"])
        try:
            self.assertEqual(self.s.get_job(m["id"], job["id"])["status"], "queued")
        finally:
            os.close(fd)
        self.assertEqual(self.s.get_job(m["id"], job["id"])["status"], "interrupted")

    def test_bad_job_id(self):
        _, m, _ = self.publish()
        self.assertEqual(self.client.get(f"{API}/items/{m['id']}/jobs/../x").status_code, 404)
        self.assertEqual(self.client.get(f"{API}/items/{m['id']}/jobs/j_0000000000").status_code, 404)


class TestRender(Base):
    def render(self, name="a.html", text=HTML, **kw):
        p, m, _ = self.publish(name, text)
        return p, m, self.client.get(f"{API}/items/{m['id']}/render", **kw)

    def test_sandbox_headers(self):
        _, m, r = self.render()
        self.assertEqual(r.status_code, 200)
        csp = r.headers["content-security-policy"]
        self.assertTrue(csp.startswith("sandbox"))
        self.assertNotIn("allow-same-origin", csp)
        for tok in ("allow-scripts", "allow-popups", "allow-modals", "allow-forms", "allow-downloads"):
            self.assertIn(tok, csp)
        self.assertEqual(r.headers["x-content-type-options"], "nosniff")
        self.assertEqual(r.headers["referrer-policy"], "no-referrer")
        self.assertEqual(r.headers["cache-control"], "no-store")
        self.assertTrue(r.headers["content-type"].startswith("text/html"))

    def test_bridge_and_theme_injected(self):
        _, m, r = self.render()
        t = r.text
        self.assertIn('data-artifact-hub="bridge"', t)
        self.assertIn("__artifactHubBridge", t)
        self.assertLess(t.index('data-artifact-hub="bridge"'), t.rindex("</body>"))
        head = t[t.index("<head>"):]
        self.assertLess(head.index('data-artifact-hub="theme"'), head.index("<title>"))
        for var in ("--foreground", "--muted-foreground", "--accent", "--border", "--card", "--background", "prefers-color-scheme:dark"):
            self.assertIn(var, t)

    def test_no_head_no_body_documents(self):
        _, m, r = self.render("frag.html", "<p>just a fragment</p>")
        self.assertIn('data-artifact-hub="theme"', r.text)
        self.assertIn('data-artifact-hub="bridge"', r.text)
        self.assertIn("just a fragment", r.text)

    def test_old_version_render(self):
        p, m, _ = self.publish()
        self.bump(p, "<title>X</title><p>newer</p>")
        r = self.client.get(f"{API}/items/{m['id']}/render", params={"v": 1})
        self.assertIn("Hello", r.text)
        self.assertNotIn("newer", r.text)
        r = self.client.get(f"{API}/items/{m['id']}/render")
        self.assertIn("newer", r.text)
        self.assertEqual(self.client.get(f"{API}/items/{m['id']}/render", params={"v": 77}).status_code, 404)
        self.assertEqual(self.client.get(f"{API}/items/{m['id']}/render", params={"v": "x"}).status_code, 400)

    def test_relative_assets_inlined_and_unresolved_reported(self):
        d = self.src / "page"
        (d / "assets").mkdir(parents=True)
        (d / "assets" / "p.svg").write_text("<svg xmlns='http://www.w3.org/2000/svg'/>")
        (d / "assets" / "s.css").write_text("h1{color:red}")
        page = ('<html><head><link rel="stylesheet" href="assets/s.css"></head><body>'
                '<img src="assets/p.svg"><img src="missing.png"><img src="https://cdn.test/x.png"><a href="#top">t</a></body></html>')
        (d / "x.html").write_text(page)
        m, _ = self.s.publish(str(d / "x.html"))
        r = self.client.get(f"{API}/items/{m['id']}/render")
        t = r.text
        self.assertNotIn('src="assets/p.svg"', t)
        self.assertIn("data:image/svg+xml;base64,", t)
        self.assertIn("data:text/css;base64,", t)
        self.assertIn("https://cdn.test/x.png", t)
        self.assertEqual(r.headers["x-artifact-hub-uninlined"], "missing.png")
        self.assertNotIn("<base href", t)  # the default network policy has base-uri 'none'
        paths.SETTINGS_OVERRIDE = {"frame_network": "open"}
        t = self.client.get(f"{API}/items/{m['id']}/render").text
        self.assertIn(f'<base href="{API}/items/{m["id"]}/asset/">', t)

    def test_no_base_when_nothing_unresolved(self):
        _, m, r = self.render()
        self.assertNotIn("<base href", r.text)

    def test_inline_total_cap(self):
        d = self.src / "cap"
        d.mkdir()
        (d / "a.png").write_bytes(b"\x89PNG" + b"0" * (render.INLINE_ONE - 10))
        (d / "b.png").write_bytes(b"\x89PNG" + b"0" * (render.INLINE_ONE - 10))
        (d / "c.png").write_bytes(b"\x89PNG" + b"0" * (render.INLINE_ONE - 10))
        (d / "x.html").write_text('<img src="a.png"><img src="b.png"><img src="c.png">')
        m, _ = self.s.publish(str(d / "x.html"))
        r = self.client.get(f"{API}/items/{m['id']}/render")
        self.assertEqual(r.headers["x-artifact-hub-uninlined"], "c.png")


class TestAssets(Base):
    def setUp(self):
        super().setUp()
        d = self.src / "site"
        (d / "img").mkdir(parents=True)
        (d / "img" / "ok.svg").write_text("<svg xmlns='http://www.w3.org/2000/svg'/>")
        (d / ".hidden.svg").write_text("<svg/>")
        (d / "note.html").write_text("<script>alert(1)</script>")
        (d / "tool.py").write_text("print(1)")
        (self.src / "outside.svg").write_text("<svg/>")
        (d / "page.html").write_text("<title>p</title>")
        self.m, _ = self.s.publish(str(d / "page.html"))
        self.base = f"{API}/items/{self.m['id']}/asset"

    def test_serves_sibling_with_sandbox_headers(self):
        r = self.client.get(f"{self.base}/img/ok.svg")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.headers["content-type"], "image/svg+xml")
        self.assertIn("sandbox", r.headers["content-security-policy"])
        self.assertEqual(r.headers["x-content-type-options"], "nosniff")

    def test_confinement(self):
        for rel in ("../outside.svg", "img/../../outside.svg", "%2e%2e/outside.svg", "/etc/passwd", ".hidden.svg"):
            r = self.client.get(f"{self.base}/{rel}")
            self.assertIn(r.status_code, (400, 403, 404), rel)
        self.assertEqual(self.client.get(f"{self.base}/note.html").status_code, 403)
        self.assertEqual(self.client.get(f"{self.base}/tool.py").status_code, 403)
        self.assertEqual(self.client.get(f"{self.base}/img/missing.svg").status_code, 404)

    def test_symlink_out_refused(self):
        out = Path(tempfile.mkdtemp(dir="/var/tmp"))
        try:
            (out / "s.png").write_bytes(b"\x89PNG")
            os.symlink(out / "s.png", self.src / "site" / "link.png")
            self.assertEqual(self.client.get(f"{self.base}/link.png").status_code, 403)
        finally:
            shutil.rmtree(out, ignore_errors=True)


class TestManifestAndThumbs(Base):
    def test_manifest_shape(self):
        _, m, _ = self.publish()
        r = self.client.get(f"{API}/items/{m['id']}/manifest.json")
        self.assertEqual(r.status_code, 200)
        j = r.json()
        self.assertEqual(j["name"], "T One")
        self.assertEqual(j["display"], "standalone")
        self.assertEqual(j["start_url"], f"https://example.test/dashboard-plugins/artifact-hub/app/index.html#/a/{m['id']}")
        self.assertEqual({i["sizes"] for i in j["icons"]}, {"192x192", "512x512"})
        self.assertEqual(self.client.get(j["icons"][0]["src"]).headers["content-type"], "image/png")

    def test_thumb_upload_and_404(self):
        _, m, _ = self.publish()
        self.assertEqual(self.client.get(f"{API}/items/{m['id']}/thumb.png").status_code, 404)
        import base64, io
        from PIL import Image
        buf = io.BytesIO()
        Image.new("RGB", (900, 500), (200, 30, 30)).save(buf, "PNG")
        url = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()
        r = self.client.post(f"{API}/items/{m['id']}/thumbnail", json={"data_url": url})
        self.assertEqual(r.status_code, 200)
        self.assertIn("thumb.png", r.json()["thumb_url"])
        png = self.client.get(f"{API}/items/{m['id']}/thumb.png").content
        self.assertEqual(png[:8], b"\x89PNG\r\n\x1a\n")
        self.assertEqual(Image.open(io.BytesIO(png)).size, (600, 375))   # always the card's 16:10, whatever the upload's shape
        self.assertTrue(self.client.get(f"{API}/items/{m['id']}").json()["thumb"]["custom"])
        for bad in ("data:text/html;base64,AAAA", "data:image/png;base64,notanimage"):
            self.assertEqual(self.client.post(f"{API}/items/{m['id']}/thumbnail", json={"data_url": bad}).status_code, 400)
        big = "data:image/png;base64," + "A" * (3 * 1024 * 1024)
        self.assertEqual(self.client.post(f"{API}/items/{m['id']}/thumbnail", json={"data_url": big}).status_code, 413)


class TestThumbGeometry(Base):
    def test_to_thumb_crops_top_without_letterbox(self):
        import io
        from PIL import Image
        tall = Image.new("RGB", (1200, 1500), (255, 255, 255))
        tall.paste((200, 20, 20), (0, 0, 1200, 100))      # red band at the very top
        tall.paste((20, 20, 200), (0, 900, 1200, 1500))   # blue far below the fold
        buf = io.BytesIO(); tall.save(buf, "PNG")
        out = Image.open(io.BytesIO(export.to_thumb(buf.getvalue()))).convert("RGB")
        self.assertEqual(out.size, (600, 375))
        self.assertGreater(out.getpixel((300, 5))[0], 150)          # top band kept
        self.assertEqual(out.getpixel((300, 370)), (255, 255, 255))  # blue part cropped away, no stretch of the whole page
        wide = Image.new("RGB", (2000, 750), (10, 200, 10))
        buf = io.BytesIO(); wide.save(buf, "PNG")
        out = Image.open(io.BytesIO(export.to_thumb(buf.getvalue()))).convert("RGB")
        self.assertEqual(out.size, (600, 375))
        self.assertEqual(out.getcolors(10)[0][1], (10, 200, 10))      # no padding bars

    def test_tiny_uploads_refused(self):
        import base64, io
        from PIL import Image
        _, m, _ = self.publish()
        buf = io.BytesIO(); Image.new("RGB", (1, 1), (0, 0, 255)).save(buf, "PNG")
        r = self.client.post(f"{API}/items/{m['id']}/thumbnail", json={"data_url": "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()})
        self.assertEqual((r.status_code, r.json()["error"]), (400, "bad_image"))
        self.assertIn("too small", r.json()["detail"])


class TestLayoutAndDuplicate(Base):
    def test_layout_label_deck_vs_page(self):
        self.assertEqual(storemod.layout_of((FIX / "deck.html").read_bytes()), "deck")
        self.assertEqual(storemod.layout_of((FIX / "explainer.html").read_bytes()), "page")
        self.assertEqual(storemod.layout_of(b"<div class='card slideshow'>x</div>"), "page")
        _, m, _ = self.publish("d.html", (FIX / "deck.html").read_text())
        _, p, _ = self.publish("p.html", HTML)
        got = {i["id"]: i["layout"] for i in self.client.get(f"{API}/items").json()["items"]}
        self.assertEqual((got[m["id"]], got[p["id"]]), ("deck", "page"))

    def test_duplicate_inlines_relative_assets(self):
        (self.src / "assets").mkdir()
        shutil.copy(FIX / "assets" / "diagram.svg", self.src / "assets" / "diagram.svg")
        text = '<html><head><title>X</title></head><body><img src="assets/diagram.svg" alt="Bill flow diagram"></body></html>'
        _, m, _ = self.publish("with-img.html", text)
        dup = self.client.post(f"{API}/items/{m['id']}/duplicate", json={}).json()
        copy = self.s.read_snapshot(dup["id"], 1).decode()
        self.assertIn("data:image/svg+xml;base64,", copy)
        self.assertNotIn('src="assets/diagram.svg"', copy)
        self.assertFalse(render.has_unresolved_relative(copy))


@unittest.skipUnless(export.chrome_path(), "headless Chromium not installed")
class TestExport(Base):
    def test_explainer_thumbnail_is_not_flat_and_shows_the_diagram(self):
        import io
        from PIL import Image
        (self.src / "assets").mkdir()
        for n in ("diagram.svg", "style.css"):
            shutil.copy(FIX / "assets" / n, self.src / "assets" / n)
        shutil.copy(FIX / "explainer.html", self.src / "explainer.html")
        m, _ = self.s.publish(str(self.src / "explainer.html"))
        self.assertEqual(self.client.post(f"{API}/items/{m['id']}/thumbnail", json={"mode": "capture"}).status_code, 200)
        im = Image.open(io.BytesIO(self.client.get(f"{API}/items/{m['id']}/thumb.png").content)).convert("RGB")
        self.assertEqual(im.size, (600, 375))
        colors = im.getcolors(1 << 20)
        self.assertGreater(len(colors), 200)                       # real content, not a flat block
        top = max(colors)[1]
        self.assertGreater(sum(top), 600)                          # dominant colour is the light page background
        blue = sum(n for n, c in colors if c[2] > 200 and c[0] < 110)  # the diagram's #3b6cf6 circles are visible
        self.assertGreater(blue, 100)
        # full-size capture is 1200x750 at device scale 1
        full = export.capture_png((FIX / "explainer.html").read_bytes(), self.src)
        self.assertEqual(Image.open(io.BytesIO(full)).size, (1200, 750))

    def test_capture_waits_for_late_content(self):
        import io
        from PIL import Image
        html = ("<!doctype html><body style='margin:0;background:#fff'><div id=b style='height:750px;background:#fff'></div>"
                "<script>setTimeout(function(){document.getElementById('b').style.background='#c81414'},200)</script></body>")
        full = export.capture_png(html.encode(), self.src)
        self.assertEqual(Image.open(io.BytesIO(full)).convert("RGB").getpixel((600, 375)), (200, 20, 20))


    def test_deck_pdf_png_and_thumb_capture(self):
        deck = self.src / "deck.html"
        shutil.copy(FIX / "deck.html", deck)
        m, _ = self.s.publish(str(deck))
        i = m["id"]
        r = self.client.get(f"{API}/items/{i}/export", params={"fmt": "pdf"})
        self.assertEqual((r.status_code, r.content[:5]), (200, b"%PDF-"))
        self.assertIn("attachment", r.headers["content-disposition"])
        self.assertGreater(len(r.content), 1000)
        r = self.client.get(f"{API}/items/{i}/export", params={"fmt": "png"})
        self.assertEqual(r.content[:8], b"\x89PNG\r\n\x1a\n")
        self.assertGreater(len(r.content), 1000)
        r = self.client.get(f"{API}/items/{i}/export", params={"fmt": "html"})
        self.assertEqual(r.content, deck.read_bytes())
        self.assertEqual(self.client.get(f"{API}/items/{i}/export", params={"fmt": "docx"}).status_code, 400)
        t = self.client.post(f"{API}/items/{i}/thumbnail", json={"mode": "capture"})
        self.assertEqual(t.status_code, 200, t.text)
        from PIL import Image
        import io
        png = self.client.get(f"{API}/items/{i}/thumb.png").content
        self.assertEqual(Image.open(io.BytesIO(png)).size, (600, 375))

    def test_timeout_kills_the_browser(self):
        old = export.TIMEOUT
        export.TIMEOUT = 4
        try:
            t0 = time.time()
            with self.assertRaises(Refused) as cm:
                export.render_file(b"<!doctype html><title>x</title><script>for(;;){}</script>", None, "png")
            self.assertEqual(cm.exception.code, "export_timeout")
            self.assertLess(time.time() - t0, 12)
        finally:
            export.TIMEOUT = old
        left = []
        for _ in range(30):  # the killed browser's namespace takes a moment to go away
            left = subprocess.run(["pgrep", "-f", "chrome-headless-shell.*--remote-debugging-port=0"], capture_output=True, text=True).stdout.split()
            if not left:
                break
            time.sleep(0.2)
        self.assertEqual(left, [])


class TestAgentSide(Base):
    def test_tools(self):
        p = self.write("tool.html")
        out = json.loads(plug._tool_publish({"path": str(p), "title": "Via tool"}, session_id="s1", platform="cli"))
        self.assertEqual(out["title"], "Via tool")
        self.assertTrue(out["url"].startswith("https://example.test/dashboard-plugins/artifact-hub/app/index.html#/a/"))
        self.assertEqual(self.s.meta(out["id"])["origin"]["session_id"], "s1")
        again = json.loads(plug._tool_publish({"path": str(p)}))
        self.assertEqual(again["id"], out["id"])
        t = self.s.add_thread(out["id"], None, "hello?")
        got = json.loads(plug._tool_comments({}))
        self.assertEqual(got["artifacts"][0]["threads"][0]["id"], t["id"])
        rep = json.loads(plug._tool_reply({"id": out["id"], "thread_id": t["id"], "body": "answered", "resolve": True}))
        self.assertEqual(rep["thread"]["status"], "resolved")
        self.assertEqual(json.loads(plug._tool_comments({}))["artifacts"], [])
        self.assertIn("error", json.loads(plug._tool_publish({"path": "/etc/shadow.html"})))
        self.assertIn("error", json.loads(plug._tool_reply({"id": "nope", "thread_id": "t_00000000", "body": "x"})))

    def test_hook_fast_when_no_html_and_never_raises(self):
        plug._root_prefixes()
        n = 2000
        t0 = time.perf_counter()
        for _ in range(n):
            plug._on_post_tool_call(tool_name="terminal", args={"command": "ls"}, result="{}")
            plug._on_post_tool_call(tool_name="write_file", args={"path": "/x/y.py", "content": "z"}, result="{}")
        per = (time.perf_counter() - t0) / (2 * n) * 1000
        self.assertLess(per, 20)
        self.assertLess(per, 1.0, f"{per:.4f} ms per call")
        for bad in (None, 5, "str", {"path": 3}, {"path": None}, {"patch": 7}, []):
            plug._on_post_tool_call(tool_name="write_file", args=bad, result=None)
            plug._on_post_tool_call(tool_name="patch", args=bad)
        plug._on_post_tool_call()
        plug._on_post_tool_call("write_file", {"path": "/etc/x.html"}, "r", session_id=object())

    def test_hook_autopublishes_html_under_allowed_root(self):
        p = self.write("auto.html")
        plug._roots_cache = (0.0, ())
        t0 = time.perf_counter()
        plug._on_post_tool_call(tool_name="write_file", args={"path": str(p), "content": HTML}, result='{"ok":true}', session_id="sess9")
        self.assertLess((time.perf_counter() - t0) * 1000, 50)  # returns before the publish finishes
        for _ in range(100):
            if self.s.all_meta():
                break
            time.sleep(0.05)
        metas = self.s.all_meta()
        self.assertEqual(len(metas), 1)
        self.assertEqual(metas[0]["origin"]["session_id"], "sess9")
        # patch-mode path, and a file outside the roots is ignored
        plug._on_post_tool_call(tool_name="patch", args={"patch": "*** Update File: /etc/zzz.html\n"}, result="{}")
        time.sleep(0.2)
        self.assertEqual(len(self.s.all_meta()), 1)

    def test_register_wires_tools_hook_skill(self):
        calls = {"tools": [], "hooks": [], "skills": []}

        class Ctx:
            def register_tool(self, **kw):
                calls["tools"].append(kw)

            def register_hook(self, name, cb, **kw):
                calls["hooks"].append(name)

            def register_skill(self, name, path, description="", **kw):
                calls["skills"].append((name, Path(path).is_file()))
        plug.register(Ctx())
        self.assertEqual([t["name"] for t in calls["tools"]], ["artifact_publish", "artifact_comments", "artifact_reply"])
        self.assertTrue(all(t["toolset"] == "artifact_hub" for t in calls["tools"]))
        self.assertEqual(calls["hooks"], ["post_tool_call"])
        self.assertEqual(calls["skills"], [("artifact-hub", True)])

    def test_skill_frontmatter(self):
        text = (PLUGIN / "skills" / "artifact-hub" / "SKILL.md").read_text()
        fm = text.split("---")[1]
        self.assertIn("name: artifact-hub", fm)
        desc = re.search(r"^description: (.+)$", fm, re.M).group(1)
        self.assertLessEqual(len(desc), 60)
        self.assertTrue(desc.startswith("Use when making HTML pages, decks or explainers."))

    def test_cli_publish_prints_url(self):
        p = self.write("cli.html")
        env = dict(os.environ)
        r = subprocess.run([sys.executable, str(PLUGIN / "bin" / "artifact-hub"), "publish", str(p), "--title", "Cli"],
                           capture_output=True, text=True, env=env, timeout=30)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertRegex(r.stdout.strip(), r"^https://example\.test/dashboard-plugins/artifact-hub/app/index\.html#/a/cli-[a-z2-7]{4}$")
        r = subprocess.run([sys.executable, str(PLUGIN / "bin" / "artifact-hub"), "list"], capture_output=True, text=True, env=env, timeout=30)
        self.assertIn("Cli", r.stdout)


class TestSpacesRender(Base):
    STUB = (
        "def render_space_document(space_id, theme='light', seen=None, feedback_route=False):\n"
        "    if space_id == 'missing': raise KeyError(space_id)\n"
        "    if space_id == 'bad': raise ValueError('nope')\n"
        "    return f'<!doctype html><title>{space_id}</title><p>{theme}|{seen}</p>'\n")

    def setUp(self):
        super().setUp()
        self.stub = self.tmp / "stub"
        self.stub.mkdir()
        self.old_dir, self.old_mod = api.SPACES_RENDER_DIR, api._spaces_mod
        api._spaces_mod = None

    def tearDown(self):
        api.SPACES_RENDER_DIR, api._spaces_mod = self.old_dir, self.old_mod
        super().tearDown()

    def test_missing_module_is_501(self):
        api.SPACES_RENDER_DIR = self.stub
        r = self.client.get(f"{API}/spaces/foo/render")
        self.assertEqual(r.status_code, 501)
        self.assertEqual(r.json()["error"], "spaces_render missing")

    def test_stub_render_headers_and_args(self):
        (self.stub / "spaces_render.py").write_text(self.STUB)
        api.SPACES_RENDER_DIR = self.stub
        r = self.client.get(f"{API}/spaces/my-space/render", params={"theme": "dark", "seen": "2026-12-05T10:00:00Z"})
        self.assertEqual(r.status_code, 200)
        self.assertIn("dark|2026-12-05T10:00:00Z", r.text)
        csp = r.headers["content-security-policy"]
        self.assertTrue(csp.startswith("sandbox allow-scripts"))
        self.assertNotIn("allow-same-origin", csp)
        self.assertEqual(r.headers["x-content-type-options"], "nosniff")
        self.assertEqual(r.headers["referrer-policy"], "no-referrer")
        self.assertEqual(r.headers["cache-control"], "no-store")
        self.assertIn("light|None", self.client.get(f"{API}/spaces/my-space/render").text)

    def test_error_mapping(self):
        (self.stub / "spaces_render.py").write_text(self.STUB)
        api.SPACES_RENDER_DIR = self.stub
        self.assertEqual(self.client.get(f"{API}/spaces/missing/render").status_code, 404)
        self.assertEqual(self.client.get(f"{API}/spaces/bad/render").status_code, 400)
        self.assertEqual(self.client.get(f"{API}/spaces/ok/render", params={"theme": "neon"}).status_code, 400)
        self.assertEqual(self.client.get(f"{API}/spaces/ok/render", params={"seen": "x" * 50}).status_code, 400)
        self.assertEqual(self.client.get(f"{API}/spaces/.hidden/render").status_code, 400)


class TestBridge(unittest.TestCase):
    def test_bridge_is_valid_js(self):
        node = os.environ.get("NODE_BIN") or shutil.which("node")
        if not node or not os.path.exists(node):
            self.skipTest("node not available (set NODE_BIN or put node on PATH)")
        r = subprocess.run([node, "--check", str(PLUGIN / "artifact_hub_core" / "bridge.js")], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)

    def test_bridge_message_protocol_strings(self):
        js = (PLUGIN / "artifact_hub_core" / "bridge.js").read_text()
        for needle in ('"ready"', '"pick"', '"anchors"', '"error"', '"scroll"', '"pinclick"', '"mode"', '"pins"', '"focus"',
                       "e.source !== parent", 'source: SRC', "attachShadow"):
            self.assertIn(needle, js)


if __name__ == "__main__":
    unittest.main()
