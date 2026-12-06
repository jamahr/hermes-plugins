"""Acceptance 3: ONE real comment job (one model call) on a fixture copy in a temp root. Not part of unittest discover.

    python plugin/tests/real_job_acceptance.py     # prints the job JSON, the reply, and the version diff
"""
import difflib
import importlib.util
import json
import os
import shutil
import sys
import tempfile
import time
from pathlib import Path

PLUGIN = Path(__file__).resolve().parent.parent
root = Path(tempfile.mkdtemp(prefix="ah-real-", dir=os.environ.get("TMPDIR")))
src = root / "src"
src.mkdir()
os.environ.update(ARTIFACT_HUB_ROOT=str(root / "store"), ARTIFACT_HUB_ALLOWED_ROOTS=str(src), ARTIFACT_HUB_NO_THUMBS="1")
spec = importlib.util.spec_from_file_location("artifact_hub_core", PLUGIN / "artifact_hub_core" / "__init__.py",
                                              submodule_search_locations=[str(PLUGIN / "artifact_hub_core")])
core = importlib.util.module_from_spec(spec)
sys.modules["artifact_hub_core"] = core
spec.loader.exec_module(core)
from artifact_hub_core import jobs, store  # noqa: E402

page = src / "deck.html"
shutil.copy(PLUGIN / "tests" / "fixtures" / "deck.html", page)
s = store.get_store()
meta, _ = s.publish(str(page), origin={"session_id": None, "platform": "acceptance", "tool": "script"})
thread = s.add_thread(meta["id"], {"selector": "#deck-title", "text": "Q4 roadmap", "xpct": 0.3, "ypct": 0.5,
                                   "snippet": '<h1 id="deck-title">Q4 roadmap</h1>'}, "make the title red")
t0 = time.time()
job = jobs.start(s, meta["id"], thread["id"])
while time.time() - t0 < 420:
    j = s.get_job(meta["id"], job["id"])
    if j["status"] not in ("queued", "running"):
        break
    time.sleep(2)
j = s.get_job(meta["id"], job["id"])
print("JOB JSON:", json.dumps(j, indent=1))
print("elapsed_s:", round(time.time() - t0, 1))
m2 = s.meta(meta["id"])
print("current_version:", m2["current_version"], "versions:", json.dumps(s.versions(meta["id"])))
a = s.read_snapshot(meta["id"], 1).decode()
b = s.read_snapshot(meta["id"], m2["current_version"]).decode()
print("HTML CHANGED:", a != b)
print("".join(difflib.unified_diff(a.splitlines(True), b.splitlines(True), "v1", f"v{m2['current_version']}", n=0)))
print("thread:", json.dumps(s.get_thread(meta["id"], thread["id"])["messages"], indent=1))
print("events:", json.dumps(s.activity(meta["id"])[:6]))
print("ROOT", root)
