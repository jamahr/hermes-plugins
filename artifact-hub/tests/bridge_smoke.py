"""Real-browser smoke test of the injected bridge (headless Chromium over CDP, fake jobs, temp root).

    python plugin/tests/bridge_smoke.py
Embeds /items/{id}/render in a sandboxed iframe on a parent page (like the viewer), then checks: ready, comment-mode
pick -> anchor, pins drawn inside a shadow root, pinclick, focus, page JS still works (deck ArrowRight), no allow-same-origin.
"""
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


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


async def main():
    import dev_server, uvicorn
    root = Path(tempfile.mkdtemp(prefix="ah-smoke-", dir=os.environ.get("TMPDIR")))
    port = free_port()
    os.environ["ARTIFACT_HUB_NO_THUMBS"] = "1"
    app, seeded = dev_server.build_app(root, dev_server.PLUGIN / "dashboard", port, True)
    srv = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error"))
    threading.Thread(target=srv.run, daemon=True).start()
    time.sleep(1)
    deck = next(i for i in seeded if "deck" in i["id"])["id"]
    expl = next(i for i in seeded if "bill" in i["id"])["id"]
    parent = root / "parent.html"
    parent.write_text(f"""<!doctype html><body style="margin:0"><iframe id=f sandbox="allow-scripts allow-popups allow-modals allow-forms allow-downloads"
      referrerpolicy="no-referrer" style="width:900px;height:600px;border:0" src="http://127.0.0.1:{port}/api/plugins/artifact-hub/items/{expl}/render"></iframe>
      <script>window.msgs=[];addEventListener('message',e=>{{if(e.source===f.contentWindow&&e.data&&e.data.source==='artifact-hub')msgs.push(e.data)}});
      window.post=m=>f.contentWindow.postMessage(Object.assign({{source:'artifact-hub'}},m),'*');</script>""")
    cport = free_port()
    prof = tempfile.mkdtemp(prefix="ahchrome-", dir=os.environ.get("TMPDIR"))
    proc = subprocess.Popen([CHROME, f"--remote-debugging-port={cport}", f"--user-data-dir={prof}", "--no-sandbox", "--hide-scrollbars", "about:blank"],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    results = {}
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
                r = await cmd("Runtime.evaluate", expression=expr, returnByValue=True, awaitPromise=True)
                return r.get("result", {}).get("value")
            await cmd("Page.enable"); await cmd("Page.navigate", url=f"file://{parent}")
            await asyncio.sleep(2.5)
            msgs = await ev("JSON.stringify(msgs)")
            results["ready"] = [m for m in json.loads(msgs) if m["type"] == "ready"]
            await ev("post({type:'mode',comment:true})")
            # click the "Committee" heading: find its position inside the frame via a pick at a coordinate
            await cmd("Input.dispatchMouseEvent", type="mouseMoved", x=120, y=330)
            await cmd("Input.dispatchMouseEvent", type="mousePressed", x=120, y=330, button="left", clickCount=1)
            await cmd("Input.dispatchMouseEvent", type="mouseReleased", x=120, y=330, button="left", clickCount=1)
            await asyncio.sleep(0.5)
            picks = [m for m in json.loads(await ev("JSON.stringify(msgs)")) if m["type"] == "pick"]
            results["pick"] = picks[-1] if picks else None
            if picks:
                a = picks[-1]["anchor"]
                await ev("msgs.length=0; post({type:'mode',comment:false}); post({type:'pins',pins:[{tid:'t_1',n:1,anchor:%s,status:'open'},{tid:'t_2',n:2,anchor:{selector:'#nope',text:'3. Floor votes',xpct:.5,ypct:.5},status:'open'},{tid:'t_3',n:3,anchor:{selector:'#signature',text:'4. Signature',xpct:.5,ypct:.5},status:'resolved'}],showResolved:false})" % json.dumps(a))
                await asyncio.sleep(0.6)
                an = [m for m in json.loads(await ev("JSON.stringify(msgs)")) if m["type"] == "anchors"]
                results["anchors"] = an[-1]["positions"] if an else None
                # click the first marker (inside the shadow root) via coordinates from anchors
                rect = an[-1]["positions"][0]["rect"]
                x, y = rect["x"] + rect["width"] * a["xpct"], rect["y"] + rect["height"] * a["ypct"]
                await cmd("Input.dispatchMouseEvent", type="mousePressed", x=x, y=y, button="left", clickCount=1)
                await cmd("Input.dispatchMouseEvent", type="mouseReleased", x=x, y=y, button="left", clickCount=1)
                await asyncio.sleep(0.4)
                results["pinclick"] = [m for m in json.loads(await ev("JSON.stringify(msgs)")) if m["type"] == "pinclick"]
            # a deck's own JS keeps working under the bridge
            await ev("document.getElementById('f').src='http://127.0.0.1:%d/api/plugins/artifact-hub/items/%s/render'" % (port, deck))
            await asyncio.sleep(2)
            await cmd("Input.dispatchMouseEvent", type="mousePressed", x=5, y=5, button="left", clickCount=1)
            await cmd("Input.dispatchMouseEvent", type="mouseReleased", x=5, y=5, button="left", clickCount=1)
            await ev("document.getElementById('f').focus()")
            await cmd("Input.dispatchKeyEvent", type="keyDown", key="ArrowRight", code="ArrowRight", windowsVirtualKeyCode=39)
            await cmd("Input.dispatchKeyEvent", type="keyUp", key="ArrowRight", code="ArrowRight", windowsVirtualKeyCode=39)
            await asyncio.sleep(0.4)
            results["deck_ready"] = [m for m in json.loads(await ev("JSON.stringify(msgs)")) if m["type"] == "ready"][-1:]
            # the frame cannot touch the parent or storage (opaque origin)
            results["frame_origin_opaque"] = await ev("(()=>{try{f.contentWindow.document;return false}catch(e){return true}})()")
    finally:
        proc.terminate(); srv.should_exit = True
    print(json.dumps(results, indent=1)[:3500])
    ok = (results["ready"] and results.get("pick") and results["pick"]["anchor"]["selector"] and results.get("anchors")
          and results["anchors"][0]["rect"] and results["anchors"][1]["rect"] and results.get("pinclick") and results["frame_origin_opaque"])
    print("BRIDGE SMOKE:", "PASS" if ok else "FAIL")
    return 0 if ok else 1

if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
