"""Space feedback: POST /spaces/{id}/feedback (Dismiss / Restore / standing rules from a Space page), validation and caps, nothing written
on a refusal, the render payload (`feedback` events, the bridge call only where the route is live), and a round trip into the Space's
own reader (school-monitor feedback.py, when present on this machine).

    PYTHONPATH=<hermes-agent checkout> python3 -m unittest discover -s tests -p 'test_space_feedback.py' -v

The real-browser half (page -> viewer -> POST -> file) is the `spaces-feedback` journey in tests/webapp/journeys.cjs.
"""
import importlib.util
import json
import os
import re
import stat
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from test_artifact_hub import API, Base, PLUGIN
from artifact_hub_core import space_feedback

RENDER = PLUGIN / "dashboard" / "spaces_render.py"
_spec = importlib.util.spec_from_file_location("spaces_render_feedback_test", RENDER)
renderer = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(renderer)

SID = "fam"
ITEM = "sch-missing-0123456789"
DITEM = "dig-flagged-abcdef0123"


class FeedbackBase(Base):
    def setUp(self):
        super().setUp()
        self.root = self.tmp / "spaces"
        self.space = self.root / SID
        (self.space / "data").mkdir(parents=True)
        (self.space / "space.json").write_text(json.dumps({"id": SID, "title": "Fam", "feedback": True}))
        (self.space / "artifact.html").write_text("<html><head></head><body>x</body></html>")
        (self.space / "data" / "latest.json").write_text(json.dumps({"kids_order": ["Alpha", "Bravo"], "awareness": {"kids": {}}}))
        os.environ["HERMES_SPACES_ROOT"] = str(self.root)
        self.log = self.space / "feedback.jsonl"

    def post(self, body, sid=SID, raw=None, ctype="application/json"):
        return self.client.post(f"{API}/spaces/{sid}/feedback", content=raw if raw is not None else json.dumps(body), headers={"content-type": ctype})

    def lines(self):
        return [json.loads(x) for x in self.log.read_text().splitlines()] if self.log.exists() else []


class TestRoute(FeedbackBase):
    def test_dismiss_writes_one_event_with_a_server_timestamp(self):
        r = self.post({"kid": "Alpha", "action": "dismiss", "item_id": ITEM, "sig": "missing", "note": "Handed in on paper"})
        self.assertEqual(r.status_code, 201, r.text)
        ev = self.lines()
        self.assertEqual(len(ev), 1)
        self.assertEqual({k: ev[0][k] for k in ("event", "kid", "item_id", "sig", "note", "source")},
                         {"event": "dismiss", "kid": "Alpha", "item_id": ITEM, "sig": "missing", "note": "Handed in on paper", "source": "phone"})
        self.assertRegex(ev[0]["ts"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")
        self.assertEqual(r.json()["events"], ev)

    def test_the_log_is_mode_600_and_appends(self):
        self.post({"kid": "Alpha", "action": "dismiss", "item_id": ITEM, "sig": "missing"})
        self.post({"kid": "Alpha", "action": "restore", "item_id": ITEM})
        self.assertEqual(stat.S_IMODE(os.stat(self.log).st_mode), 0o600)
        self.assertEqual([e["event"] for e in self.lines()], ["dismiss", "restore"])
        os.chmod(self.log, 0o644)                      # a loosened file is tightened by the next write
        self.post({"kid": "Alpha", "action": "restore", "item_id": ITEM})
        self.assertEqual(stat.S_IMODE(os.stat(self.log).st_mode), 0o600)

    def test_dismiss_with_a_rule_is_two_events_in_one_write(self):
        r = self.post({"kid": "Alpha", "action": "dismiss", "item_id": DITEM, "sig": "concern", "note": "Allowed now", "scope": "app:instagram", "label": "Stop flagging Instagram for Alpha"})
        self.assertEqual(r.status_code, 201, r.text)
        ev = self.lines()
        self.assertEqual([(e["event"], e["kid"]) for e in ev], [("dismiss", "Alpha"), ("rule_add", "Alpha")])
        self.assertEqual((ev[1]["scope"], ev[1]["note"], ev[1]["label"]), ("app:instagram", "Allowed now", "Stop flagging Instagram for Alpha"))
        self.assertEqual(ev[0]["ts"], ev[1]["ts"])

    def test_a_notice_rule_covers_every_kid(self):
        self.post({"kid": "Alpha", "action": "dismiss", "item_id": ITEM, "sig": "2026-12-18", "scope": "notice:picture-day"})
        self.assertEqual([(e["event"], e["kid"]) for e in self.lines()], [("dismiss", "Alpha"), ("rule_add", "*")])
        self.assertEqual(self.post({"kid": "*", "action": "rule_remove", "scope": "notice:picture-day"}).status_code, 201)
        self.assertEqual(self.lines()[-1]["kid"], "*")

    def test_restore_and_rule_remove(self):
        self.assertEqual(self.post({"kid": "Bravo", "action": "restore", "item_id": ITEM}).status_code, 201)
        self.assertEqual(self.post({"kid": "Bravo", "action": "rule_remove", "scope": "app:instagram"}).status_code, 201)
        self.assertEqual([(e["event"], e.get("scope")) for e in self.lines()], [("restore", None), ("rule_remove", "app:instagram")])

    def test_source_can_be_desktop_and_nothing_else(self):
        self.assertEqual(self.post({"kid": "Alpha", "action": "restore", "item_id": ITEM, "source": "desktop"}).status_code, 201)
        self.assertEqual(self.lines()[0]["source"], "desktop")
        self.assertEqual(self.post({"kid": "Alpha", "action": "restore", "item_id": ITEM, "source": "web"}).status_code, 400)

    def test_control_characters_and_line_breaks_cannot_split_a_log_line(self):
        self.post({"kid": "Alpha", "action": "dismiss", "item_id": ITEM, "sig": "x", "note": "a\u2028b\x00c\r\nd\u2029e"})
        raw = self.log.read_text()
        self.assertEqual(len(raw.splitlines()), 1)
        n = json.loads(raw)["note"]
        self.assertNotIn("\x00", n)
        self.assertNotIn("\u2028", n)
        self.assertIn("a", n)

    def test_unicode_notes_survive(self):
        self.post({"kid": "Alpha", "action": "dismiss", "item_id": ITEM, "sig": "x", "note": "Ça va très bien, 😀"})
        self.assertEqual(self.lines()[0]["note"], "Ça va très bien, 😀")


class TestRefusals(FeedbackBase):
    """A malformed or over-long request is refused AND nothing is written."""

    GOOD = {"kid": "Alpha", "action": "dismiss", "item_id": ITEM, "sig": "missing"}

    def refused(self, body, code, **kw):
        r = self.post(body, **kw)
        self.assertEqual(r.status_code, code, f"{body} -> {r.status_code} {r.text}")
        self.assertFalse(self.log.exists(), f"a refused request wrote the log: {body}")
        return r

    def test_over_long_note(self):
        self.refused(dict(self.GOOD, note="x" * 501), 413)
        self.refused(dict(self.GOOD, note="x" * 5000), 413)

    def test_exactly_500_is_fine(self):
        self.assertEqual(self.post(dict(self.GOOD, note="x" * 500)).status_code, 201)
        self.assertEqual(len(self.lines()[0]["note"]), 500)

    def test_over_long_label(self):
        self.refused(dict(self.GOOD, scope="app:x", label="y" * 141), 413)

    def test_unknown_fields_and_actions(self):
        self.refused(dict(self.GOOD, extra=1), 400)
        self.refused(dict(self.GOOD, action="delete"), 400)
        self.refused({k: v for k, v in self.GOOD.items() if k != "action"}, 400)
        self.refused(dict(self.GOOD, ts="2020-01-01T00:00:00Z"), 400)           # the server stamps time; a client cannot back-date

    def test_bad_kid(self):
        self.refused(dict(self.GOOD, kid="Mallory"), 400)
        self.refused(dict(self.GOOD, kid=""), 400)
        self.refused(dict(self.GOOD, kid=5), 400)
        self.refused(dict(self.GOOD, kid="*"), 400)                              # only a notice rule may cover every kid
        self.refused({"kid": "*", "action": "rule_add", "scope": "app:instagram"}, 400)

    def test_bad_item_sig_and_scope(self):
        for bad in ("nope", "../../etc/passwd", ITEM.upper(), ITEM + "0", "", None, 5):
            self.refused(dict(self.GOOD, item_id=bad), 400)
        for bad in ("a b", "x" * 41, "<script>", 5):
            self.refused(dict(self.GOOD, sig=bad), 400)
        for bad in ("whatever:x", "app:", "app:UPPER", "app:" + "a" * 61, "notice:", "item;rm", 5, ["app:x"]):
            self.refused(dict(self.GOOD, scope=bad), 400)
        self.refused({"kid": "Alpha", "action": "rule_add"}, 400)                # a rule needs a scope
        self.refused({"kid": "Alpha", "action": "rule_add", "scope": "item"}, 400)

    def test_restore_takes_nothing_else(self):
        self.refused({"kid": "Alpha", "action": "restore", "item_id": ITEM, "note": "n"}, 400)
        self.refused({"kid": "Alpha", "action": "restore", "item_id": ITEM, "scope": "app:x"}, 400)
        self.refused({"kid": "Alpha", "action": "rule_remove", "scope": "app:x", "item_id": ITEM}, 400)

    def test_wrong_types_and_bodies(self):
        self.refused(None, 400, raw="[1,2]")
        self.refused(None, 400, raw="not json")
        self.refused(None, 415, raw=json.dumps(self.GOOD), ctype="text/plain")
        self.refused(dict(self.GOOD, note=["a"]), 400)
        self.refused(dict(self.GOOD, note=5), 400)

    def test_space_must_exist_and_opt_in(self):
        self.refused(self.GOOD, 404, sid="nothere")
        self.refused(self.GOOD, 400, sid="Bad_Id")
        self.refused(self.GOOD, 400, sid="a" * 70)
        (self.space / "space.json").write_text(json.dumps({"id": SID, "title": "Fam"}))
        self.refused(self.GOOD, 403)
        (self.space / "space.json").write_text(json.dumps({"id": SID, "feedback": "true"}))
        self.refused(self.GOOD, 403)                                             # exactly true, not a truthy string

    def test_a_space_that_is_a_symlink_is_refused(self):
        link = self.root / "linked"
        link.symlink_to(self.space, target_is_directory=True)
        self.refused(self.GOOD, 404, sid="linked")

    def test_a_symlinked_log_is_refused_and_the_target_untouched(self):
        target = self.tmp / "elsewhere.txt"
        target.write_text("keep\n")
        self.log.symlink_to(target)
        r = self.post(self.GOOD)
        self.assertGreaterEqual(r.status_code, 400)
        self.assertEqual(target.read_text(), "keep\n")

    def test_a_full_log_refuses_more(self):
        self.log.write_bytes(b"\n" * (space_feedback.MAX_LOG_BYTES - 5))
        size = self.log.stat().st_size
        r = self.post(self.GOOD)
        self.assertEqual(r.status_code, 507, r.text)
        self.assertEqual(self.log.stat().st_size, size)

    def test_no_latest_json_means_no_known_kids(self):
        (self.space / "data" / "latest.json").unlink()
        self.refused(self.GOOD, 400)


class TestPayload(FeedbackBase):
    def render(self, **kw):
        return renderer.render_space_document(SID, theme="light", seen=None, **kw)

    def test_feedback_events_ride_in_the_payload(self):
        self.post({"kid": "Alpha", "action": "dismiss", "item_id": ITEM, "sig": "missing", "note": "n"})
        html = self.render()
        m = re.search(r"window\.SPACE=(\{.*?\});\(\(\)=>\{let last", html, re.S)
        data = json.loads(m.group(1).replace(r"\u003c", "<").replace(r"\u003e", ">").replace(r"\u0026", "&"))
        self.assertEqual([(e["event"], e["item_id"], e["note"]) for e in data["feedback"]], [("dismiss", ITEM, "n")])

    def test_bad_lines_and_non_text_fields_are_dropped(self):
        self.log.write_text("garbage\n" + json.dumps({"event": "dismiss", "kid": "Alpha", "ts": 5, "note": ["x"], "item_id": ITEM}) + "\n" + json.dumps([1]) + "\n" + json.dumps({"x": 1}) + "\n")
        html = self.render()
        m = re.search(r'"feedback": (\[.*?\])\}', html, re.S)
        self.assertEqual(json.loads(m.group(1)), [{"event": "dismiss", "kid": "Alpha", "item_id": ITEM}])

    def test_only_the_newest_thousand_events_are_sent(self):
        self.log.write_text("".join(json.dumps({"event": "restore", "kid": "Alpha", "item_id": ITEM, "ts": str(i)}) + "\n" for i in range(1500)))
        html = self.render()
        m = re.search(r'"feedback": (\[.*?\])\}', html, re.S)
        got = json.loads(m.group(1))
        self.assertEqual((len(got), got[-1]["ts"]), (1000, "1499"))

    def test_a_space_without_a_log_gets_an_empty_list(self):
        self.assertIn('"feedback": []', self.render())

    def test_the_bridge_call_exists_only_where_the_route_is_live_and_the_space_opted_in(self):
        self.assertIn("window.space.feedback=", self.render(feedback_route=True))
        self.assertNotIn("window.space.feedback=", self.render(), "an old server (no route) must not offer the call")
        self.assertNotIn("window.space.feedback=", self.render(feedback_route=False))
        (self.space / "space.json").write_text(json.dumps({"id": SID, "title": "Fam"}))
        self.assertNotIn("window.space.feedback=", self.render(feedback_route=True), "a Space that did not opt in")

    def test_the_bridge_is_valid_js_and_only_talks_to_its_parent(self):
        node = os.environ.get("NODE_BIN") or __import__("shutil").which("node")
        if not node:
            self.skipTest("no node")
        import subprocess
        import tempfile
        with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False) as f:
            f.write(renderer.BRIDGE_FEEDBACK)
        try:
            p = subprocess.run([node, "--check", f.name], capture_output=True, text=True)
            self.assertEqual(p.returncode, 0, p.stderr)
        finally:
            os.unlink(f.name)
        self.assertIn("e.source!==parent", renderer.BRIDGE_FEEDBACK)
        self.assertNotIn("fetch(", renderer.BRIDGE_FEEDBACK)
        self.assertNotIn("eval(", renderer.BRIDGE_FEEDBACK)

    def test_the_route_asks_the_renderer_for_the_bridge(self):
        """plugin_api's render route passes feedback_route=True (this process has the route); the desktop JSON bridge does not."""
        src = (PLUGIN / "dashboard" / "plugin_api.py").read_text()
        self.assertIn("feedback_route=True", src.split("def render_space(")[1].split("@route")[0])
        self.assertNotIn("feedback_route", src.split("def desktop_space_document(")[1])


SM = Path(os.environ.get("SCHOOL_MONITOR_DIR") or Path.home() / "projects" / "school-monitor")      # the Space's own reader; skipped when absent


@unittest.skipUnless((SM / "feedback.py").is_file(), "school-monitor is not on this machine")
class TestRoundTripIntoTheSpace(FeedbackBase):
    """write -> the Space's own reader (the collector's) -> page state: the route and the reader agree on every line they exchange."""

    def setUp(self):
        super().setUp()
        sys.path.insert(0, str(SM))
        self.addCleanup(lambda: sys.path.remove(str(SM)))
        import feedback as fb
        self.fb = fb

    def test_everything_the_route_writes_is_a_valid_event_for_the_reader(self):
        self.post({"kid": "Alpha", "action": "dismiss", "item_id": ITEM, "sig": "missing", "note": "n", "scope": "app:instagram", "label": "L"})
        self.post({"kid": "Alpha", "action": "restore", "item_id": ITEM})
        self.post({"kid": "Alpha", "action": "dismiss", "item_id": DITEM, "sig": "2026-12-18", "scope": "notice:picture-day"})
        self.post({"kid": "*", "action": "rule_remove", "scope": "notice:picture-day"})
        self.post({"kid": "Alpha", "action": "rule_remove", "scope": "new_app:chesskid.com"})
        got = self.fb.read_events(self.log)
        self.assertEqual(len(got), len(self.lines()), "the reader dropped an event the route wrote")
        self.assertEqual([e["event"] for e in got], ["dismiss", "rule_add", "restore", "dismiss", "rule_add", "rule_remove", "rule_remove"])

    def test_write_collect_read_page_state(self):
        sys.path.insert(0, str(SM / "tests"))
        self.addCleanup(lambda: sys.path.remove(str(SM / "tests")))
        import test_feedback as tf
        kids, it = tf.world()
        late, flagged = it["a_l"], it["a_f"]
        base = {k: v for k, v in kids.items()}
        self.assertEqual(self.post({"kid": "Alpha", "action": "dismiss", "item_id": late["id"], "sig": late["sig"], "note": "Teacher confirmed"}).status_code, 201)
        self.assertEqual(self.post({"kid": "Alpha", "action": "dismiss", "item_id": flagged["id"], "sig": flagged["sig"], "note": "Allowed now", "scope": "app:instagram",
                                    "label": "Stop flagging Instagram for Alpha"}).status_code, 201)
        res = self.fb.apply_feedback(base, self.fb.read_events(self.log))           # what the collector writes and the page recomputes
        self.assertNotIn(late["id"], [i["id"] for i in res["Alpha"]["areas"]["school"]["items"]])
        self.assertEqual(res["Alpha"]["areas"]["school"]["count"], base["Alpha"]["areas"]["school"]["count"] - 1)
        self.assertEqual([i["kind"] for i in res["Alpha"]["areas"]["digital"]["items"] if i["kind"] in ("flagged", "app_rising")], [])    # the rule hid the rising Instagram row too
        self.assertEqual(res["Charlie"]["areas"]["digital"]["count"], base["Charlie"]["areas"]["digital"]["count"], "Alpha's rule is not Charlie's")
        self.assertEqual([(r["scope"], r["note"]) for r in res["Alpha"]["rules"]], [("app:instagram", "Allowed now")])
        # restoring through the route brings the item back
        self.post({"kid": "Alpha", "action": "restore", "item_id": late["id"]})
        back = self.fb.apply_feedback(base, self.fb.read_events(self.log))
        self.assertIn(late["id"], [i["id"] for i in back["Alpha"]["areas"]["school"]["items"]])


class TestModuleRules(unittest.TestCase):
    """The cap numbers and shapes the Space's reader (school-monitor feedback.py) mirrors."""

    def test_constants(self):
        self.assertEqual((space_feedback.MAX_NOTE, space_feedback.MAX_LABEL), (500, 140))
        self.assertEqual(space_feedback.ACTIONS, ("dismiss", "restore", "rule_add", "rule_remove"))

    @unittest.skipUnless((SM / "feedback.py").is_file(), "school-monitor is not on this machine")
    def test_same_rules_on_both_sides(self):
        spec = importlib.util.spec_from_file_location("sm_feedback_pin", SM / "feedback.py")
        fb = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(fb)
        self.assertEqual(fb.MAX_NOTE, space_feedback.MAX_NOTE)
        self.assertEqual(fb.EVENT_TYPES, space_feedback.ACTIONS)
        self.assertEqual(fb.SOURCES, space_feedback.SOURCES)
        for rx_name in ("SCOPE_RX", "ITEM_ID_RX", "SIG_RX"):
            self.assertEqual(getattr(fb, rx_name).pattern, getattr(space_feedback, rx_name).pattern, rx_name)


if __name__ == "__main__":
    unittest.main()
