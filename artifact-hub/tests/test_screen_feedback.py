"""\"This screen isn't working\": POST /screen-feedback and artifact_hub_core/screen_feedback.py.

    PYTHONPATH=<hermes-agent checkout> python3 -I -m unittest discover -s tests -p 'test_screen_feedback.py' -v

Every test writes into a scratch feedback root and a scratch projects folder (HERMES_FEEDBACK_ROOT / HERMES_FEEDBACK_PROJECTS); the live logs are never
touched. The real-browser half (menu -> sheet -> frame snapshot -> POST -> picture) is the `flag-screen` journey in tests/webapp/journeys.cjs.
"""
import json
import os
import re
import stat
import threading
import unittest
from datetime import datetime, timezone
from pathlib import Path

from test_artifact_hub import API, Base
from artifact_hub_core import screen_feedback as sf
from artifact_hub_core.paths import Refused

FAKE_PNG = b"\x89PNG\r\n\x1a\nfake"
HTML = "<!doctype html><html><head><style>body{background:#fff}</style></head><body><h1>Server headroom</h1><p>Disk 91%</p></body></html>"


def body(**kw):
    b = {"surface": {"kind": "space", "id": "health-space", "title": "System health"}, "words": "I can't tell if this is good or bad",
         "chips": [], "state": {"hash": "#/s/health-space", "tab": "Memory", "sheet": "Server headroom", "scroll_y": 420,
                                "viewport": {"w": 390, "h": 844}, "frame": {"w": 390, "h": 700}, "theme": "dark", "device": "phone",
                                "data_time": "2026-12-13T21:40:00Z", "client_time": "2026-12-13T22:50:00Z"}}
    b.update(kw)
    return b


class Scratch(Base):
    def setUp(self):
        super().setUp()
        self.fb = self.tmp / "feedback-root"
        self.proj = self.tmp / "projects"
        for d in ("spaces/health", "spaces/family", "desk", "catchall", "mything"):
            (self.proj / d).mkdir(parents=True)
        self.fb.mkdir(parents=True)
        self.routes = {"spaces": {"health-space": {"log_dir": "spaces/health", "surface": "Health Space"}, "family-space": {"log_dir": "spaces/family", "surface": "Family Space"}},
                       "items": [{"match": "^the-desk-", "log_dir": "desk", "surface": "The Desk"}],
                       "default": {"log_dir": "catchall", "capture_dir": "catchall", "surface": "Screens with no feedback log of their own"}}
        (self.fb / "routes.json").write_text(json.dumps(self.routes))
        os.environ["HERMES_FEEDBACK_ROOT"] = str(self.fb)
        os.environ["HERMES_FEEDBACK_PROJECTS"] = str(self.proj)
        self.real_render = sf.default_renderer
        self.calls = []

        def fake(doc, size, dark, scroll):
            self.calls.append({"doc": doc, "size": size, "dark": dark, "scroll": scroll})
            return FAKE_PNG
        sf.default_renderer = fake

    def tearDown(self):
        for t in list(sf._THREADS):
            t.join(10)
        sf._THREADS.clear()
        sf.default_renderer = self.real_render
        super().tearDown()

    def post(self, b, **kw):
        return self.client.post(f"{API}/screen-feedback", content=json.dumps(b), **kw)

    def join(self):
        for t in list(sf._THREADS):
            t.join(10)

    def assert_nothing_written(self):
        self.assertFalse((self.fb / "outbox.jsonl").exists())
        self.assertEqual(list(self.proj.rglob("FEEDBACK.md")), [])
        self.assertEqual([p for p in self.proj.rglob("capture.json")], [])
        self.assertFalse((self.fb / "inbox").exists())

    def outbox(self):
        p = self.fb / "outbox.jsonl"
        return [json.loads(x) for x in p.read_text().splitlines()] if p.exists() else []


class TestClean(unittest.TestCase):
    def test_a_good_request_is_cleaned(self):
        c = sf.clean(body(chips=["Too much text"]))
        self.assertEqual((c["surface"]["kind"], c["surface"]["id"], c["words"], c["chips"]), ("space", "health-space", "I can't tell if this is good or bad", ["Too much text"]))
        self.assertEqual((c["state"]["tab"], c["state"]["sheet"], c["state"]["scroll_y"], c["state"]["theme"]), ("Memory", "Server headroom", 420, "dark"))

    def test_malformed_input_is_refused(self):
        bad = [None, [], "x", {}, body(extra=1), body(words=5), body(words="", chips=[]), body(chips=["made up reason"]),
               body(chips=["Too much text", "Too much text"]), body(chips="Too much text"),
               body(surface={"kind": "folder", "id": "a"}), body(surface={"kind": "item"}), body(surface={"kind": "item", "id": "../etc/passwd"}),
               body(surface={"kind": "item", "id": "a/b"}), body(surface={"kind": "item", "id": "a", "path": "/etc"}),
               body(state={"password": "x"}), body(state="x"), body(state={"scroll_y": "high"}), body(state={"scroll_y": True}),
               body(state={"viewport": {"w": 1}}), body(state={"selected": "x"}), body(state={"selected": ["a"] * 7}),
               body(snapshot="x"), body(snapshot={"html": 5}), body(snapshot={"html": "x", "evil": 1}),
               body(snapshot={"html": "x" * (sf.MAX_HTML + 1)}), body(snapshot={"scrolls": [[1, 1]]}), body(snapshot={"dark": "yes", "html": 3})]
        for b in bad:
            with self.assertRaises(Refused, msg=repr(b)[:100]):
                sf.clean(b)

    def test_caps(self):
        with self.assertRaises(Refused) as e:
            sf.clean(body(words="x" * (sf.MAX_WORDS + 1)))
        self.assertEqual(e.exception.status, 413)
        with self.assertRaises(Refused) as e:
            sf.clean(body(words="x" * (sf.MAX_WORDS * 5)))
        self.assertEqual(e.exception.status, 413)
        self.assertEqual(len(sf.clean(body(words="x" * sf.MAX_WORDS))["words"]), sf.MAX_WORDS)
        with self.assertRaises(Refused):
            sf.clean(body(state={"tab": "t" * 500}))

    def test_control_characters_are_dropped_but_newlines_kept_in_the_words(self):
        c = sf.clean(body(words="line one\r\nline\x00 two\x1b[31m\u2028end", state={"tab": "a\nb\x07c"}))
        self.assertEqual(c["words"], "line one\nline two[31mend")
        self.assertEqual(c["state"]["tab"], "a b c")

    def test_chips_alone_are_enough(self):
        self.assertEqual(sf.clean(body(words="", chips=[sf.CHIPS[0]]))["chips"], [sf.CHIPS[0]])

    def test_html_is_sanitized(self):
        dirty = ('<p onclick="x()" onmouseover=y()>a</p><script>alert(1)</script><iframe src="//e.com"></iframe><a href="javascript:alert(1)">b</a>'
                 '<meta http-equiv="refresh" content="0;url=//e.com"><base href="//e.com/"><object data="x"></object><img src=x onerror=z()>')
        out = sf.sanitize_html(dirty)
        for bad in ("<script", "alert(1)</", "<iframe", "onclick", "onmouseover", "onerror", "http-equiv", "<base", "<object", "javascript:"):
            self.assertNotIn(bad, out, bad)
        self.assertIn("<p", out)


class TestRoutes(Scratch):
    def test_spaces_route_by_id(self):
        r = sf.route_for("space", "health-space")
        self.assertEqual(r["log_dir"], (self.proj / "spaces/health").resolve() if False else self.proj.resolve() / "spaces/health")
        self.assertEqual(r["capture_dir"], r["log_dir"] / "feedback")
        self.assertEqual(r["surface"], "Health Space")

    def test_the_desk_and_the_hub_project_and_unknown(self):
        self.assertEqual(sf.route_for("item", "the-desk-2026-12-13-abcd")["log_dir"].name, "desk")
        self.assertEqual(sf.route_for("item", "some-page-abcd", {"project": "mything"})["log_dir"], self.proj.resolve() / "mything")
        r = sf.route_for("item", "some-page-abcd", {"project": "no-such-project"})
        self.assertEqual((r["log_dir"], r["capture_dir"]), (self.proj.resolve() / "catchall",) * 2)
        self.assertEqual(sf.route_for("space", "never-heard-of-it")["via"], "no route: catch-all")

    def test_routes_json_overrides_and_adds(self):
        (self.fb / "routes.json").write_text(json.dumps({"spaces": {"new-space": {"log_dir": "mything", "surface": "My thing"}},
                                                          "items": [{"id": "page-1", "log_dir": "mything"}]}))
        self.assertEqual(sf.route_for("space", "new-space")["surface"], "My thing")
        self.assertEqual(sf.route_for("item", "page-1")["log_dir"].name, "mything")

    def test_a_route_can_never_leave_the_projects_folder(self):
        outside = self.tmp / "outside"
        outside.mkdir()
        (self.proj / "link").symlink_to(outside)
        for bad in ("../outside", "/etc", "~/x", "mything/../../outside", "link", "link/sub", "a\x00b", ""):
            (self.fb / "routes.json").write_text(json.dumps({"spaces": {"evil": {"log_dir": bad}}}))
            r = sf.route_for("space", "evil")
            self.assertEqual(r["via"], "no route: catch-all", bad)
            self.assertEqual(r["log_dir"], self.fb / "inbox")
        (self.fb / "routes.json").write_text(json.dumps({"default": {"log_dir": "../outside"}}))     # a default that leaves the folder is ignored too
        self.assertEqual(sf.route_for("space", "nope")["log_dir"], self.fb / "inbox")
        (self.fb / "routes.json").write_text("not json")                                            # a broken map: everything lands in the inbox, nothing is lost
        r = sf.route_for("space", "health-space")
        self.assertEqual((r["via"], r["log_dir"]), ("no route: catch-all", self.fb / "inbox"))

    def test_no_map_at_all_still_files_somewhere(self):
        (self.fb / "routes.json").unlink()
        res = sf.file_report(body())
        self.assertTrue(Path(res["log"]).is_file())
        self.assertEqual(Path(res["log"]).parent, self.fb / "inbox")

    def test_a_hub_project_name_that_is_a_symlink_is_not_followed(self):
        outside = self.tmp / "outside2"
        outside.mkdir()
        (self.proj / "sneaky").symlink_to(outside)
        self.assertEqual(sf.route_for("item", "p-abcd", {"project": "sneaky"})["via"], "no route: catch-all")


class TestFiling(Scratch):
    def test_one_entry_in_the_skills_format_plus_capture_and_outbox(self):
        res = sf.file_report(body(chips=["Too much text"]), space_title="System health", now=datetime(2026, 12, 13, 23, 5, tzinfo=timezone.utc))
        log = self.proj.resolve() / "spaces/health/FEEDBACK.md"
        text = log.read_text()
        self.assertTrue(text.startswith("# Health Space: Andrew's screen feedback log\n\nEvery build round on this surface reads this file first."))
        self.assertIn("## 2026-12-13 18:05 ET (screen button, phone 390x844, dark)", text)
        self.assertRegex(text, r'(?m)^1\. \*\*System health\*\* \(Memory tab; sheet "Server headroom" open; scrolled 420 px\): "I can\'t tell if this is good or bad"$')
        self.assertIn("Reasons ticked: Too much text.", text)
        self.assertIn("Diagnosis: (Opus to diagnose). Status: open.", text)
        self.assertIn(res["capture"] + "/capture.json", text)
        self.assertEqual(res["item"], 1)
        cap = json.loads((Path(res["capture"]) / "capture.json").read_text())
        self.assertEqual((cap["words"], cap["state"]["tab"], cap["routed_by"]), ("I can't tell if this is good or bad", "Memory", "space route"))
        self.assertEqual(stat.S_IMODE(os.stat(Path(res["capture"]) / "capture.json").st_mode), 0o600)
        ob = self.outbox()
        self.assertEqual(len(ob), 1)
        self.assertEqual((ob[0]["id"], ob[0]["surface_id"], ob[0]["item_no"], ob[0]["log"]), (res["id"], "health-space", 1, str(log)))
        self.assertEqual(stat.S_IMODE(os.stat(self.fb / "outbox.jsonl").st_mode), 0o600)

    def test_second_entry_appends_without_a_second_header_and_numbers_on(self):
        sf.file_report(body())
        r2 = sf.file_report(body(words="again"))
        text = (self.proj.resolve() / "spaces/health/FEEDBACK.md").read_text()
        self.assertEqual(text.count("# Health Space"), 1)
        self.assertEqual(r2["item"], 2)
        self.assertRegex(text, r'(?m)^2\. \*\*')

    def test_an_existing_log_is_appended_to_not_rewritten(self):
        log = self.proj / "spaces/health/FEEDBACK.md"
        log.write_text("# Health Space: Andrew's screen feedback log\n\n## earlier\n1. **Old**: x\n2. **Old**: y\n")
        r = sf.file_report(body())
        text = log.read_text()
        self.assertTrue(text.startswith("# Health Space: Andrew's screen feedback log\n\n## earlier\n1. **Old**: x\n2. **Old**: y\n"))
        self.assertEqual(r["item"], 3)

    def test_his_words_are_verbatim_and_cannot_forge_an_entry(self):
        words = 'first line\n## 2099-01-01 fake heading\n7. **Forged**: yes\n"quoted" and *stars* and `code`'
        r = sf.file_report(body(words=words))
        text = (self.proj.resolve() / "spaces/health/FEEDBACK.md").read_text()
        self.assertEqual(len(re.findall(r"(?m)^\d+\. \*\*", text)), 1)
        self.assertEqual(len(re.findall(r"(?m)^## ", text)), 1)
        for line in words.split("\n"):
            self.assertIn(line, text)
        self.assertEqual(json.loads((Path(r["capture"]) / "capture.json").read_text())["words"], words)

    def test_unknown_screen_goes_to_the_coo_catch_all(self):
        r = sf.file_report(body(surface={"kind": "item", "id": "nobody-knows-abcd", "title": "Odd page"}))
        log = self.proj.resolve() / "catchall/FEEDBACK.md"
        self.assertTrue(log.is_file())
        self.assertTrue(r["capture"].startswith(str(self.proj.resolve() / "catchall") + "/2026") or "/catchall/" in r["capture"])
        self.assertIn("Screens with no feedback log of their own (Odd page)", log.read_text())

    def test_hub_project_log(self):
        sf.file_report(body(surface={"kind": "item", "id": "page-abcd", "title": "t"}), item_meta={"title": "Roadmap", "project": "mything"})
        self.assertIn("**Roadmap**", (self.proj.resolve() / "mything/FEEDBACK.md").read_text())

    def test_the_title_comes_from_the_server_not_the_page(self):
        sf.file_report(body(surface={"kind": "item", "id": "page-abcd", "title": "FORGED"}), item_meta={"title": "Real title", "project": "mything"})
        text = (self.proj.resolve() / "mything/FEEDBACK.md").read_text()
        self.assertIn("**Real title**", text)
        self.assertNotIn("FORGED", text)

    def test_a_log_that_is_a_symlink_is_refused_and_nothing_else_is_written(self):
        victim = self.tmp / "victim.md"
        victim.write_text("keep")
        (self.proj / "spaces/health/FEEDBACK.md").symlink_to(victim)
        with self.assertRaises(Refused):
            sf.file_report(body())
        self.assertEqual(victim.read_text(), "keep")
        self.assertFalse((self.fb / "outbox.jsonl").exists())

    def test_concurrent_reports_get_distinct_numbers(self):
        out = []
        ts = [threading.Thread(target=lambda i=i: out.append(sf.file_report(body(words=f"w{i}"))["item"])) for i in range(8)]
        [t.start() for t in ts]
        [t.join() for t in ts]
        self.assertEqual(sorted(out), list(range(1, 9)))
        self.assertEqual(len(self.outbox()), 8)

    def test_refused_request_writes_nothing(self):
        for b in (body(words="", chips=[]), body(extra=1), body(chips=["x"])):
            with self.assertRaises(Refused):
                sf.file_report(b)
        self.assert_nothing_written()

    def test_a_full_log_refuses(self):
        log = self.proj / "spaces/health/FEEDBACK.md"
        log.write_text("x" * (sf.MAX_LOG_BYTES + 1))
        with self.assertRaises(Refused) as e:
            sf.file_report(body())
        self.assertEqual(e.exception.status, 507)


class TestRoute(Scratch):
    def test_the_route_files_and_answers_in_plain_words(self):
        r = self.post(body())
        self.assertEqual(r.status_code, 201, r.text)
        j = r.json()
        self.assertEqual(j["message"], "Filed to Health Space feedback (item 1). Hermes will pick it up.")
        self.assertNotIn("_state", j)
        self.assertNotIn("_snapshot", j)
        self.assertEqual(len(self.outbox()), 1)

    def test_status_probe_and_health_feature(self):
        r = self.client.get(f"{API}/screen-feedback")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["chips"], list(sf.CHIPS))
        self.assertIn("screen-feedback", self.client.get(f"{API}/health").json()["features"])

    def test_it_demands_json_like_every_other_write_route(self):
        r = self.client.post(f"{API}/screen-feedback", content=json.dumps(body()), headers={"content-type": "text/plain"})
        self.assertEqual(r.status_code, 415)
        self.assert_nothing_written()

    def test_refusals_are_400_413_and_write_nothing(self):
        self.assertEqual(self.post(body(words="", chips=[])).status_code, 400)
        self.assertEqual(self.post(body(words="x" * 3000)).status_code, 413)
        self.assertEqual(self.post(body(snapshot={"html": "x" * (sf.MAX_HTML + 1)})).status_code, 413)
        self.assertEqual(self.post(body(surface={"kind": "item", "id": "../../etc"})).status_code, 400)
        self.assertEqual(self.client.post(f"{API}/screen-feedback", content="not json").status_code, 400)
        self.assertEqual(self.client.post(f"{API}/screen-feedback", content="[1]").status_code, 400)
        self.assertEqual(self.client.post(f"{API}/screen-feedback", content=b"x" * (4 * 1024 * 1024 + 1)).status_code, 413)
        self.assert_nothing_written()

    def test_a_hub_item_uses_its_own_title_and_project(self):
        _, meta, _ = self.publish()
        self.s.patch(meta["id"], {"title": "Quarterly numbers"})
        os.makedirs(self.proj / "desk", exist_ok=True)
        r = self.post(body(surface={"kind": "item", "id": meta["id"], "title": "x"}))
        self.assertEqual(r.status_code, 201, r.text)
        self.assertIn("Quarterly numbers", Path(r.json()["log"]).read_text())

    def test_the_picture_is_drawn_after_the_answer_at_the_frame_size_theme_and_scroll(self):
        snap = {"html": HTML, "sx": 0, "sy": 420, "vw": 390, "vh": 700, "dark": True}
        r = self.post(body(snapshot=snap))
        self.assertEqual(r.status_code, 201, r.text)
        cap = Path(r.json()["capture"])
        self.join()
        self.assertEqual((cap / "screen.png").read_bytes(), FAKE_PNG)
        self.assertEqual(stat.S_IMODE(os.stat(cap / "screen.png").st_mode), 0o600)
        self.assertEqual((self.calls[0]["size"], self.calls[0]["dark"], self.calls[0]["scroll"]), ((390, 700), True, (0, 420)))
        self.assertIn(b"Server headroom", self.calls[0]["doc"])
        self.assertIn("Picture: " + str(cap / "screen.png"), Path(r.json()["log"]).read_text())
        self.assertNotIn("<script", (cap / "screen.html").read_text())

    def test_a_scripted_page_copy_is_stored_without_its_scripts(self):
        r = self.post(body(snapshot={"html": HTML.replace("<p>", '<p onclick="steal()"><script>fetch("//e")</script>'), "vw": 390, "vh": 700}))
        self.join()
        saved = (Path(r.json()["capture"]) / "screen.html").read_text()
        self.assertNotIn("script", saved.lower())
        self.assertNotIn("onclick", saved)

    def test_a_failed_picture_leaves_a_note_and_the_report_stays_filed(self):
        def boom(*a):
            raise RuntimeError("chromium missing")
        sf.default_renderer = boom
        r = self.post(body(snapshot={"html": HTML, "vw": 390, "vh": 700}))
        self.assertEqual(r.status_code, 201)
        self.join()
        cap = Path(r.json()["capture"])
        self.assertFalse((cap / "screen.png").exists())
        self.assertIn("chromium missing", (cap / "screen.picture-error.txt").read_text())
        self.assertEqual(len(self.outbox()), 1)

    def test_a_page_that_sent_no_copy_is_redrawn_from_its_stored_version_and_the_log_says_so(self):
        _, meta, _ = self.publish()
        r = self.post(body(surface={"kind": "item", "id": meta["id"], "title": "x"}, state={"scroll_y": 120, "frame": {"w": 390, "h": 600}, "theme": "dark"}))
        self.assertEqual(r.status_code, 201, r.text)
        self.join()
        cap = Path(r.json()["capture"])
        self.assertEqual((cap / "screen.png").read_bytes(), FAKE_PNG)
        self.assertEqual((self.calls[0]["size"], self.calls[0]["dark"], self.calls[0]["scroll"]), ((390, 600), True, (0, 120)))
        log = Path(r.json()["log"]).read_text()
        self.assertIn("redrawn from the stored version of the page", log)
        self.assertIn("stored version", json.loads((cap / "capture.json").read_text())["picture"])

    def test_the_stored_version_is_not_used_when_the_live_copy_came_back(self):
        _, meta, _ = self.publish()
        r = self.post(body(surface={"kind": "item", "id": meta["id"], "title": "x"}, snapshot={"html": "<html><body>LIVE COPY</body></html>", "vw": 390, "vh": 700}))
        self.join()
        self.assertIn(b"LIVE COPY", self.calls[0]["doc"])
        self.assertNotIn("stored version", Path(r.json()["log"]).read_text())

    def test_a_space_has_no_stored_fallback(self):
        r = self.post(body())
        self.join()
        self.assertEqual(self.calls, [])

    def test_no_snapshot_means_no_picture_and_the_log_says_so(self):
        r = self.post(body())
        self.join()
        self.assertEqual(self.calls, [])
        self.assertIn("no page copy came back", Path(r.json()["log"]).read_text())

    def test_the_report_cannot_name_its_own_files(self):
        r = self.post(body(surface={"kind": "space", "id": "health-space", "title": "../../../../etc/cron.d/x"}, state={"hash": "../../x"}))
        self.assertEqual(r.status_code, 201)
        cap = Path(r.json()["capture"])
        self.assertTrue(str(cap).startswith(str(self.proj.resolve())))
        self.assertRegex(cap.name, r"^\d{8}-\d{6}-[0-9a-f]{4}$")

    def test_no_other_screen_feedback_route_can_write(self):
        paths_ = {(m, rt.path) for rt in api.router.routes for m in getattr(rt, "methods", ()) if "screen-feedback" in rt.path}
        self.assertEqual(paths_, {("GET", "/screen-feedback"), ("POST", "/screen-feedback")})


from test_artifact_hub import api  # noqa: E402

if __name__ == "__main__":
    unittest.main()
