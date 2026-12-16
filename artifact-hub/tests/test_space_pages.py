"""Per-Space home-screen identity: every Space has its own entry page, name, icon and manifest (tests/webapp/make_space_pages.py).

iOS takes the icon and the name from the page open at "Add to Home Screen", so a hash route shared one identity. These tests check
the generated files are current, valid and distinct, that the page is served by the dashboard's own plugin-asset route, and that
every Space on this machine has them.

    PYTHONPATH=<hermes-agent checkout> python3 -m unittest discover -s tests -p 'test_space_pages.py' -v
"""
import asyncio
import hashlib
import importlib.util
import json
import os
import re
import struct
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
PLUGIN = HERE.parent
APP = PLUGIN / "dashboard" / "app"
SPACES_ROOT = Path(os.environ.get("HERMES_SPACES_ROOT") or Path.home() / ".hermes" / "spaces")

_spec = importlib.util.spec_from_file_location("make_space_pages_test", HERE / "webapp" / "make_space_pages.py")
gen = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(gen)


def png_size(path: Path):
    b = path.read_bytes()
    assert b[:8] == b"\x89PNG\r\n\x1a\n", f"{path} is not a PNG"
    return struct.unpack(">II", b[16:24])


def live_spaces():
    return [s["id"] for s in gen.spaces(SPACES_ROOT)]


class TestPublicCopy(unittest.TestCase):
    def test_the_public_sync_does_not_publish_this_machines_space_pages(self):
        """The generated pages carry this machine's Space names and icons; the public copy ships an empty list instead (scripts/ is absent in a published copy)."""
        sync = PLUGIN.parent / "scripts" / "sync_public.sh"
        if not sync.is_file():
            self.skipTest("scripts/ is not in this copy")
        text = sync.read_text()
        self.assertIn("--exclude '/dashboard/app/s/'", text)
        self.assertIn('"spaces": []', text)


@unittest.skipUnless((APP / "s" / "index.json").is_file() and (APP / "s" / "home-notes").is_dir(), "no generated Space pages in this copy (run tests/webapp/make_space_pages.py)")
class TestGenerated(unittest.TestCase):
    def test_committed_pages_are_what_the_script_writes(self):
        """The hub's index.html changing without a re-run (or a hand edit of a page) fails here."""
        self.assertEqual(gen.main(["--spaces", str(SPACES_ROOT), "--app", str(APP), "--check"]) if SPACES_ROOT.is_dir() else 0, 0,
                         "run: python3 tests/webapp/make_space_pages.py")

    def test_every_space_on_this_machine_has_its_own_icon_and_page(self):
        ids = live_spaces()
        if not ids:
            self.skipTest("no Spaces on this machine")
        for sid in ids:
            d = APP / "s" / sid
            for name, size in (("icon-180.png", (180, 180)), ("icon-512.png", (512, 512)), ("favicon-32.png", (32, 32))):
                self.assertTrue((d / name).is_file(), f"{sid}: no {name} (run tests/webapp/make_space_pages.py)")
                self.assertEqual(png_size(d / name), size, f"{sid}/{name}")
            self.assertTrue((d / "index.html").is_file() and (d / "manifest.json").is_file(), sid)

    def test_each_space_has_a_distinct_icon_and_none_is_the_hubs(self):
        ids = live_spaces() or ["home-notes", "system-health"]
        digests = {hashlib.sha256((APP / "s" / sid / "icon-180.png").read_bytes()).hexdigest(): sid for sid in ids if (APP / "s" / sid / "icon-180.png").is_file()}
        self.assertEqual(len(digests), len([s for s in ids if (APP / "s" / s / "icon-180.png").is_file()]), "two Spaces share one icon")
        self.assertNotIn(hashlib.sha256((APP / "icon-180.png").read_bytes()).hexdigest(), digests, "a Space has the hub's icon")

    def test_icons_use_their_own_colour_and_glyph(self):
        from PIL import Image
        fam, sysh = (Image.open(APP / "s" / s / "icon-180.png").convert("RGB") for s in ("home-notes", "system-health"))
        warm = fam.getpixel((10, 10))
        cool = sysh.getpixel((10, 10))
        self.assertGreater(warm[0], warm[2] + 60, f"home notes should be warm, corner {warm}")
        self.assertGreater(cool[2], cool[0] + 40, f"system health should be cool, corner {cool}")
        # the glyph is white and sits in the middle: readable down to 60 px
        for im in (fam, sysh):
            small = im.resize((60, 60))
            raw = small.tobytes()
            white = sum(1 for i in range(0, len(raw), 3) if min(raw[i:i + 3]) > 235)
            self.assertGreater(white, 150, "the glyph is too small to read at 60 px")
            self.assertLess(white, 1800, "the glyph fills the icon")
            self.assertGreater(min(im.getpixel((90, 90))), 200, "centre of the icon is the white glyph")

    def test_page_identity(self):
        for sid, title, short in (("home-notes", "Home Notes", "Home"), ("system-health", "System health", "Sys health")):
            html = (APP / "s" / sid / "index.html").read_text()
            self.assertIn(f"<title>{title}</title>", html)
            self.assertIn(f'<html lang="en" data-space="{sid}">', html)
            self.assertIn(f'<meta name="apple-mobile-web-app-title" content="{short}">', html)
            self.assertIn('<link rel="apple-touch-icon" href="icon-180.png">', html)
            self.assertIn('<link rel="icon" href="favicon-32.png" type="image/png" sizes="32x32">', html)
            self.assertIn('<link rel="manifest" href="manifest.json">', html)
            for ref in re.findall(r'(?:href|src)="([^"]+)"', html):
                if ref.startswith("../../"):
                    self.assertTrue((APP / "s" / sid / ref).resolve().is_file(), f"{sid}: {ref} does not resolve")
                elif not ref.startswith(("http", "#")):
                    self.assertTrue((APP / "s" / sid / ref).is_file(), f"{sid}: {ref} does not resolve")
            self.assertNotIn('content="Artifacts"', html)
            self.assertIn("apple-mobile-web-app-capable", html)
            self.assertIn("Content-Security-Policy", html)

    def test_the_hub_page_keeps_its_own_identity(self):
        hub = (APP / "index.html").read_text()
        self.assertIn("<title>Artifacts</title>", hub)
        self.assertNotIn("data-space", hub)

    def test_manifests_are_valid(self):
        for sid in ("home-notes", "system-health"):
            m = json.loads((APP / "s" / sid / "manifest.json").read_text())
            self.assertEqual(m["display"], "standalone")
            self.assertEqual(m["start_url"], f"./index.html#/s/{sid}")
            self.assertEqual(m["scope"], "./")
            self.assertTrue(m["name"] and 0 < len(m["short_name"]) <= 12)
            self.assertEqual(sorted(i["sizes"] for i in m["icons"]), ["180x180", "512x512"])
            for i in m["icons"]:
                self.assertEqual(i["type"], "image/png")
                self.assertTrue((APP / "s" / sid / i["src"]).is_file())
            self.assertNotEqual(m["name"], "Artifacts")

    def test_start_url_matches_the_viewer_route_and_the_viewer_reads_the_marker(self):
        js = (APP / "app.js").read_text()
        self.assertIn('getAttribute("data-space")', js)
        self.assertIn('"#/s/" + encodeURIComponent(SPACE_PAGE)', js)
        self.assertIn('"s/index.json"', js)       # the hub opens a Space's own page when it is listed
        self.assertNotIn('method: "HEAD"', js)    # the dashboard's static route is GET-only (HEAD is a 405 in the console)
        listing = json.loads((APP / "s" / "index.json").read_text())
        self.assertEqual(listing["spaces"], sorted(listing["spaces"]))
        for sid in live_spaces() or listing["spaces"]:
            self.assertIn(sid, listing["spaces"])

    def test_names_fit_under_an_icon(self):
        self.assertEqual(gen.short_name("x", "A Very Long Space Title"), "A Very Long")
        self.assertLessEqual(len(gen.short_name("y", "Superlongsingleword")), 12)

    def test_a_new_space_gets_a_stable_colour_and_a_letter(self):
        with tempfile.TemporaryDirectory() as td:
            root, app = Path(td) / "spaces", Path(td) / "app"
            (root / "garden-notes").mkdir(parents=True)
            (root / "garden-notes" / "space.json").write_text(json.dumps({"title": "Garden notes", "icon": "leaf"}))
            app.mkdir()
            (app / "index.html").write_text((APP / "index.html").read_text())
            self.assertEqual(gen.main(["--spaces", str(root), "--app", str(app)]), 0)
            self.assertEqual(png_size(app / "s" / "garden-notes" / "icon-180.png"), (180, 180))
            self.assertEqual(gen.main(["--spaces", str(root), "--app", str(app), "--check"]), 0)
            (app / "s" / "garden-notes" / "index.html").write_text("edited")
            self.assertEqual(gen.main(["--spaces", str(root), "--app", str(app), "--check"]), 1)


def _dashboard_route():
    """The dashboard's own plugin-asset route, or None when the Hermes checkout is not importable here."""
    try:
        from hermes_cli.web_routers import dashboard_ui as ui
    except Exception:  # noqa: BLE001
        return None
    return ui


class TestServedByTheDashboard(unittest.TestCase):
    """The page is served by the real route that serves the rest of the plugin's static app (suffix allow-list, traversal guard, consent gate
    patched to 'consented'): the HTML carries the Space's own title, touch icon and manifest; the manifest and icon fetch cleanly."""

    def setUp(self):
        if not (APP / "s" / "home-notes").is_dir():
            self.skipTest("no generated Space pages in this copy (run tests/webapp/make_space_pages.py)")
        self.ui = _dashboard_route()
        if self.ui is None:
            self.skipTest("hermes_cli is not importable (set PYTHONPATH to a Hermes checkout)")
        plugin = {"name": "artifact-hub", "_dir": str(PLUGIN / "dashboard")}
        self.patches = [unittest.mock.patch.object(self.ui, "_get_dashboard_plugins", lambda *a, **k: [plugin]),
                        unittest.mock.patch.object(self.ui, "_plugin_consent_withheld", lambda *a, **k: False)]
        for p in self.patches:
            p.start()
            self.addCleanup(p.stop)

    def get(self, path):
        async def run():
            try:
                return await self.ui.serve_plugin_asset("artifact-hub", path)
            except Exception as exc:  # noqa: BLE001 - HTTPException
                return exc
        return asyncio.run(run())

    def test_html_manifest_and_icons_are_served(self):
        for sid, title in (("home-notes", "Home Notes"), ("system-health", "System health")):
            r = self.get(f"app/s/{sid}/index.html")
            self.assertTrue(hasattr(r, "path"), f"{sid}: {r!r}")
            self.assertEqual(r.media_type, "text/html")
            html = Path(r.path).read_text()
            self.assertIn(f"<title>{title}</title>", html)
            self.assertIn('rel="apple-touch-icon" href="icon-180.png"', html)
            self.assertIn('rel="manifest" href="manifest.json"', html)
            m = self.get(f"app/s/{sid}/manifest.json")
            self.assertEqual(m.media_type, "application/json")
            self.assertEqual(json.loads(Path(m.path).read_text())["start_url"], f"./index.html#/s/{sid}")
            i = self.get(f"app/s/{sid}/icon-180.png")
            self.assertEqual(i.media_type, "image/png")
            self.assertEqual(png_size(Path(i.path)), (180, 180))
            self.assertEqual(r.headers["cache-control"], "no-store, no-cache, must-revalidate")

    def test_other_files_in_the_folder_are_not_a_hole(self):
        self.assertNotIn(self.get("app/s/home-notes/../../../plugin_api.py").__class__.__name__, ("FileResponse",))
        r = self.get("app/s/nothere/index.html")
        self.assertFalse(hasattr(r, "path"))


import unittest.mock  # noqa: E402  (used by TestServedByTheDashboard)

if __name__ == "__main__":
    unittest.main()
