"""Runs tests/renderer/renderer.cjs: the checkout's own desktop/plugin.js in a real Chromium page against the real plugin API.

Needs Node 18+ (20+ recommended), Playwright and a Chromium (see README "Tests"); skipped with the stated reason when any is
missing. Every case must pass, and the case count must be the expected one (a run that silently skipped cases fails)."""
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent


def test_renderer_cases_all_pass():
    node = shutil.which("node")
    if not node:
        pytest.skip("node is not on PATH (needed only for the renderer tests)")
    env = dict(os.environ)
    env.setdefault("HERMES_PYTHON", sys.executable)  # needs fastapi + uvicorn (requirements-dev.txt); skipped with a reason otherwise
    r = subprocess.run([node, str(ROOT / "tests" / "renderer" / "renderer.cjs")], capture_output=True, text=True, env=env, timeout=280, cwd=str(ROOT))
    out = r.stdout + r.stderr
    m = re.search(r"^SKIPPED renderer: (.*)$", out, re.M)
    if m:
        pytest.skip(m.group(1))
    m = re.search(r"^SUMMARY renderer: (\d+)/(\d+) cases passed \(expected (\d+)\)$", out, re.M)
    assert m, out[-1500:]
    passed, ran, expected = map(int, m.groups())
    fails = [ln for ln in out.splitlines() if ln.startswith("FAIL")]
    assert not fails, "\n".join(fails)
    assert passed == ran == expected and r.returncode == 0, out[-1500:]
