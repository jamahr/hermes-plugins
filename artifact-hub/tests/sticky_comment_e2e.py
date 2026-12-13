"""The Comment control must stay reachable while reading a long page on a phone (real viewer, mobile-emulated Chromium over CDP).

    PYTHONPATH=<hermes-agent checkout> python3 tests/sticky_comment_e2e.py [--app-dir OTHER/dashboard]

Andrew (2026-12-13): "when I'm scrolling down on my phone ... I don't have the comment button available on the screen. It doesn't
travel with me as I scroll down." The Comment toggle was only in the top bar; on a phone the thumb zone had nothing. At <= 820 px the
viewer now docks a footer (Comment / Threads, swapped for the comment-mode bar while commenting) under the frame.

Serves the plugin's own dashboard (real plugin_api, real app files) on a scratch store, seeds a 60-section page (600 px sections),
opens the REAL viewer at 390x844 (touch, iPhone UA) and checks:

  1  footer docked at the bottom edge, Comment inside the thumb zone, big enough to tap, not overlapping the frame
  2  after scrolling to 70 % the control is still on screen, in the same place
  3  safe-area-inset-bottom is honoured (when this Chromium can emulate it)
  4  tap Comment at 70 %: comment mode is on, scroll position and frame size are unchanged
  5  tap on content at that spot: the composer opens and the posted comment anchors at THAT spot (not the top of the page); still no scroll
  6  Exit from the footer: back to Comment, scroll unchanged
  7  at the very end of the page the last element is not covered by the footer
  8  slow-load banner (stalled render): shown above the frame, the footer is still there, not overlapped, tappable
  9  820 px: footer; 821 px and 1280 px desktop: no footer, frame fills the screen, the toolbar Comment button still works
  10 the same flow in Playwright WebKit (iPhone 15 profile, tests/sticky_comment_webkit.cjs) when a WebKit build is installed

Exit 0 only if every check passes. ``--app-dir`` runs the same checks against another copy of the app (to prove it fails on the old one).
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
W, H = 390, 844
SECTION_H, HEAD_H, N_SECTIONS = 600, 100, 60


def chrome_bin():
    env = os.environ.get("CHROME_BIN")
    if env:
        return env
    found = sorted(glob.glob(os.path.expanduser("~/.cache/ms-playwright/chromium_headless_shell-*/*/chrome-headless-shell")))
    return found[-1] if found else None


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


def long_page():
    secs = "".join(f'<section id="s{i}"><h2>Section {i}</h2><p>{"Lorem ipsum dolor sit amet. " * 12}</p></section>' for i in range(N_SECTIONS))
    return ("<!doctype html><html><head><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><title>Long</title>"
            f"<style>*{{box-sizing:border-box}}html,body{{margin:0;padding:0;font:18px/1.5 system-ui}}header{{height:{HEAD_H}px;padding:20px;background:#1d4b7a;color:#fff}}"
            f"section{{height:{SECTION_H}px;padding:16px;border-bottom:1px solid #ccc}}section:nth-child(even){{background:#f4f1ea}}#end{{height:40px;background:#c33;color:#fff;padding:8px}}</style></head>"
            f"<body><header><b>Long page</b></header>{secs}<div id=end>THE END</div></body></html>")


def webkit_run(base, iid):
    """Run tests/sticky_comment_webkit.cjs (iPhone 15 profile in Playwright WebKit). None when WebKit/node is not available.

    Needs a node >= 20 with playwright-core and a WebKit build. $AH_WEBKIT_ENV can name a JSON file
    {"node": ..., "playwright_core": ..., "browsers": ..., "ld_library_path": ...}; otherwise the scratch setup under ~/.hermes/cache/scratch/wk.
    """
    cfg = {}
    envf = os.environ.get("AH_WEBKIT_ENV")
    if envf and Path(envf).is_file():
        cfg = json.loads(Path(envf).read_text())
    else:
        wkd = Path.home() / ".hermes/cache/scratch/wk"
        nodes = sorted(glob.glob(str(Path.home() / ".hermes/tools/node-*/bin/node")))
        pw = glob.glob(str(Path.home() / ".npm/_npx/*/node_modules/playwright-core"))
        if (wkd / "br").is_dir() and nodes and pw:
            cfg = {"node": nodes[-1], "playwright_core": pw[0], "browsers": str(wkd / "br"), "ld_library_path": str(wkd / "root/usr/lib/aarch64-linux-gnu")}
    if not cfg:
        return None
    env = dict(os.environ, PLAYWRIGHT_BROWSERS_PATH=cfg["browsers"], PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS="1")
    if cfg.get("ld_library_path"):
        env["LD_LIBRARY_PATH"] = cfg["ld_library_path"]   # only for this child: it must not leak into the Chromium started by this script
    try:
        out = subprocess.run([cfg["node"], str(HERE / "sticky_comment_webkit.cjs"), base, iid, cfg["playwright_core"]], env=env, capture_output=True, text=True, timeout=80).stdout
    except Exception as e:  # noqa: BLE001
        return {"error": f"{type(e).__name__}: {e}"}
    for line in out.splitlines():
        if line.startswith("WEBKIT_RESULT "):
            return json.loads(line[len("WEBKIT_RESULT "):])
    return {"error": "no result from the webkit script: " + out[-300:]}


async def main(app_dir):
    import websockets
    import dev_server
    import uvicorn

    root = Path(tempfile.mkdtemp(prefix="ah-stk-", dir=os.environ.get("TMPDIR")))
    port = free_port()
    os.environ["ARTIFACT_HUB_NO_THUMBS"] = "1"
    static = Path(app_dir) if app_dir else dev_server.PLUGIN / "dashboard"
    app, _ = dev_server.build_app(root, static, port, True)
    from artifact_hub_core import store
    page = root / "seed" / "long.html"
    page.write_text(long_page(), encoding="utf-8")
    meta, _ = store.get_store().publish(str(page), title="Long page", project="t", origin={"session_id": "stk", "platform": "h", "tool": "seed"})
    iid = meta["id"]

    fault = {"stall_render": False}
    inner = app

    async def wrapped(scope, receive, send):
        if scope["type"] == "http" and fault["stall_render"] and scope["path"].endswith("/render"):
            await send({"type": "http.response.start", "status": 200, "headers": [(b"content-type", b"text/html; charset=utf-8"), (b"content-length", b"5000")]})
            await send({"type": "http.response.body", "body": b"<!doc", "more_body": True})
            await asyncio.sleep(60); return
        await inner(scope, receive, send)

    srv = uvicorn.Server(uvicorn.Config(wrapped, host="127.0.0.1", port=port, log_level="error"))
    threading.Thread(target=srv.run, daemon=True).start()
    time.sleep(1)
    base = f"http://127.0.0.1:{port}"
    appurl = f"{base}/dashboard-plugins/artifact-hub/app/index.html"
    api = lambda p: json.load(urllib.request.urlopen(f"{base}/api/plugins/artifact-hub{p}"))  # noqa: E731

    cport = free_port()
    prof = tempfile.mkdtemp(prefix="ahchrome-", dir=os.environ.get("TMPDIR"))
    proc = subprocess.Popen([chrome_bin(), f"--remote-debugging-port={cport}", f"--user-data-dir={prof}", "--no-sandbox", "--hide-scrollbars", "about:blank"],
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
                n += 1; mid = n; await ws.send(json.dumps({"id": mid, "method": method, "params": params}))
                while True:
                    m = json.loads(await ws.recv())
                    if m.get("id") == mid:
                        return m.get("result", {}) if "error" not in m else {"error": m["error"]}

            async def ev(expr):
                r = await cmd("Runtime.evaluate", expression=expr, returnByValue=True, awaitPromise=True)
                return r.get("result", {}).get("value")

            async def jev(expr):
                v = await ev(expr)
                return json.loads(v) if isinstance(v, str) else v

            async def touch(kind, pts):
                await cmd("Input.dispatchTouchEvent", type=kind, touchPoints=[{"x": x, "y": y, "id": 1} for x, y in pts])

            async def tap(x, y, hold=0.06):
                await touch("touchStart", [(x, y)]); await asyncio.sleep(hold); await touch("touchEnd", [])

            async def device(w, h, mobile=True):
                await cmd("Emulation.setDeviceMetricsOverride", width=w, height=h, deviceScaleFactor=2 if mobile else 1, mobile=mobile)
                await cmd("Emulation.setTouchEmulationEnabled", enabled=mobile, maxTouchPoints=5 if mobile else 0)

            async def wait_for(expr, secs):
                end = time.time() + secs
                while time.time() < end:
                    if await ev(expr):
                        return True
                    await asyncio.sleep(0.25)
                return False

            RECT = "(s=>{const e=document.querySelector(s);if(!e)return null;const r=e.getBoundingClientRect();const cs=getComputedStyle(e);return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height,shown:cs.display!=='none'&&cs.visibility!=='hidden'&&r.width>0&&r.height>0}})"

            async def rect(sel):
                return await jev("JSON.stringify(%s(%s))" % (RECT, json.dumps(sel)))

            async def open_page(w=W, h=H, mobile=True, query="", wait_frame=True):
                await device(w, h, mobile)
                await cmd("Page.navigate", url="about:blank"); await asyncio.sleep(0.3)
                await cmd("Page.navigate", url=f"{appurl}#/a/{iid}{query}")
                assert await wait_for("!!document.querySelector('.viewer')", 10), "viewer did not mount"
                await ev("""window.__m=[];addEventListener('message',e=>{const f=document.querySelector('iframe.frame');
                  if(f&&e.source===f.contentWindow&&e.data&&e.data.source==='artifact-hub'){__m.push(e.data);if(e.data.type==='scroll')window.__fy=e.data.y}});window.__fy=0;
                  window.__post=m=>document.querySelector('iframe.frame').contentWindow.postMessage(Object.assign({source:'artifact-hub'},m),'*');""")
                if wait_frame:
                    await wait_for("!document.querySelector('.frame-loading') || document.querySelector('.frame-loading').hidden || getComputedStyle(document.querySelector('.frame-loading')).display==='none'", 10)
                    await asyncio.sleep(1.0)

            async def scroll_to(y):
                await ev("__post({type:'scrollto',y:%d})" % y); await asyncio.sleep(1.0)
                return await ev("window.__fy")

            # ---------------- phone, long page ----------------
            await open_page()
            fr = await rect("iframe.frame")
            ctl = await rect("[data-act=comment-bar]")
            foot = await rect(".cfoot")
            checks["1 a docked Comment footer exists on the phone"] = bool(ctl and ctl["shown"])
            checks["1 footer is flush with the bottom edge"] = bool(foot and abs(foot["b"] - H) <= 1.5)
            checks["1 Comment is in the bottom thumb zone"] = bool(ctl and (ctl["t"] + ctl["b"]) / 2 > H * 0.75)
            checks["1 Comment is a big enough tap target (>= 44 x 44)"] = bool(ctl and ctl["h"] >= 44 and ctl["w"] >= 44)
            checks["1 the frame ends where the footer begins (nothing overlaps)"] = bool(fr and foot and fr["b"] <= foot["t"] + 0.5)
            frame_h0 = fr["h"] if fr else 0

            # 3. safe area (Chromium >= 134 can emulate it)
            r = await cmd("Emulation.setSafeAreaInsetsOverride", insets={"bottom": 34})
            if "error" in r:
                notes["3 safe area"] = "skipped: this Chromium cannot emulate safe-area insets"
            else:
                await asyncio.sleep(0.3)
                ctl2, foot2 = await rect("[data-act=comment-bar]"), await rect(".cfoot")
                checks["3 safe-area-inset-bottom is honoured (button clear of the home indicator)"] = bool(ctl2 and ctl2["b"] <= H - 34 + 0.5 and foot2 and abs(foot2["b"] - H) <= 1.5)
                await cmd("Emulation.setSafeAreaInsetsOverride", insets={"bottom": 0})
                await asyncio.sleep(0.2)

            # 2. scroll to 70 %
            frame_now = await rect("iframe.frame")
            total = HEAD_H + N_SECTIONS * SECTION_H + 40
            target = int(0.70 * (total - frame_now["h"]))
            fy = await scroll_to(target)
            notes["scrolled to"] = f"{fy} of {total - frame_now['h']:.0f}"
            ctl_s = await rect("[data-act=comment-bar]")
            on_screen = bool(ctl_s and ctl_s["shown"] and ctl_s["t"] >= 0 and ctl_s["b"] <= H)
            checks["2 scrolled to 70 %: the page really scrolled"] = bool(fy and abs(fy - target) <= 3)
            checks["2 at 70 % the Comment control is on screen, in the same place"] = bool(on_screen and ctl and abs(ctl_s["t"] - ctl["t"]) <= 1 and abs(ctl_s["l"] - ctl["l"]) <= 1)

            # 4. tap Comment: comment mode on, scroll unchanged
            fy_before = await ev("window.__fy")
            fr_before = await rect("iframe.frame")
            if ctl_s and ctl_s["shown"]:
                await tap((ctl_s["l"] + ctl_s["r"]) / 2, (ctl_s["t"] + ctl_s["b"]) / 2)
            await asyncio.sleep(1.0)
            fy_after = await ev("window.__fy")
            fr_after = await rect("iframe.frame")
            checks["4 tapping Comment turns comment mode on"] = bool(await ev("document.querySelector('.viewer').classList.contains('commenting')"))
            checks["4 the hint bar replaces Comment in the same slot"] = bool(await ev("(()=>{const c=document.querySelector('.cbar');return !!c&&!c.hidden&&getComputedStyle(c).display!=='none'&&c.getBoundingClientRect().bottom<=innerHeight})()"))
            checks["4 scroll position is unchanged by entering comment mode"] = bool(fy_before and fy_after is not None and abs(fy_after - fy_before) <= 2)
            checks["4 the frame did not resize"] = bool(fr_before and fr_after and abs(fr_after["h"] - fr_before["h"]) <= 0.5 and abs(fr_after["t"] - fr_before["t"]) <= 0.5)
            notes["4 scroll"] = f"{fy_before} -> {fy_after}"

            # 5. tap content at the current spot: the composer opens, the comment anchors here
            fr_now = await rect("iframe.frame")
            tap_y = fr_now["t"] + fr_now["h"] * 0.5
            tap_x = fr_now["l"] + fr_now["w"] * 0.5
            await ev("__m.length=0")
            await tap(tap_x, tap_y)
            composer = await wait_for("!!document.querySelector('.sheet-composer textarea, .composer textarea, .composer-pop textarea')", 5)
            expected = int((fy_after + (tap_y - fr_now["t"]) - HEAD_H) // SECTION_H) if fy_after is not None else -1
            checks["5 tapping the page opens the composer"] = bool(composer)
            picks = await jev("JSON.stringify(__m.filter(m=>m.type==='pick'))") or []
            anchor_sel = (picks[-1].get("anchor") or {}).get("selector", "") if picks else ""
            checks["5 the picked element is the one under the finger at 70 % (not the top of the page)"] = bool(picks) and (anchor_sel.endswith(f"s{expected}") or f"#s{expected}" in anchor_sel)
            notes["5 expected section"] = f"s{expected}, picked selector {anchor_sel!r}"
            n_before = len(api(f"/items/{iid}/comments")["threads"])
            if composer:
                await ev("""(()=>{const t=document.querySelector('.sheet-composer textarea, .composer textarea, .composer-pop textarea');t.focus();t.value='sticky footer test comment';t.dispatchEvent(new Event('input',{bubbles:true}))})()""")
                await asyncio.sleep(0.2)
                await ev("document.querySelector('[data-act=post]').click()")
                await asyncio.sleep(1.2)
            threads = api(f"/items/{iid}/comments")["threads"]
            sel_saved = ((threads[-1].get("anchor") or {}).get("selector", "") if threads else "")
            checks["5 a new comment was saved with an anchor at that spot"] = len(threads) == n_before + 1 and (sel_saved.endswith(f"s{expected}") or f"#s{expected}" in sel_saved)
            fy_post = await ev("window.__fy")
            checks["5 scroll position is still unchanged after the comment"] = bool(fy_before and fy_post is not None and abs(fy_post - fy_before) <= 2)
            notes["5 saved selector"] = sel_saved

            # 6. Exit from the footer
            ex = await rect(".cbar [data-act=done]")
            if ex and ex["shown"]:
                await tap((ex["l"] + ex["r"]) / 2, (ex["t"] + ex["b"]) / 2)
                await asyncio.sleep(0.8)
            fy_exit = await ev("window.__fy")
            ctl_back = await rect("[data-act=comment-bar]")
            checks["6 Exit leaves comment mode and brings Comment back"] = bool(not await ev("document.querySelector('.viewer').classList.contains('commenting')") and ctl_back and ctl_back["shown"])
            checks["6 scroll position is unchanged after Exit"] = bool(fy_exit is not None and fy_before and abs(fy_exit - fy_before) <= 2)

            # 7. end of the page is not covered
            await scroll_to(10 ** 6)
            await ev("__m.length=0; __post({type:'pins',pins:[{tid:'t_probe',n:1,anchor:{selector:'#end',text:'',xpct:.5,ypct:.5},status:'open'}],showResolved:false})")
            end_rect = None
            for _ in range(20):
                await asyncio.sleep(0.25)
                got = await jev("JSON.stringify(__m.filter(m=>m.type==='anchors'))") or []
                got = [p for m in got for p in m["positions"] if p["tid"] == "t_probe" and p.get("rect")]
                if got:
                    end_rect = got[-1]["rect"]; break
            await ev("__post({type:'pins',pins:[],showResolved:false})")
            fr_end, foot_end = await rect("iframe.frame"), await rect(".cfoot")
            checks["7 at the end of the page the last element is fully visible above the footer"] = bool(
                end_rect and fr_end and foot_end and fr_end["t"] + end_rect["y"] + end_rect["height"] <= foot_end["t"] + 1 and end_rect["y"] >= 0)
            notes["7 end"] = f"end rect {end_rect}, footer top {foot_end and foot_end['t']}"

            # 8. slow-load banner + footer
            fault["stall_render"] = True
            await open_page(query="?slowms=1500", wait_frame=False)
            got = await wait_for("!!document.querySelector('[data-banner=slow]')", 8)
            ban, foot8, ctl8 = await rect("[data-banner=slow]"), await rect(".cfoot"), await rect("[data-act=comment-bar]")
            checks["8 slow banner shows"] = bool(got)
            checks["8 footer is still docked and visible with the banner up"] = bool(ctl8 and ctl8["shown"] and foot8 and abs(foot8["b"] - H) <= 1.5)
            checks["8 banner and footer do not overlap"] = bool(ban and foot8 and ban["b"] <= foot8["t"] + 0.5)
            hit = await ev("(()=>{const e=document.querySelector('[data-act=comment-bar]');if(!e)return false;const r=e.getBoundingClientRect();const x=document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);return !!x&&(x===e||e.contains(x))})()")
            checks["8 the Comment button is not covered by anything (hit test)"] = bool(hit)
            fault["stall_render"] = False

            # 9. widths
            await open_page(820, 1000)
            c820 = await rect("[data-act=comment-bar]")
            checks["9 820 px wide: footer present"] = bool(c820 and c820["shown"])
            await open_page(821, 1000)
            f821 = await rect(".cfoot")
            checks["9 821 px wide: no footer"] = not (f821 and f821["shown"])
            await open_page(1280, 800, mobile=False)
            fdesk, frd = await rect(".cfoot"), await rect("iframe.frame")
            checks["9 desktop: no footer, frame fills to the bottom"] = bool(not (fdesk and fdesk["shown"]) and frd and abs(frd["b"] - 800) <= 1.5)
            btn = await rect("[data-act=comment]")
            if btn and btn["shown"]:
                await ev("document.querySelector('[data-act=comment]').click()"); await asyncio.sleep(0.5)
            checks["9 desktop: the toolbar Comment button still enters comment mode"] = bool(await ev("document.querySelector('.viewer').classList.contains('commenting')"))
            notes["frame height phone"] = frame_h0

            # 10. WebKit (the engine of iOS Safari) when a Playwright WebKit is installed
            wk = webkit_run(base, iid)
            if wk is None:
                notes["webkit"] = "skipped: no Playwright WebKit found (set AH_WEBKIT_ENV or install it)"
            elif "error" in wk:
                checks["10 webkit run completed"] = False; notes["webkit error"] = wk["error"]
            else:
                checks.update(wk["checks"]); notes.update(wk["notes"])
    finally:
        proc.terminate()
        srv.should_exit = True

    width = max(len(k) for k in checks)
    for k, v in checks.items():
        print(("PASS " if v else "FAIL ") + k.ljust(width))
    for k, v in notes.items():
        print(f"  note {k}: {v}")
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
