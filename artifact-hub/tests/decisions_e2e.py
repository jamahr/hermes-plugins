"""End to end, in a real browser: a page's decisions form -> window.hub.submitDecisions -> the REAL viewer -> POST /decisions.

    PYTHONPATH=<hermes-agent checkout> python3 plugin/tests/decisions_e2e.py [--bridge other-bridge.js]

Serves the real hub (dev_server: the plugin's own API, bridge.js, viewer.js) on a scratch store and opens the REAL viewer
twice, in a headless Chromium: Desktop (1280x800, mouse) and phone (390x844, touch). On each:

  1  the sample form (tests/fixtures/decisions.html) shows its recommended options pre-selected; one option is changed
     and a note typed with real input events, then Submit is clicked / tapped
  2  the viewer's POST /items/<id>/decisions body is exactly {study, answers:[{id, question, choice, recommended}], note}
  3  the viewer shows "Decisions sent" with a time (toast + banner); the page shows "Sent."
  4  a second Submit appends to the SAME thread (latest wins) and says "sent again" / "latest answer replaces"
  5  the store has one kind=decisions thread with the messages in order, and no comment job was started
  6  a forged message with a bad shape (no answers) is refused by the viewer: no POST

Pass --bridge PATH to prove the test fails on another bridge.js. Exit 0 only if every check passes.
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
FIXTURE = HERE / "fixtures" / "decisions.html"


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


async def main(bridge=None):
    import dev_server, uvicorn
    root = Path(tempfile.mkdtemp(prefix="ah-dec-", dir=os.environ.get("TMPDIR")))
    port = free_port()
    os.environ["ARTIFACT_HUB_NO_THUMBS"] = "1"
    app, _ = dev_server.build_app(root, dev_server.PLUGIN / "dashboard", port, True)
    from artifact_hub_core import store
    if bridge:
        mods = [m for n, m in list(sys.modules.items()) if n.endswith("render") and hasattr(m, "BRIDGE_JS")]
        assert mods, "render module not found"
        for m in mods:
            m.BRIDGE_JS = Path(bridge).read_text(encoding="utf-8")
    s = store.get_store()
    seed = root / "seed"
    seed.mkdir(exist_ok=True)
    items = {}
    for mode in ("desktop", "phone"):
        f = seed / f"decisions-{mode}.html"
        f.write_text(FIXTURE.read_text(encoding="utf-8").replace("<title>Route study (decisions)", f"<title>Route study {mode}"), encoding="utf-8")
        meta, _ = s.publish(str(f), title=f"Route study {mode}", project="t", origin={"session_id": "sess-" + mode, "platform": "harness", "tool": "seed"})
        items[mode] = meta
    srv = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error"))
    threading.Thread(target=srv.run, daemon=True).start()
    time.sleep(1)
    base = f"http://127.0.0.1:{port}"
    api = lambda p: json.load(urllib.request.urlopen(f"{base}/api/plugins/artifact-hub{p}"))  # noqa: E731

    cport = free_port()
    prof = tempfile.mkdtemp(prefix="ahchrome-", dir=os.environ.get("TMPDIR"))
    proc = subprocess.Popen([CHROME, f"--remote-debugging-port={cport}", f"--user-data-dir={prof}", "--no-sandbox", "--hide-scrollbars", "about:blank"],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    checks, notes = {}, {}
    try:
        ws_url = None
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

            async def ev(expr, ctx=None):
                kw = {"contextId": ctx} if ctx else {}
                res = await cmd("Runtime.evaluate", expression=expr, returnByValue=True, awaitPromise=True, **kw)
                return res.get("result", {}).get("value")

            await cmd("Page.enable")

            async def frame_world():
                """An isolated world inside the page's sandboxed frame (reads its DOM; the page's own scripts cannot see it)."""
                tree = (await cmd("Page.getFrameTree"))["frameTree"]
                kids = tree.get("childFrames") or []
                assert kids, "no frame"
                w = await cmd("Page.createIsolatedWorld", frameId=kids[0]["frame"]["id"], worldName="e2e")
                return w["executionContextId"]

            async def run(mode):
                phone = mode == "phone"
                w, h_ = (390, 844) if phone else (1280, 800)
                await cmd("Emulation.setDeviceMetricsOverride", width=w, height=h_, deviceScaleFactor=1, mobile=phone)
                await cmd("Emulation.setTouchEmulationEnabled", enabled=phone, maxTouchPoints=5 if phone else 0)
                item = items[mode]
                await cmd("Page.navigate", url=f"{base}/dashboard-plugins/artifact-hub/app/index.html#/a/{item['id']}")
                await asyncio.sleep(0.5)
                await cmd("Page.reload")
                await asyncio.sleep(3.0)
                # record every POST /decisions body the viewer makes (and let it through)
                await ev("""window.__posts=[];const _f=window.fetch;window.fetch=function(u,o){try{if(String(u).endsWith('/decisions')&&o&&o.method==='POST')__posts.push(JSON.parse(o.body))}catch(e){}return _f.apply(this,arguments)}""")
                ctx = await frame_world()
                fev = lambda expr: ev(expr, ctx)  # noqa: E731

                async def point(sel):
                    await fev("document.querySelector(%s).scrollIntoView({block:'center'})" % json.dumps(sel)); await asyncio.sleep(0.4)
                    r = json.loads(await fev("JSON.stringify(document.querySelector(%s).getBoundingClientRect())" % json.dumps(sel)))
                    fr = json.loads(await ev("JSON.stringify(document.querySelector('iframe.frame').getBoundingClientRect())"))
                    return fr["left"] + r["left"] + r["width"] / 2, fr["top"] + r["top"] + r["height"] / 2

                async def click(sel):
                    x, y = await point(sel)
                    if phone:
                        await cmd("Input.dispatchTouchEvent", type="touchStart", touchPoints=[{"x": x, "y": y, "id": 1}]); await asyncio.sleep(0.05)
                        await cmd("Input.dispatchTouchEvent", type="touchEnd", touchPoints=[])
                    else:
                        await cmd("Input.dispatchMouseEvent", type="mouseMoved", x=x, y=y)
                        await cmd("Input.dispatchMouseEvent", type="mousePressed", x=x, y=y, button="left", clickCount=1)
                        await cmd("Input.dispatchMouseEvent", type="mouseReleased", x=x, y=y, button="left", clickCount=1)
                    await asyncio.sleep(0.6)

                # (window.hub lives in the page's own JS world, not this isolated one; the "Sent." check below proves it works)
                pre = await fev("JSON.stringify([...document.querySelectorAll('input[type=radio]:checked')].map(r=>r.value))")
                checks[f"{mode}: recommended options are pre-selected"] = json.loads(pre) == ["Route A", "Next week"]
                await click("input[value='Route B']")   # change the first pick away from the recommendation
                await click("#note")
                await cmd("Input.insertText", text="Looks good.\nShip it.")
                await asyncio.sleep(0.3)
                await click("#submit"); await asyncio.sleep(1.5)

                posts = json.loads(await ev("JSON.stringify(__posts)"))
                notes[f"{mode}_post"] = posts
                want = {"study": "Route study", "note": "Looks good.\nShip it.", "answers": [
                    {"id": "route", "question": "Which route do we take?", "choice": "Route B", "recommended": "Route A"},
                    {"id": "ship", "question": "When do we ship?", "choice": "Next week", "recommended": "Next week"}]}
                checks[f"{mode}: exactly one POST with the expected body"] = posts == [want]
                toast = await ev("(()=>{const t=document.getElementById('toast');return t&&t.classList.contains('show')?t.innerText:''})()")
                banner = await ev("(()=>{const b=document.querySelector('[data-banner=decisions]');return b?b.innerText:''})()")
                notes[f"{mode}_toast"], notes[f"{mode}_banner"] = toast, banner
                checks[f"{mode}: toast says Decisions sent with a time"] = toast.startswith("Decisions sent at ") and any(ch.isdigit() for ch in toast)
                checks[f"{mode}: banner says Decisions sent with a time"] = banner.startswith("Decisions sent ") and any(ch.isdigit() for ch in banner)
                checks[f"{mode}: the page says Sent."] = (await fev("document.getElementById('status').textContent")) == "Sent."
                th = api(f"/items/{item['id']}/comments")["threads"]
                checks[f"{mode}: one decisions thread with one message"] = len(th) == 1 and th[0].get("kind") == "decisions" and len(th[0]["messages"]) == 1
                if th:
                    notes[f"{mode}_body"] = th[0]["messages"][0]["body"]
                    checks[f"{mode}: thread text has one line per decision, recommended marked"] = th[0]["messages"][0]["body"].split("\n")[:3] == [
                        "Decisions: Route study", "- [route] Which route do we take? → Route B (recommended was: Route A)", "- [ship] When do we ship? → Next week (recommended)"]

                # 4. re-submit (wait out the bridge's 2 s guard)
                await asyncio.sleep(2.3)
                await click("input[value='Route A']")
                await click("#submit"); await asyncio.sleep(1.5)
                posts = json.loads(await ev("JSON.stringify(__posts)"))
                checks[f"{mode}: re-submit makes a second POST"] = len(posts) == 2 and posts[1]["answers"][0]["choice"] == "Route A"
                toast2 = await ev("(()=>{const t=document.getElementById('toast');return t&&t.classList.contains('show')?t.innerText:''})()")
                banner2 = await ev("(()=>{const b=document.querySelector('[data-banner=decisions]');return b?b.innerText:''})()")
                notes[f"{mode}_toast2"], notes[f"{mode}_banner2"] = toast2, banner2
                checks[f"{mode}: re-submit says sent again / latest answer replaces the earlier one"] = "sent again" in toast2 and "latest answer replaces" in toast2 and "2 times" in banner2
                checks[f"{mode}: the page says it was sent again"] = (await fev("document.getElementById('status').textContent")).startswith("Sent again")
                th = api(f"/items/{item['id']}/comments")["threads"]
                checks[f"{mode}: still ONE thread, two messages, latest last"] = len(th) == 1 and len(th[0]["messages"]) == 2 and "Route A (recommended)" in th[0]["messages"][-1]["body"]
                checks[f"{mode}: no comment job was started"] = not any(Path(s.jobs_dir(item["id"])).glob("j_*.json"))

                # 6. a malformed message from the page is refused by the viewer: no POST
                await ev("""(()=>{const f=document.querySelector('iframe.frame');window.__x=[];addEventListener('message',e=>{if(e.data&&e.data.type==='decisions-result')__x.push(e.data)});})()""")
                await fev("parent.postMessage({source:'artifact-hub',type:'decisions',rid:'forged',answers:[{id:'',question:'q',choice:'c'}]},'*')")
                await asyncio.sleep(0.8)
                posts = json.loads(await ev("JSON.stringify(__posts)"))
                checks[f"{mode}: a malformed decisions message makes no POST"] = len(posts) == 2

            await run("desktop")
            await run("phone")
    finally:
        proc.terminate(); srv.should_exit = True

    print(json.dumps(notes, indent=1, default=str)[:4000])
    for k, v in checks.items():
        print(("  ok   " if v else "  FAIL ") + k)
    ok = all(checks.values())
    print("DECISIONS E2E:", "PASS" if ok else "FAIL", f"({sum(checks.values())}/{len(checks)})")
    return 0 if ok else 1


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--bridge", help="use this bridge.js instead (to prove the test fails on a broken one)")
    a = ap.parse_args()
    sys.exit(asyncio.run(main(a.bridge)))
