"""Desk quick-reply buttons (contract 2026-12-09): which pages get ``qr-ready``, the Undo endpoint, and drift guards.

    PYTHONPATH=<hermes-agent checkout> python3 -m unittest discover -s tests -p 'test_quick_reply.py' -v

The real-browser half (tap -> one anchored comment -> locate() -> Undo) is bridge_touch_smoke.py.
"""
import importlib.util
import json
import os
import re
import unittest
from pathlib import Path

from test_artifact_hub import API, Base, HTML, jobs, render, storemod  # noqa: F401

APP = Path(__file__).resolve().parent.parent / "dashboard" / "app"
GATE = Path(os.path.expanduser("~/.hermes/scripts/coo_desk_comments.py"))

ROW_HTML = ("<!doctype html><html><head><title>t</title></head><body><table><tr id='d0-t0-r1'><td id='d0-t0-r1-c0'>Q1 text</td>"
            "<td id='d0-t0-r1-g'><button type='button' class='qr' id='d0-t0-r1-qr1' data-qr='Not now' hidden>Not now</button></td></tr>"
            "</table></body></html>")

FLAG = "window.__artifactHubQr=1;"  # what the head snippet sets (the bridge only ever reads it as !!window.__artifactHubQr)
DESK_IDS = ["the-desk-thu-dec-10-ab23", "the-desk-tue-dec-8-n5vz", "the-desk-wed-dec-9", "the-desk-2026-12-05-ikzc", "the-desk-sat-jan-31-zz22"]
NOT_DESK = ["the-desk-route-a-annotated-pre-r-jnth", "the-desk-", "the-desk", "my-the-desk-thu-dec-10-ab23", "the-desk-thu-dec-10-ab23-extra",
            "the-desk-thu-dec-ab23", "bill-3qqw", "", "the-desk-thu-dec-10-ab23/x", "The-Desk-thu-dec-10-ab23"]


class TestPattern(unittest.TestCase):
    def test_ids(self):
        for i in DESK_IDS:
            self.assertTrue(jobs.is_dated_desk(i), i)
        for i in NOT_DESK:
            self.assertFalse(jobs.is_dated_desk(i), i)

    def test_same_pattern_as_the_gate(self):
        """The Desk gate and this plugin must agree on what a Desk page is (skipped where the gate script isn't installed)."""
        if not GATE.is_file():
            self.skipTest("coo_desk_comments.py not installed here")
        spec = importlib.util.spec_from_file_location("coo_desk_comments_under_test", GATE)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        self.assertEqual(mod.DESK_ID_RE.pattern, jobs.DESK_DATED_RE.pattern)
        for i in DESK_IDS + NOT_DESK:
            self.assertEqual(mod.is_desk_id(i), jobs.is_dated_desk(i), i)

    def test_viewer_js_same_pattern(self):
        js = (APP / "viewer.js").read_text(encoding="utf-8")
        m = re.search(r"const DESK_DATED_RE = /\^(.*)\$/;", js)
        self.assertTrue(m, "viewer.js DESK_DATED_RE not found")
        self.assertEqual(m.group(1), jobs.DESK_DATED_RE.pattern)

    def test_viewer_js_reply_set_is_the_contract(self):
        js = (APP / "viewer.js").read_text(encoding="utf-8")
        m = re.search(r"export const QUICK_REPLIES = (\[.*?\]);", js)
        self.assertEqual(json.loads(m.group(1)), ["Go with rec", "Already done", "Not true any more", "Not now"])
        self.assertIn("QR_GUARD_MS = 2000, QR_UNDO_MS = 6000", js)

    def test_viewer_js_right_list_marks_are_pinned_to_their_own_rows(self):
        """A mark button must send its own label (Andrew, 2026-12-15: "Missed something" was posted as "Go with rec"). The viewer accepts
        the three mark texts ONLY on their own #rl-mark-<day>-<key> anchor; the four-text list is unchanged for every other anchor."""
        js = (APP / "viewer.js").read_text(encoding="utf-8")
        m = re.search(r"export const RL_MARK_REPLIES = \{(.*?)\};", js, re.S)
        self.assertTrue(m, "RL_MARK_REPLIES missing: mark buttons would be dead")
        got = re.findall(r'"([^"]+)": \{ key: "(\w+)", ask: (true|false) \}', m.group(1))
        self.assertEqual(got, [("Right list", "right", "false"), ("Missed something", "missed", "true"), ("Shouldn't be here", "shouldnt", "true")])
        self.assertIn(r"const RL_MARK_ANCHOR = /^#rl-mark-\d{4}-\d{2}-\d{2}-(right|missed|shouldnt)$/;", js)
        self.assertIn("r.key === m[1]", js)                                   # the text must match the row it was tapped on
        body = js[js.index("async function sendQuickReply"):]
        body = body[:body.index("\n  }\n")]
        self.assertIn("const mark = rlMark(text, a.selector);", body)
        self.assertIn("if (!mark && !QUICK_REPLIES.includes(text)) return;", body)   # anywhere else only the four texts pass
        self.assertIn("openComposer(a, null, { prefill: text + \": \" });", body)   # the two that need the "what" never send on the tap
        self.assertLess(body.index("openComposer("), body.index("api.addComment("))

    def test_archived_or_plain_items_never_ready(self):
        self.assertTrue(jobs.quick_reply_ready("the-desk-thu-dec-10-ab23", {}))
        self.assertFalse(jobs.quick_reply_ready("the-desk-thu-dec-10-ab23", {"archived": True}))
        self.assertFalse(jobs.quick_reply_ready("bill-3qqw", {}))


class TestRender(Base):
    def render_for(self, iid):
        r = self.client.get(f"{API}/items/{iid}/render")
        self.assertEqual(r.status_code, 200)
        return r.text

    def test_flag_only_on_dated_desk_items(self):
        _, desk, _ = self.publish("d.html", ROW_HTML, title="The Desk · Thu Dec 10")
        self.assertRegex(desk["id"], r"^the-desk-thu-dec-10-[a-z2-7]{4}$")
        _, decoy, _ = self.publish("e.html", ROW_HTML, title="The Desk · Route A annotated")
        self.assertTrue(decoy["id"].startswith("the-desk-route-a"))
        _, plain, _ = self.publish("f.html", ROW_HTML, title="Bill explainer")
        on = self.render_for(desk["id"])
        self.assertIn(FLAG, on)
        self.assertIn('classList.add("qr-ready")', on)
        self.assertLess(on.index(FLAG), on.index('data-artifact-hub="bridge"'))  # set before the bridge runs
        self.assertLess(on.index(FLAG), on.index("<body"))                      # and before the page's own scripts
        for other in (decoy, plain):
            doc = self.render_for(other["id"])
            self.assertNotIn(FLAG, doc, other["id"])
            self.assertNotIn('classList.add("qr-ready")', doc.split('data-artifact-hub="bridge"')[0], other["id"])

    def test_archived_desk_item_not_ready(self):
        _, desk, _ = self.publish("d.html", ROW_HTML, title="The Desk · Thu Dec 10")
        self.assertEqual(self.client.patch(f"{API}/items/{desk['id']}", json={"archived": True}).status_code, 200)
        self.assertNotIn(FLAG, self.render_for(desk["id"]))

    def test_capture_and_export_never_get_it(self):
        out, _ = render.compose(ROW_HTML.encode(), "the-desk-thu-dec-10-ab23", None, capture=True, quick_reply=True)
        self.assertNotIn(FLAG.encode(), out)
        out, _ = render.compose(ROW_HTML.encode(), "the-desk-thu-dec-10-ab23", None, quick_reply=False)
        self.assertNotIn(FLAG.encode(), out)
        self.assertIn(b'data-artifact-hub="bridge"', out)

    def test_bridge_only_acts_with_the_flag(self):
        js = render.BRIDGE_JS
        self.assertIn("!!window.__artifactHubQr", js)
        self.assertIn('send("qrsend"', js)
        self.assertIn("QR_GUARD_MS = 2000", js)
        # the contract's bug class: a touchend handler that kills the tap. The quick-reply path must never preventDefault.
        qr = re.sub(r"//[^\n]*", "", js[js.index("// ---- Desk quick replies ----"):js.index("function swallow")])  # code only
        self.assertNotIn("preventDefault", qr)
        self.assertNotIn("touchend", qr.lower())

    def test_catch_up_exception_is_scoped_and_never_prevents_default(self):
        js = render.BRIDGE_JS
        code = re.sub(r"//[^\n]*", "", js[js.index("function cuControl"):js.index("function rowText")])
        self.assertIn('"#cu, #cu-start"', code)                      # exactly the renderer's two ids
        self.assertIn("if (!QR_ON) return false;", code)             # only on a flagged Desk page
        self.assertNotIn("preventDefault", code)                      # never on touch (old phone bug)
        self.assertIn("function pageControl", code)
        for fn in ("function swallow", "function onClick", "function onTouchStart", "function onTouchEnd"):
            body = js[js.index(fn):js.index(fn) + 700]
            self.assertIn("pageControl(ev)", body, fn)                # all four comment-mode handlers let them through
        self.assertIn('toggle("ah-commenting"', js)                   # lifts the panel above the viewer's comment bar
        self.assertIn("html.ah-commenting #cu{bottom:", js)


class TestUndo(Base):
    def desk(self):
        _, meta, _ = self.publish("d.html", ROW_HTML, title="The Desk · Thu Dec 10")
        return meta["id"]

    def post(self, iid, text="Not now"):
        r = self.client.post(f"{API}/items/{iid}/comments", json={"anchor": {"selector": "#d0-t0-r1", "text": "Q1 text"}, "body": text, "send_to_agent": False})
        self.assertEqual(r.status_code, 201, r.text)
        self.assertIsNone(r.json()["job"])
        return r.json()["thread"]["id"]

    def threads(self, iid):
        return self.client.get(f"{API}/items/{iid}/comments").json()["threads"]

    def test_undo_removes_the_thread_and_logs_it(self):
        iid = self.desk()
        tid = self.post(iid)
        t = self.threads(iid)
        self.assertEqual([(x["messages"][0]["author"], x["messages"][0]["body"], x["anchor"]["selector"]) for x in t], [("owner", "Not now", "#d0-t0-r1")])
        r = self.client.delete(f"{API}/items/{iid}/comments/{tid}")
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json(), {"deleted": tid})
        self.assertEqual(self.threads(iid), [])
        self.assertIn("comment_deleted", [e["type"] for e in self.client.get(f"{API}/items/{iid}/activity").json()["events"]])

    def test_only_that_thread_goes(self):
        iid = self.desk()
        keep, gone = self.post(iid, "Already done"), self.post(iid, "Not now")
        self.assertEqual(self.client.delete(f"{API}/items/{iid}/comments/{gone}").status_code, 200)
        self.assertEqual([x["id"] for x in self.threads(iid)], [keep])

    def test_refused_once_hermes_answered(self):
        iid = self.desk()
        tid = self.post(iid)
        self.s.add_message(iid, tid, "Hermes: noted, left as is.", "hermes")
        r = self.client.delete(f"{API}/items/{iid}/comments/{tid}")
        self.assertEqual((r.status_code, r.json()["error"]), (409, "not_undoable"))
        self.assertEqual(len(self.threads(iid)), 1)

    def test_refused_when_the_hermes_prefix_is_in_the_body_only(self):
        iid = self.desk()
        tid = self.post(iid)
        self.s.add_message(iid, tid, "Hermes: done", "owner")  # the gate's own rule: a "Hermes:" body counts as Hermes
        self.assertEqual(self.client.delete(f"{API}/items/{iid}/comments/{tid}").status_code, 409)

    def test_refused_when_the_owner_added_more(self):
        iid = self.desk()
        tid = self.post(iid)
        self.client.post(f"{API}/items/{iid}/comments/{tid}/reply", json={"body": "and also this"})
        self.assertEqual(self.client.delete(f"{API}/items/{iid}/comments/{tid}").status_code, 409)
        self.assertEqual(len(self.threads(iid)), 1)

    def test_refused_when_a_job_exists_for_the_thread(self):
        iid = self.desk()
        tid = self.post(iid)
        self.s.create_job(iid, tid)
        self.assertEqual(self.client.delete(f"{API}/items/{iid}/comments/{tid}").status_code, 409)

    def test_not_for_ordinary_items(self):
        _, meta, _ = self.publish("b.html", ROW_HTML, title="Bill explainer")
        iid = meta["id"]
        tid = self.client.post(f"{API}/items/{iid}/comments", json={"anchor": None, "body": "hello"}).json()["thread"]["id"]
        r = self.client.delete(f"{API}/items/{iid}/comments/{tid}")
        self.assertEqual(r.status_code, 403)
        self.assertEqual(len(self.threads(iid)), 1)

    def test_unknown_thread_404_and_json_required(self):
        iid = self.desk()
        self.assertEqual(self.client.delete(f"{API}/items/{iid}/comments/t_nope").status_code, 404)
        r = self.client.delete(f"{API}/items/{iid}/comments/t_nope", headers={"content-type": "text/plain"})
        self.assertEqual(r.status_code, 415)

    def test_desk_comment_still_never_starts_a_generic_job(self):
        iid = self.desk()
        r = self.client.post(f"{API}/items/{iid}/comments", json={"anchor": None, "body": "x", "send_to_agent": True})
        self.assertEqual(r.status_code, 201)
        self.assertIsNone(r.json()["job"])  # routed_to_desk guard unchanged


if __name__ == "__main__":
    unittest.main()
