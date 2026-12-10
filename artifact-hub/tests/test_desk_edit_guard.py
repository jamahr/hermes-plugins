"""Edit-job guard: only dated Desk pages skip the generic page-edit job (plan card t_a9e9f39e, card t_9a23b4ab).

    PYTHONPATH=<hermes-agent checkout> python3 -m unittest discover -s tests -p 'test_desk_edit_guard.py' -v

A page titled 'The Desk · Route A ...' gets the id the-desk-route-a-...; its comments must reach the edit job.
A dated Desk page (the-desk-thu-dec-10-ab23) must never reach it. Rule = DESK_ID_RE / is_desk_item in
~/.hermes/scripts/coo_desk_comments.py (the COO-side half, 2026-12-09).
"""
import importlib.util
import os
import unittest
from pathlib import Path

from test_artifact_hub import API, Base, HTML, jobs
from test_quick_reply import DESK_IDS, NOT_DESK, ROW_HTML

GATE = Path(os.path.expanduser("~/.hermes/scripts/coo_desk_comments.py"))
DECOYS = ["the-desk-route-a-draft", "the-desk-route-a-annotated-pre-r-jnth", "the-desk-old", "the-desk-"]


class TestRule(unittest.TestCase):
    def test_dated_ids_are_routed(self):
        for i in DESK_IDS:
            self.assertTrue(jobs.routed_to_desk(i), i)

    def test_decoys_are_not_routed(self):
        for i in DECOYS + NOT_DESK:
            self.assertFalse(jobs.routed_to_desk(i), i)

    def test_source_file_rule_like_the_gate(self):
        meta = {"source_path": "/srv/desk/html/the-desk-2026-12-10.html"}
        self.assertTrue(jobs.routed_to_desk("the-desk-route-a-draft", meta))
        self.assertTrue(jobs.routed_to_desk("whatever-ab23", meta))
        self.assertFalse(jobs.routed_to_desk("the-desk-route-a-draft", {"source_path": "/x/the-desk-route-a.html"}))
        self.assertFalse(jobs.routed_to_desk("the-desk-route-a-draft", {"source_path": "/x/the-desk-2026-12-10.html.bak"}))
        self.assertFalse(jobs.routed_to_desk("the-desk-route-a-draft", {"source_path": None}))

    def test_agrees_with_the_gate(self):
        if not GATE.is_file():
            self.skipTest("coo_desk_comments.py not installed here")
        spec = importlib.util.spec_from_file_location("coo_desk_comments_guard_test", GATE)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        metas = [None, {}, {"source_path": "/a/the-desk-2026-12-10.html"}, {"source_path": "/a/the-desk-route-a.html"}]
        for i in DESK_IDS + NOT_DESK + DECOYS:
            for m in metas:
                self.assertEqual(mod.is_desk_item(i, m), jobs.routed_to_desk(i, m), (i, m))


class TestEndpoints(Base):
    def post(self, iid, **kw):
        body = {"anchor": None, "body": "make the title red", "send_to_agent": True}
        r = self.client.post(f"{API}/items/{iid}/comments", json=body)
        self.assertEqual(r.status_code, 201, r.text)
        return r.json()

    def test_dated_desk_comment_never_starts_a_job(self):
        _, m, _ = self.publish("d.html", ROW_HTML, title="The Desk · Thu Dec 10")
        self.assertRegex(m["id"], r"^the-desk-thu-dec-10-[a-z2-7]{4}$")
        jobs.set_runner(jobs.fake_runner)
        out = self.post(m["id"])
        self.assertIsNone(out["job"])
        # and a reply on the thread
        r = self.client.post(f"{API}/items/{m['id']}/comments/{out['thread']['id']}/reply", json={"body": "again", "send_to_agent": True})
        self.assertEqual(r.status_code, 201)
        self.assertIsNone(r.json()["job"])
        self.assertTrue(jobs.wait_idle(5))

    def test_the_desk_titled_non_desk_page_runs_the_edit_job(self):
        _, m, _ = self.publish("e.html", HTML, title="The Desk · Route A annotated")
        self.assertTrue(m["id"].startswith("the-desk-route-a"), m["id"])
        jobs.set_runner(jobs.fake_runner)
        out = self.post(m["id"])
        self.assertIsNotNone(out["job"])
        self.assertEqual(out["job"]["status"], "queued")
        self.assertTrue(jobs.wait_idle(10))
        job = self.client.get(f"{API}/items/{m['id']}/jobs/{out['job']['id']}").json()
        self.assertEqual((job["status"], job["reply"]), ("done", "Done (fake)"))
        # a reply on that thread runs too
        r = self.client.post(f"{API}/items/{m['id']}/comments/{out['thread']['id']}/reply", json={"body": "and bold", "send_to_agent": True})
        self.assertEqual(r.status_code, 201)
        self.assertIsNotNone(r.json()["job"])
        self.assertTrue(jobs.wait_idle(10))

    def test_start_itself_refuses_a_dated_desk_and_accepts_a_decoy(self):
        _, desk, _ = self.publish("d.html", ROW_HTML, title="The Desk · Fri Dec 11")
        _, decoy, _ = self.publish("e.html", HTML, title="The Desk · Route A draft")
        jobs.set_runner(jobs.fake_runner)
        tid = self.s.add_thread(desk["id"], None, "x")["id"]
        with self.assertRaises(Exception) as cm:
            jobs.start(self.s, desk["id"], tid)
        self.assertEqual(getattr(cm.exception, "code", None) or str(cm.exception).split(":")[0], "routed_to_desk")
        tid2 = self.s.add_thread(decoy["id"], None, "x")["id"]
        self.assertEqual(jobs.start(self.s, decoy["id"], tid2)["status"], "queued")
        self.assertTrue(jobs.wait_idle(10))

    def test_source_file_desk_is_routed_even_with_an_odd_title(self):
        p = self.write("the-desk-2026-12-10.html", ROW_HTML)
        m, _ = self.s.publish(str(p), title="Morning page")
        self.assertFalse(m["id"].startswith("the-desk-"), m["id"])
        jobs.set_runner(jobs.fake_runner)
        self.assertIsNone(self.post(m["id"])["job"])

    def test_undo_endpoint_follows_the_same_rule(self):
        _, decoy, _ = self.publish("e.html", HTML, title="The Desk · Route A draft")
        tid = self.post(decoy["id"])["thread"]["id"]
        self.assertTrue(jobs.wait_idle(10))
        self.assertEqual(self.client.delete(f"{API}/items/{decoy['id']}/comments/{tid}").status_code, 403)


if __name__ == "__main__":
    unittest.main()
