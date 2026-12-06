"""Browser-level security regression tests (Playwright via node, the real dev harness, loopback only, no model calls).

Starts ``dev_server.py`` of the plugin under test on 127.0.0.1:9862 (fake jobs, a real hermes-spaces router with fake runners), an
"attacker" listener, publishes the hostile fixtures, drives a browser and asserts what did and did not happen.

Needs (each missing piece skips the whole class):
  NODE_BIN                       node binary (default: ``node`` on PATH)
  NODE_PATH                      a node_modules folder containing ``playwright``
  ARTIFACT_HUB_TEST_SPACES_API   path of a hermes-spaces ``dashboard/plugin_api.py``
  CHROME_BIN or PLAYWRIGHT_BROWSERS_PATH   a Chromium binary, or Playwright's browsers folder (default ~/.cache/ms-playwright)
  (Node >= 20 is required by Playwright)
    PYTHONPATH=<hermes-agent checkout> python3 -m unittest discover -s tests/security
"""
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request
from pathlib import Path

from common import FIX, PLUGIN, Listener

HERE = Path(__file__).resolve().parent
NODE = os.environ.get("NODE_BIN") or shutil.which("node") or ""
NODE_PATH = os.environ.get("NODE_PATH") or ""
PORT = int(os.environ.get("AH_SEC_PORT", "9862"))
SPACES_API = os.environ.get("ARTIFACT_HUB_TEST_SPACES_API") or ""
SPACE_ID = "sample-space"
SPACE_SOURCE = PLUGIN / "tests" / "fixtures" / SPACE_ID


def req(method, url, body=None):
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(r, timeout=20) as resp:
        return json.loads(resp.read() or b"{}")


class TestBrowser(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not (NODE and Path(NODE).exists() and NODE_PATH and (Path(NODE_PATH) / "playwright").exists()):
            raise unittest.SkipTest("node + playwright not available (set NODE_BIN and NODE_PATH)")
        chrome = os.environ.get("CHROME_BIN")
        pw_dir = os.environ.get("PLAYWRIGHT_BROWSERS_PATH") or os.path.expanduser("~/.cache/ms-playwright")
        if not ((chrome and Path(chrome).is_file()) or Path(pw_dir).is_dir()):
            raise unittest.SkipTest("no Chromium available (set CHROME_BIN to a Chromium binary, or PLAYWRIGHT_BROWSERS_PATH to a Playwright browsers folder)")
        if not (SPACES_API and Path(SPACES_API).is_file()):
            raise unittest.SkipTest("no hermes-spaces router (set ARTIFACT_HUB_TEST_SPACES_API to its dashboard/plugin_api.py)")
        if not SPACE_SOURCE.is_dir():
            raise unittest.SkipTest("the sample-space fixture is missing")
        cls.tmp = Path(tempfile.mkdtemp(prefix="ah-secbrowser-", dir=os.environ.get("TMPDIR")))
        cls.L = Listener()
        root, spaces = cls.tmp / "root", cls.tmp / "spaces"
        seed = root / "seed"
        seed.mkdir(parents=True)
        # the disposable Space the harness serves: a copy of the sample-space fixture with a hostile artifact.html
        t = spaces / SPACE_ID
        t.mkdir(parents=True)
        for name in ("space.json", "brief.json"):
            shutil.copy2(SPACE_SOURCE / name, t / name)
        for name in ("data", "versions"):
            if (SPACE_SOURCE / name).is_dir():
                shutil.copytree(SPACE_SOURCE / name, t / name, symlinks=True)
        brief = json.loads((t / "brief.json").read_text())
        brief["items"] = [{"title": "Synthetic harness fix", "status": "warn", "detail": "Safe test fixture.", "fix_summary": "Fake repair",
                           "effort": "one minute", "approve": "I approve a fake local job. Change nothing."}]
        brief["decision"] = {"call": "act", "headline": "Test approval", "effort": "one minute", "cost_of_waiting": "None in this test"}
        (t / "brief.json").write_text(json.dumps(brief))
        h = 0x811C9DC5  # hermes-spaces' fnv1a of the approval text: the key a page must know to approve (it can read it from its own data)
        for b in brief["items"][0]["approve"].encode():
            h = ((h ^ b) * 0x01000193) & 0xFFFFFFFF
        (t / "artifact.html").write_text((FIX / "evil-space" / "artifact.html").read_text().replace("@@KEY@@", f"{h:08x}"))
        # hostile artifact + its siblings
        for n in ("secret.json", "config.js"):
            shutil.copy2(FIX / n, seed / n)
        (seed / "evil_frame.html").write_text((FIX / "evil_frame.html").read_text().replace("@@L@@", cls.L.url).replace("@@PORT@@", str(cls.L.port)))
        log = open(cls.tmp / "harness.log", "w")
        env = dict(os.environ, PYTHONUNBUFFERED="1")
        cls.srv = subprocess.Popen([sys.executable, str(PLUGIN / "tests" / "dev_server.py"), str(PORT), "--fake-jobs", "--root", str(root),
                                    "--spaces-root", str(spaces)], stdout=log, stderr=subprocess.STDOUT, env=env, start_new_session=True)
        cls.base = f"http://127.0.0.1:{PORT}"
        for _ in range(100):
            try:
                req("GET", cls.base + "/api/plugins/artifact-hub/health")
                break
            except Exception:  # noqa: BLE001
                time.sleep(0.2)
        else:
            cls.tearDownClass()
            raise RuntimeError("harness did not start: " + (cls.tmp / "harness.log").read_text()[-600:])
        api = cls.base + "/api/plugins/artifact-hub"
        cls.evil = req("POST", api + "/publish", {"path": str(seed / "evil_frame.html")})["id"]
        cls.expl = next(i["id"] for i in req("GET", api + "/items")["items"] if "bill" in i["title"].lower())
        env = dict(os.environ, NODE_PATH=NODE_PATH)
        out = subprocess.run([NODE, str(HERE / "browser_regress.cjs"), cls.base, cls.evil, cls.expl], capture_output=True, text=True, env=env, timeout=150)
        if out.returncode:
            cls.tearDownClass()
            if "Executable doesn't exist" in out.stderr or "playwright install" in out.stderr or "requires Node.js" in out.stderr:
                raise unittest.SkipTest("Playwright could not start a browser (set CHROME_BIN to a Chromium binary or PLAYWRIGHT_BROWSERS_PATH to its browsers folder; Node >= 20 is required): " + out.stderr[-200:].strip())
            raise RuntimeError("browser script failed: " + out.stderr[-800:])
        cls.r = json.loads(out.stdout.strip().splitlines()[-1])

    @classmethod
    def tearDownClass(cls):
        try:
            os.killpg(cls.srv.pid, signal.SIGTERM)
            cls.srv.wait(10)
        except Exception:  # noqa: BLE001
            pass
        if getattr(cls, "L", None):
            cls.L.close()
        shutil.rmtree(cls.tmp, ignore_errors=True)

    # ---- F3: what the frame could send out
    def test_f3_hostile_frame_reaches_no_server(self):
        self.assertTrue(self.r["f3"]["frame_loaded"])
        self.assertEqual(self.r["f3"]["external_requests"], 0)
        self.assertEqual(self.L.hits, [], "the frame's fetch/XHR/image/script/css/form/WebSocket requests must all be blocked: " + str(self.L.hits)[:300])

    # ---- F7: the frame cannot drive the viewer
    def test_f7_frame_cannot_toggle_modes_open_the_composer_or_inject_css(self):
        f = self.r["f7"]
        self.assertFalse(f["comment_mode_toggled_by_frame"])
        self.assertFalse(f["present_toggled_by_frame"])
        self.assertFalse(f["composer_opened_by_frame"])
        self.assertEqual(f["injected_overlay"], 0)
        self.assertIsNone(f["virt_style"])
        self.assertFalse(f["panel_opened_by_forged_pin"])

    # ---- F1: the error banner no longer speaks for the user
    def test_f1_error_banner_only_fills_the_ask_box(self):
        f = self.r["f1"]
        self.assertTrue(f["banner"], "the page's error still shows a banner")
        self.assertEqual(f["threads_after_click"], f["threads_before"], "one click must not create a thread or a job")
        self.assertIn("page reported this error", f["ask_box"] or "")

    # ---- F5
    def test_f5_html_export_is_a_server_download_not_a_blob(self):
        f = self.r["f5"]
        self.assertNotIn("text/html", f["blob_types"])
        self.assertEqual(f["blob_types"], [])
        self.assertTrue((f["download"] or "").endswith(".html"), f)
        self.assertIn("/export?fmt=html", f["url"] or "")

    # ---- F6
    def test_f6_space_cannot_ask_or_approve_by_itself(self):
        f = self.r["f6"]
        self.assertEqual(f["asks_without_click"], 0)
        self.assertEqual(f["jobs_without_click"], 0)
        self.assertTrue(f["dialog_open"], "the approval dialog may open (confirm only)")
        self.assertIn("run the approved cleanup job", f["ask_box"] or "")
        self.assertEqual(f["jobs_after_synthetic_click"], 0, "a script click on Run it must do nothing")
        self.assertEqual(f["jobs_after_real_click"], 1, "a real tap runs it")
        self.assertEqual(f["asks_after_synthetic_click"], 0)
        self.assertEqual(f["asks_after_real_click"], 1)

    # ---- UX leftovers
    def test_ux_a_active_thread_is_outlined_and_quotes_its_anchor(self):
        a = self.r["ux_a"]
        self.assertEqual((a["outline"]["w"], a["outline"]["style"]), ("2px", "solid"))
        self.assertEqual(a["outline_after_2s"]["style"], "none")
        self.assertIn("How a bill becomes law", a["quote"])

    def test_ux_b_collapsed_row_shows_author_preview_and_reply_count(self):
        t = self.r["ux_b"]["row_text"]
        self.assertIn("Make this heading bigger", t)   # the thread's own title stays
        self.assertIn("Hermes:", t)                    # who spoke last
        self.assertIn("Done (fake)", t)                # one-line preview of that message
        self.assertIn("2 replies", t)

    def test_ux_c_card_thumbnail_fills_from_the_top_left(self):
        c = self.r["ux_c"]
        self.assertIsNotNone(c, "no thumbnail on the card")
        card, img = c["card"], c["img"]
        self.assertEqual(c["natural"], [600, 375])  # the 1200x750 capture, scaled for the card
        self.assertAlmostEqual(img[0], card[0], delta=2)       # no left offset (2 px = the card's own border)
        self.assertAlmostEqual(img[1], card[1], delta=2)       # starts at the top
        self.assertGreaterEqual(img[2], card[2] - 3)           # scaled to the card width, no letterbox bars
        self.assertGreaterEqual(img[3], card[3] - 3)
        self.assertEqual(c["pos"], "0% 0%")                    # top-left anchored, so any card shape shows the top of the page from the left edge


if __name__ == "__main__":
    unittest.main()
