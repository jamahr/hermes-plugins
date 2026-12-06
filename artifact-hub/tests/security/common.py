"""Shared setup for the security regression tests.

The plugin under test is the one this file lives in, unless ``AH_PLUGIN_UNDER_TEST`` points at another checkout's
``plugin`` folder (that is how the tests are run against the pre-fix commit to show they fail there).
Everything is loopback only; no model calls (comment jobs use fakes).
"""
import http.server
import importlib.util
import json
import os
import shutil
import sys
import tempfile
import threading
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
PLUGIN = Path(os.environ.get("AH_PLUGIN_UNDER_TEST") or HERE.parents[1]).resolve()
FIX = HERE / "fixtures"
APP_FIX = HERE.parent / "fixtures"  # the app's own deck/chart/explainer fixtures


def _load(name, path, pkg=False):
    if name in sys.modules:
        return sys.modules[name]
    spec = importlib.util.spec_from_file_location(name, path, **({"submodule_search_locations": [str(Path(path).parent)]} if pkg else {}))
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


api = _load("ah_sec_plugin_api", PLUGIN / "dashboard" / "plugin_api.py")
from artifact_hub_core import export, jobs, paths, render, store as storemod  # noqa: E402
from artifact_hub_core.paths import Refused  # noqa: E402

from fastapi import FastAPI  # noqa: E402
from starlette.testclient import TestClient  # noqa: E402

_app = FastAPI()
_app.include_router(api.router, prefix="/api/plugins/artifact-hub")
API = "/api/plugins/artifact-hub"
JSON_H = {"content-type": "application/json"}
HTML = "<!doctype html><html><head><title>T One</title></head><body><h1 id='h'>Hello</h1></body></html>"


def has(mod, *names):
    return all(hasattr(mod, n) for n in names)


class Listener:
    """The attacker's server on 127.0.0.1: records every request it receives."""

    def __init__(self):
        outer = self
        self.hits = []

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _rec(self):
                n = int(self.headers.get("content-length") or 0)
                body = self.rfile.read(n).decode("utf-8", "replace") if n else ""
                outer.hits.append((self.command, self.path, body[:2000]))
                self.send_response(204)
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Access-Control-Allow-Headers", "*")
                self.end_headers()

            do_GET = do_POST = do_PUT = do_OPTIONS = _rec

        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.port = self.httpd.server_address[1]
        self.url = f"http://127.0.0.1:{self.port}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


class Base(unittest.TestCase):
    thumbs = False

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="ah-sec-", dir=os.environ.get("TMPDIR")))
        self.home, self.src, self.outside = self.tmp / "home", self.tmp / "src", self.tmp / "outside"
        for d in (self.home, self.src, self.outside):
            d.mkdir()
        self.saved = dict(os.environ)
        os.environ.update(HERMES_HOME=str(self.home), ARTIFACT_HUB_ROOT=str(self.home / "artifact-hub"),
                          ARTIFACT_HUB_ALLOWED_ROOTS=str(self.src), ARTIFACT_HUB_PUBLIC_BASE="https://example.test")
        if self.thumbs:
            os.environ.pop("ARTIFACT_HUB_NO_THUMBS", None)
        else:
            os.environ["ARTIFACT_HUB_NO_THUMBS"] = "1"
        paths.SETTINGS_OVERRIDE = {}
        jobs.set_runner(jobs.fake_runner)
        self.s = storemod.get_store()
        self.client = TestClient(_app, headers=JSON_H)

    def tearDown(self):
        jobs.wait_idle(5)
        jobs.set_runner(None)
        paths.SETTINGS_OVERRIDE = None
        os.environ.clear()
        os.environ.update(self.saved)
        shutil.rmtree(self.tmp, ignore_errors=True)

    def write(self, name, text=HTML, sub=None, base=None):
        d = (base or self.src) / sub if sub else (base or self.src)
        d.mkdir(parents=True, exist_ok=True)
        p = d / name
        p.write_text(text, encoding="utf-8")
        return p

    def publish(self, name="a.html", text=HTML, **kw):
        p = self.write(name, text)
        meta, created = self.s.publish(str(p), **kw)
        return p, meta, created

    def bump(self, p, text):
        p.write_text(text, encoding="utf-8")
        st = p.stat()
        os.utime(p, ns=(st.st_atime_ns, st.st_mtime_ns + 2_000_000_000))
