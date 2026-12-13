"""A spinner must never be eternal: real phone-sized browser, real app + API, with faults injected in front of them.

    PYTHONPATH=<hermes-agent checkout> python3 tests/spinner_watchdog_e2e.py [--app-dir OTHER/dashboard/app]

Serves the plugin's own dashboard (dev_server: real plugin_api, real app files) on a scratch store and opens the REAL viewer at
390x844 with touch emulation (iPhone user agent). The harness wraps the ASGI app to break one thing at a time:

  1  boot failure: one JS module of the app answers 500, so app.js never runs and index.html's boot spinner would turn forever.
     Within the boot window (?bootms=) the page must say it could not start, show the failing file, and offer Reload.
  2  healthy boot with the same short window: no failure notice (no false alarm), the viewer is up.
  3  a render that never finishes (headers sent, body stalled): the viewer must say the page is slow, with a Reload button,
     within the slow window (#/a/ID?slowms=); Reload asks for the render again.
  4  healthy render with the same short slow window: no notice.

Exit 0 only if every check passes. `--app-dir` runs the same checks against another copy of the app (to prove it fails on the old one).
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

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent))
UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1"
W, H = 390, 844


def chrome_bin():
    env = os.environ.get("CHROME_BIN")
    if env:
        return env
    found = sorted(glob.glob(os.path.expanduser("~/.cache/ms-playwright/chromium_headless_shell-*/*/chrome-headless-shell")))
    return found[-1] if found else None


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


async def main(app_dir):
    import websockets
    import dev_server
    import uvicorn

    root = Path(tempfile.mkdtemp(prefix="ah-spin-", dir=os.environ.get("TMPDIR")))
    port = free_port()
    os.environ["ARTIFACT_HUB_NO_THUMBS"] = "1"
    static = Path(app_dir) if app_dir else dev_server.PLUGIN / "dashboard"
    app, _ = dev_server.build_app(root, static, port, True)
    from artifact_hub_core import store
    page = root / "seed" / "page.html"
    page.write_text("<!doctype html><html><head><meta charset=utf-8><title>Spin test</title></head><body><h1>Hello phone</h1></body></html>", encoding="utf-8")
    meta, _ = store.get_store().publish(str(page), title="Spin test", project="t", origin={"session_id": "spin", "platform": "h", "tool": "seed"})
    iid = meta["id"]

    fault = {"break_module": None, "stall_render": False}
    hits = {"render": 0}
    inner = app

    async def wrapped(scope, receive, send):
        if scope["type"] == "http":
            p = scope["path"]
            if fault["break_module"] and p.endswith("/app/" + fault["break_module"]):
                await send({"type": "http.response.start", "status": 500, "headers": [(b"content-type", b"text/plain")]})
                await send({"type": "http.response.body", "body": b"boom"}); return
            if p.endswith("/render"):
                hits["render"] += 1
                if fault["stall_render"]:
                    await send({"type": "http.response.start", "status": 200, "headers": [(b"content-type", b"text/html; charset=utf-8"), (b"content-length", b"5000")]})
                    await send({"type": "http.response.body", "body": b"<!doc", "more_body": True})
                    await asyncio.sleep(60); return
        await inner(scope, receive, send)

    srv = uvicorn.Server(uvicorn.Config(wrapped, host="127.0.0.1", port=port, log_level="error"))
    threading.Thread(target=srv.run, daemon=True).start()
    time.sleep(1)
    base = f"http://127.0.0.1:{port}"
    appurl = f"{base}/dashboard-plugins/artifact-hub/app/index.html"

    cport = free_port()
    prof = tempfile.mkdtemp(prefix="ahchrome-", dir=os.environ.get("TMPDIR"))
    proc = subprocess.Popen([chrome_bin(), f"--remote-debugging-port={cport}", f"--user-data-dir={prof}", "--no-sandbox", "--hide-scrollbars", "about:blank"],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    checks = {}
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
                n += 1; mid = n; await ws.send(json.dumps({"id": mid, "method": method, "params": params}))
                while True:
                    m = json.loads(await ws.recv())
                    if m.get("id") == mid:
                        return m.get("result", {})

            async def ev(expr):
                r = await cmd("Runtime.evaluate", expression=expr, returnByValue=True, awaitPromise=True)
                return r.get("result", {}).get("value")

            async def wait_for(expr, secs):
                end = time.time() + secs
                while time.time() < end:
                    if await ev(expr):
                        return True
                    await asyncio.sleep(0.25)
                return False

            await cmd("Emulation.setDeviceMetricsOverride", width=W, height=H, deviceScaleFactor=2, mobile=True)
            await cmd("Emulation.setTouchEmulationEnabled", enabled=True, maxTouchPoints=5)
            await cmd("Emulation.setUserAgentOverride", userAgent=UA, platform="iPhone")
            await cmd("Page.enable"); await cmd("Runtime.enable")

            async def open_url(url):
                await cmd("Page.navigate", url="about:blank"); await asyncio.sleep(0.3)
                await cmd("Page.navigate", url=url)

            # 1. a module of the app fails to load: the boot spinner must not turn forever
            fault["break_module"] = "viewer.js"
            await open_url(f"{appurl}?bootms=2500#/a/{iid}")
            checks["1 boot failure is announced"] = await wait_for("!!document.querySelector('[data-state=boot-failed]')", 8)
            txt = await ev("(document.querySelector('[data-state=boot-failed]')||{}).innerText||''") or ""
            checks["1 names the file that failed"] = "viewer.js" in txt
            checks["1 offers Reload"] = bool(await ev("!!document.querySelector('[data-state=boot-failed] button')"))
            checks["1 the spinner is gone"] = not await ev("!!document.querySelector('#app .boot')")
            fault["break_module"] = None

            # 2. healthy boot, same short window: no false alarm
            await open_url(f"{appurl}?bootms=2500#/a/{iid}")
            ok = await wait_for("!!document.querySelector('.viewer')", 8)
            await asyncio.sleep(3.5)
            checks["2 healthy boot shows the viewer"] = bool(ok)
            checks["2 healthy boot: no failure notice"] = not await ev("!!document.querySelector('[data-state=boot-failed]')")

            # 3. the render never finishes
            fault["stall_render"] = True; hits["render"] = 0
            await open_url(f"{appurl}#/a/{iid}?slowms=2500")
            checks["3 slow render is announced"] = await wait_for("!!document.querySelector('[data-banner=slow]')", 9)
            checks["3 offers Reload"] = bool(await ev("!!document.querySelector('[data-banner=slow] button')"))
            before = hits["render"]
            await ev("(document.querySelector('[data-banner=slow] button')||{click(){}}).click()")
            await asyncio.sleep(1.5)
            checks["3 Reload asks for the render again"] = hits["render"] > before
            fault["stall_render"] = False

            # 4. healthy render, same short window: no notice
            await open_url(f"{appurl}#/a/{iid}?slowms=2500")
            await wait_for("!!document.querySelector('.viewer')", 8)
            await asyncio.sleep(4.5)
            checks["4 healthy render: no slow notice"] = not await ev("!!document.querySelector('[data-banner=slow]')")
    finally:
        proc.terminate()
        srv.should_exit = True

    width = max(len(k) for k in checks)
    for k, v in checks.items():
        print(("PASS " if v else "FAIL ") + k.ljust(width))
    bad = [k for k, v in checks.items() if not v]
    print(f"\n{len(checks) - len(bad)}/{len(checks)} checks passed")
    return 0 if not bad else 1


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--app-dir", help="a `dashboard` folder to serve instead of the plugin's own (to prove the test fails on the old app)")
    a = ap.parse_args()
    if not chrome_bin():
        print("SKIP: no Chromium (set CHROME_BIN or install Playwright's chromium_headless_shell)"); sys.exit(0)
    try:
        import websockets  # noqa: F401
    except ImportError:
        print("SKIP: websockets not installed"); sys.exit(0)
    sys.exit(asyncio.run(main(a.app_dir)))
