"""Real-browser touch regression test of the injected bridge (mobile-emulated headless Chromium over CDP).

    PYTHONPATH=<dir with playwright> python plugin/tests/bridge_touch_smoke.py [--bridge PATH]

Embeds /items/{id}/render in a sandboxed iframe (like the viewer) at 390x844 with touch emulation, turns comment mode on
with the viewer's postMessage, then checks: a finger tap picks exactly once (selector for the tapped element, no link
navigation); a drag (scroll) does not pick and still scrolls; a mouse click still picks once; outside comment mode a tap
picks nothing. ``--bridge PATH`` swaps in another bridge.js (to prove the test fails on the old one).
"""
import argparse
import asyncio
import glob
import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

import websockets

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
CHROME = sorted(glob.glob(os.path.expanduser("~/.cache/ms-playwright/chromium_headless_shell-*/*/chrome-headless-shell")))[-1]
W, H = 390, 844


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


async def main(bridge):
    import dev_server, uvicorn
    root = Path(tempfile.mkdtemp(prefix="ah-touch-", dir=os.environ.get("TMPDIR")))
    port = free_port()
    os.environ["ARTIFACT_HUB_NO_THUMBS"] = "1"
    app, seeded = dev_server.build_app(root, dev_server.PLUGIN / "dashboard", port, True)
    if bridge:  # render.py reads bridge.js at import: swap the module's copy
        mods = [m for n, m in list(sys.modules.items()) if n.endswith("render") and hasattr(m, "BRIDGE_JS")]
        assert mods, "render module not found"
        for m in mods:
            setattr(m, "BRIDGE_JS", Path(bridge).read_text(encoding="utf-8"))
    srv = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error"))
    threading.Thread(target=srv.run, daemon=True).start()
    time.sleep(1)
    expl = next(i for i in seeded if "bill" in i["id"])["id"]
    parent = root / "parent.html"
    parent.write_text(f"""<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><body style="margin:0">
      <iframe id=f sandbox="allow-scripts allow-popups allow-modals allow-forms allow-downloads" referrerpolicy="no-referrer"
      style="width:{W}px;height:{H}px;border:0;display:block" src="http://127.0.0.1:{port}/api/plugins/artifact-hub/items/{expl}/render"></iframe>
      <script>window.msgs=[];addEventListener('message',e=>{{if(e.source===f.contentWindow&&e.data&&e.data.source==='artifact-hub')msgs.push(e.data)}});
      window.post=m=>f.contentWindow.postMessage(Object.assign({{source:'artifact-hub'}},m),'*');</script>""")
    cport = free_port()
    prof = tempfile.mkdtemp(prefix="ahchrome-", dir=os.environ.get("TMPDIR"))
    proc = subprocess.Popen([CHROME, f"--remote-debugging-port={cport}", f"--user-data-dir={prof}", "--no-sandbox", "--hide-scrollbars", "about:blank"],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    r = {}
    ws_url = None
    try:
        for _ in range(50):
            try:
                tabs = json.load(urllib.request.urlopen(f"http://127.0.0.1:{cport}/json")); ws_url = next(t["webSocketDebuggerUrl"] for t in tabs if t["type"] == "page"); break
            except Exception:
                time.sleep(0.2)
        async with websockets.connect(ws_url, max_size=64 * 1024 * 1024) as ws:
            n = 0
            async def cmd(method, **params):
                nonlocal n
                n += 1; await ws.send(json.dumps({"id": n, "method": method, "params": params}))
                while True:
                    m = json.loads(await ws.recv())
                    if m.get("id") == n: return m.get("result", {})
            async def ev(expr):
                res = await cmd("Runtime.evaluate", expression=expr, returnByValue=True, awaitPromise=True)
                return res.get("result", {}).get("value")
            async def picks():
                return [m for m in json.loads(await ev("JSON.stringify(msgs)")) if m["type"] == "pick"]
            async def touch(kind, pts):
                await cmd("Input.dispatchTouchEvent", type=kind, touchPoints=[{"x": x, "y": y, "id": 1} for x, y in pts])

            await cmd("Emulation.setDeviceMetricsOverride", width=W, height=H, deviceScaleFactor=1, mobile=True)  # dsf=2 mis-scales the out-of-process iframe in headless: keep 1
            await cmd("Emulation.setTouchEmulationEnabled", enabled=True, maxTouchPoints=5)
            await cmd("Page.enable")
            await cmd("Page.navigate", url=f"file://{parent}")
            await asyncio.sleep(3)
            r["ready"] = [m for m in json.loads(await ev("JSON.stringify(msgs)")) if m["type"] == "ready"]
            async def center(sel):   # the iframe is out-of-process, so ask the bridge itself where an element is (pin -> anchors rect)
                await ev("msgs.length=0; post({type:'pins',pins:[{tid:'t_1',n:1,anchor:{selector:%s,text:'',xpct:.5,ypct:.5},status:'open'}],showResolved:false})" % json.dumps(sel))
                await asyncio.sleep(0.5)
                an = [m for m in json.loads(await ev("JSON.stringify(msgs)")) if m["type"] == "anchors"][-1]["positions"][0]["rect"]
                await ev("post({type:'pins',pins:[],showResolved:false})"); await asyncio.sleep(0.4)  # no pin may sit on the target
                return an["x"] + an["width"] / 2, an["y"] + an["height"] / 2

            # 0. comment mode OFF: a tap sends nothing
            x, y = await center("section[data-section=committee] h2")
            await touch("touchStart", [(x, y)]); await touch("touchEnd", []); await asyncio.sleep(0.8)
            r["off_mode_picks"] = len(await picks())

            await ev("post({type:'mode',comment:true})"); await asyncio.sleep(0.3)

            # 1. tap on the Committee heading -> exactly one pick for it
            await ev("msgs.length=0")
            x, y = await center("section[data-section=committee] h2")
            await touch("touchStart", [(x, y)]); await asyncio.sleep(0.05); await touch("touchEnd", []); await asyncio.sleep(1.0)
            r["tap_picks"] = await picks()

            # 2. tap on a link-ish / other element (the Floor votes paragraph) -> one more pick, page did not navigate
            await ev("msgs.length=0")
            await ev("post({type:'scrollto',y:300})"); await asyncio.sleep(0.8)
            x, y = await center("section[data-section=floor] p")
            await touch("touchStart", [(x, y)]); await asyncio.sleep(0.05); await touch("touchEnd", []); await asyncio.sleep(1.0)
            r["tap2_picks"] = await picks()

            # 3. drag 60px up (scroll gesture): no pick, and the page scrolls
            await ev("msgs.length=0")
            await ev("post({type:'scrollto',y:0})"); await asyncio.sleep(0.5); await ev("msgs.length=0")
            x, y = 200, 500
            await touch("touchStart", [(x, y)])
            for k in range(1, 7):
                await touch("touchMove", [(x, y - 10 * k)]); await asyncio.sleep(0.03)
            await touch("touchEnd", []); await asyncio.sleep(1.0)
            r["drag_picks"] = len(await picks())
            r["drag_scrollY"] = max([m["y"] for m in json.loads(await ev("JSON.stringify(msgs)")) if m["type"] == "scroll"] or [0])

            # 4. mouse click still picks exactly once
            await ev("msgs.length=0")
            x, y = await center("section[data-section=intro] h2")
            await cmd("Input.dispatchMouseEvent", type="mouseMoved", x=x, y=y)
            await cmd("Input.dispatchMouseEvent", type="mousePressed", x=x, y=y, button="left", clickCount=1)
            await cmd("Input.dispatchMouseEvent", type="mouseReleased", x=x, y=y, button="left", clickCount=1)
            await asyncio.sleep(1.0)
            r["mouse_picks"] = await picks()
    finally:
        proc.terminate(); srv.should_exit = True

    def one(ps, frag):
        return len(ps) == 1 and bool(ps[0]["anchor"]["selector"]) and frag in ps[0]["anchor"]["text"] + " " + ps[0]["anchor"]["selector"]
    checks = {
        "ready": bool(r["ready"]),
        "off-mode tap -> no pick": r["off_mode_picks"] == 0,
        "tap -> exactly one pick, committee heading": one(r["tap_picks"], "committee") or one(r["tap_picks"], "Committee"),
        "tap -> exactly one pick, floor paragraph": one(r["tap2_picks"], "floor") or one(r["tap2_picks"], "Both chambers"),
        "drag -> no pick": r["drag_picks"] == 0,
        "drag -> page scrolled": (r["drag_scrollY"] or 0) > 0,
        "mouse click -> exactly one pick, intro heading": one(r["mouse_picks"], "intro") or one(r["mouse_picks"], "Introduction"),
    }
    print(json.dumps({k: [(p["anchor"]["selector"], p["anchor"]["text"][:30]) for p in v] for k, v in r.items() if k.endswith("picks") and isinstance(v, list)}))
    print(json.dumps({k: (len(v) if isinstance(v, list) else v) for k, v in r.items()}))
    for k, v in checks.items():
        print(("  ok   " if v else "  FAIL ") + k)
    ok = all(checks.values())
    print("BRIDGE TOUCH SMOKE:", "PASS" if ok else "FAIL")
    return 0 if ok else 1


if __name__ == "__main__":
    ap = argparse.ArgumentParser(); ap.add_argument("--bridge", default=None)
    sys.exit(asyncio.run(main(ap.parse_args().bridge)))
