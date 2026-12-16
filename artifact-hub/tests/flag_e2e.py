"""Real-browser proof of "This screen isn't working": menu -> sheet -> frame snapshot -> POST -> FEEDBACK.md entry -> picture.

    PYTHONPATH=<hermes-agent checkout> NODE_PATH=<node_modules with playwright-core> \\
    PATH=<node>/bin:$PATH python3 -I tests/flag_e2e.py [--width 390|1280] [--theme light|dark] [--shots DIR] [--space-source DIR]

Serves the REAL hub (dev_server: this plugin's API, static app, bridge, snapshot probe, the real hermes-spaces router) on a scratch store,
with a scratch feedback root (with its own routes.json) and a scratch projects folder (HERMES_FEEDBACK_ROOT / HERMES_FEEDBACK_PROJECTS), then drives it with
tests/flag_e2e.cjs (Playwright). A real Space can be copied in (--space-id/--space-source, read only) so the route map is exercised on it too; the default is the synthetic sample-space. The live feedback logs are never touched. Exit 0 only if every check passes.
"""
import argparse
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

DESK_HTML = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>The Desk Sun Dec 13</title>
<meta name="viewport" content="width=device-width, initial-scale=1"><style>
:root{color-scheme:light dark}body{margin:0;font:16px/1.5 system-ui,sans-serif;background:#fbfaf8;color:#1c1b19}
@media (prefers-color-scheme: dark){body{background:#161615;color:#f0efec}}
header{padding:20px}h1{margin:0;font-size:22px}table{border-collapse:collapse;width:100%}td,th{border-top:1px solid #8884;padding:10px 20px;text-align:left}
</style></head><body><header><h1>The Desk, Sunday Dec 13</h1><p>What needs you today</p></header>
<table><tr><th>#</th><th>Item</th><th>Status</th></tr>
<tr><td>1</td><td>Approve the public push</td><td>Waiting on you</td></tr>
<tr><td>2</td><td>Reply to the school form</td><td>Due tomorrow</td></tr>
<tr><td>3</td><td>Review the weekly report</td><td>Ready</td></tr></table>
<div style="height:1200px;padding:20px">Lower part of the page</div></body></html>"""


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--width", default="390")
    ap.add_argument("--theme", default="dark")
    ap.add_argument("--shots", default="")
    ap.add_argument("--only", default="")
    ap.add_argument("--mutate", default="", help="no-probe: the frames cannot answer the snapshot request (the run must FAIL: proves the checks bite)")
    ap.add_argument("--space-id", default="sample-space", help="id the Space is mounted under (and routed by)")
    ap.add_argument("--space-source", default="", help="a Space folder to copy (read only); default: the synthetic sample-space fixture")
    ap.add_argument("--space-surface", default="Sample Space", help="the surface name routes.json gives that Space")
    a = ap.parse_args()
    tmp = Path(tempfile.mkdtemp(prefix="ah-flag-", dir=os.environ.get("TMPDIR")))
    root, fb, proj, spaces = tmp / "store", tmp / "feedback-root", tmp / "projects", tmp / "spaces"
    for d in ("spaces/" + a.space_id, "desk", "catchall"):
        (proj / d).mkdir(parents=True)
    fb.mkdir(parents=True)
    (fb / "routes.json").write_text(json.dumps({
        "spaces": {a.space_id: {"log_dir": "spaces/" + a.space_id, "surface": a.space_surface}},
        "items": [{"match": "^the-desk-", "log_dir": "desk", "surface": "The Desk"}],
        "default": {"log_dir": "catchall", "capture_dir": "catchall", "surface": "Screens with no feedback log of their own"}}))
    os.environ.update(HERMES_FEEDBACK_ROOT=str(fb), HERMES_FEEDBACK_PROJECTS=str(proj), ARTIFACT_HUB_NO_THUMBS="1")
    if "ARTIFACT_HUB_TEST_SPACES_API" not in os.environ:
        os.environ["ARTIFACT_HUB_TEST_SPACES_API"] = os.path.expanduser("~/.hermes/plugins/hermes-spaces/dashboard/plugin_api.py")
    import dev_server
    import uvicorn
    port = free_port()
    root.mkdir()
    app, info = dev_server.build_app(root, dev_server.PLUGIN / "dashboard", port, True, spaces_root=spaces)
    if a.space_source:      # a real Space, copied (read only source) under the id the route map knows
        src = Path(a.space_source)
        dst = spaces / a.space_id
        (dst / "data").mkdir(parents=True)
        for name in ("space.json", "brief.json", "artifact.html", "needs-you.json"):
            if (src / name).is_file():
                shutil.copy2(src / name, dst / name)
        for name in ("latest.json", "history.jsonl"):
            if (src / "data" / name).is_file():
                shutil.copy2(src / "data" / name, dst / "data" / name)
    from artifact_hub_core import store
    if a.mutate == "no-probe":
        from artifact_hub_core import render as render_mod
        render_mod.SNAPSHOT_JS = ""
        sp = sys.modules["artifact_hub_plugin_api"]._spaces_module()
        sp._snapshot_js = lambda: ""
    s = store.get_store()
    seed = root / "seed"
    (seed / "desk.html").write_text(DESK_HTML, encoding="utf-8")
    desk, _ = s.publish(str(seed / "desk.html"), title="The Desk Sun Dec 13", origin={"session_id": "harness", "platform": "harness", "tool": "seed"})
    deck = next(i for i in s.list_items() if i["title"] == "Q4 roadmap deck")
    srv = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error"))
    threading.Thread(target=srv.run, daemon=True).start()
    time.sleep(1.5)
    cfg = {"base": f"http://127.0.0.1:{port}", "desk": desk["id"], "deck": deck["id"], "space": a.space_id, "space_surface": a.space_surface, "space_rel": "spaces/" + a.space_id, "feedback_root": str(fb), "projects": str(proj),
           "shots": a.shots or str(tmp / "shots"), "width": int(a.width), "theme": a.theme, "only": a.only}
    Path(cfg["shots"]).mkdir(parents=True, exist_ok=True)
    cfg_path = tmp / "cfg.json"
    cfg_path.write_text(json.dumps(cfg))
    node = shutil.which("node")
    r = subprocess.run([node, str(HERE / "flag_e2e.cjs"), str(cfg_path)], timeout=150)
    for t in list(__import__("artifact_hub_core.screen_feedback", fromlist=["x"])._THREADS):
        t.join(5)
    shutil.rmtree(tmp, ignore_errors=True) if r.returncode == 0 and not a.shots else print("scratch kept:", tmp)
    sys.exit(r.returncode)


if __name__ == "__main__":
    main()
