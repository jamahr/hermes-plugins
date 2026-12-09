"""End to end, in a real phone-sized browser: Desk quick-reply button -> comment -> Desk gate -> row -> Undo.

    PYTHONPATH=<hermes-agent checkout> python3 plugin/tests/quick_reply_e2e.py [--page desk.html --record record.json --day 2026-12-10] [--bridge other-bridge.js]

Serves the real hub (dev_server: the plugin's own API, bridge.js, viewer.js) on a scratch store, opens the REAL viewer at
390x844 with touch emulation and taps with real touch events:

  1  a quick-reply tap on a dated Desk page makes exactly one owner comment, body = the button text, anchored to the row's tr[id];
     the toast says "Sent: <text>" with Undo; no composer opens
  2  (when the Desk scripts are installed) the Desk's own reader (coo_desk_comments.pending / gate_items) sees it as an answer, and
     coo_desk_render.locate() maps its anchor to the same row, text guard passing (not "stale")
  3  Undo (a tap on the toast button) deletes that thread; the gate sees nothing
  4  a double tap sends once; a second button on the same row inside 2 s also sends nothing more
  5  comment mode ON: a quick-reply tap still sends once and opens no composer; a tap elsewhere still opens the composer
  5b comment mode ON: the Desk's Catch up button opens its panel and Back / Next / Done work (nothing picked, no composer, no comment)
  6  a non-Desk page: render carries no qr-ready, the buttons stay hidden, and a forged "qrsend" from the page is ignored;
     on a Desk page a forged qrsend with text outside the four replies is ignored too
  7  Hermes answers (author hermes) -> Undo is refused (409), the comment stays

Without --page it uses a small synthetic Desk (qr_support.synthetic_desk) and a record built to match. With --page/--record it uses
those files (e.g. today's real render with the contract's markup added by qr_support.add_quick_replies).
Exit 0 only if every check passes.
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
SCRIPTS = os.environ.get("COO_SCRIPTS_STAGE") or os.path.expanduser("~/.hermes/scripts")
W, H = 390, 844


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


def gate_modules():
    """(coo_desk_render, coo_desk_comments) or (None, None) where the Desk scripts aren't installed."""
    if not (Path(SCRIPTS) / "coo_desk_comments.py").is_file():
        return None, None
    sys.path.insert(0, SCRIPTS)
    import coo_desk_render as R, coo_desk_comments as Cm  # noqa: E402
    return R, Cm


def synthetic_record(R, day):
    hdr = ["Question", "Waiting", "Your answer"]
    rows = [hdr,
            ["**1. Delete the 13 finished jobs?** Some detail about it.*Rec:* yes. Blank = nothing happens.", "2 days", "Blank = nothing happens"],
            ["**2. Reply to Amanda?** Some detail about it. Blank = nothing happens.", "2 days", "Blank = nothing happens"],
            ["3. A row that asks nothing", "FYI", ""]]
    return R.new_record(day, "The Desk · Thu Dec 10", [{"md": "## Questions"}, {"table": rows}])


async def main(page, record, day, bridge=None):
    R_stage = tempfile.mkdtemp(prefix="ah-qr-rec-", dir=os.environ.get("TMPDIR"))
    os.environ["COO_DESK_RECORDS"] = R_stage  # before coo_desk_render is imported
    R, Cm = gate_modules()
    import dev_server, uvicorn, qr_support
    root = Path(tempfile.mkdtemp(prefix="ah-qr-", dir=os.environ.get("TMPDIR")))
    port = free_port()
    os.environ["ARTIFACT_HUB_NO_THUMBS"] = "1"
    app, _ = dev_server.build_app(root, dev_server.PLUGIN / "dashboard", port, True)
    from artifact_hub_core import store
    if bridge:  # prove the test fails on another bridge.js
        mods = [m for n, m in list(sys.modules.items()) if n.endswith("render") and hasattr(m, "BRIDGE_JS")]
        assert mods, "render module not found"
        for m in mods:
            m.BRIDGE_JS = Path(bridge).read_text(encoding="utf-8")
    s = store.get_store()
    html = Path(page).read_text(encoding="utf-8") if page else qr_support.synthetic_desk()
    seed = root / "seed"
    # one session per page: the e2e wants three separate artifacts (same session + folder would group them into one deliverable)
    meta_origin = lambda n: {"session_id": "dev-" + n, "platform": "harness", "tool": "seed"}
    desk_file = seed / f"the-desk-{day}.html"
    desk_file.write_text(html, encoding="utf-8")
    desk, _ = s.publish(str(desk_file), title="The Desk · Thu Dec 10", project="t", origin=meta_origin("desk"))
    (seed / "the-desk-2026-12-11.html").write_text(qr_support.synthetic_desk(forge=True), encoding="utf-8")
    forge_desk, _ = s.publish(str(seed / "the-desk-2026-12-11.html"), title="The Desk · Fri Dec 11", project="t", origin=meta_origin("forge"))
    (seed / "notes.html").write_text(qr_support.synthetic_desk(forge=True), encoding="utf-8")
    plain, _ = s.publish(str(seed / "notes.html"), title="Bill notes", project="t", origin=meta_origin("plain"))
    if R:
        rec = json.load(open(record)) if record else synthetic_record(R, day)
        rec["day"] = day
        R.save_record(rec) if hasattr(R, "save_record") else None
        if not R.load_record(day):  # save_record may need a lock or a different shape: write the file directly
            Path(R_stage, f"{day}.json").write_text(json.dumps(rec), encoding="utf-8")
    srv = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error"))
    threading.Thread(target=srv.run, daemon=True).start()
    time.sleep(1)
    base = f"http://127.0.0.1:{port}"
    api = lambda p: json.load(urllib.request.urlopen(f"{base}/api/plugins/artifact-hub{p}"))  # noqa: E731
    threads_of = lambda iid: api(f"/items/{iid}/comments")["threads"]  # noqa: E731
    row1 = "d0-t0-r1"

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

            async def ev(expr):
                res = await cmd("Runtime.evaluate", expression=expr, returnByValue=True, awaitPromise=True)
                return res.get("result", {}).get("value")

            async def touch(kind, pts):
                await cmd("Input.dispatchTouchEvent", type=kind, touchPoints=[{"x": x, "y": y, "id": 1} for x, y in pts])

            async def tap(x, y, hold=0.05):
                await touch("touchStart", [(x, y)]); await asyncio.sleep(hold); await touch("touchEnd", [])

            await cmd("Emulation.setDeviceMetricsOverride", width=W, height=H, deviceScaleFactor=1, mobile=True)
            await cmd("Emulation.setTouchEmulationEnabled", enabled=True, maxTouchPoints=5)
            await cmd("Page.enable")

            async def open_item(iid):
                await cmd("Page.navigate", url=f"{base}/dashboard-plugins/artifact-hub/app/index.html#/a/{iid}")
                await asyncio.sleep(0.5)
                await cmd("Page.reload")
                await asyncio.sleep(3.0)
                await ev("""window.__m=[];addEventListener('message',e=>{const f=document.querySelector('iframe.frame');
                  if(f&&e.source===f.contentWindow&&e.data&&e.data.source==='artifact-hub')__m.push(e.data);if(e.data&&e.data.type==='scroll')window.__fy=e.data.y});window.__fy=0;
                  window.__post=m=>document.querySelector('iframe.frame').contentWindow.postMessage(Object.assign({source:'artifact-hub'},m),'*');""")

            async def rect_in_frame(sel):
                await ev("__m.length=0; __post({type:'pins',pins:[{tid:'t_probe',n:1,anchor:{selector:%s,text:'',xpct:.5,ypct:.5},status:'open'}],showResolved:false})" % json.dumps(sel))
                for _ in range(20):
                    await asyncio.sleep(0.25)
                    got = json.loads(await ev("JSON.stringify(__m.filter(m=>m.type==='anchors'))"))
                    got = [p for m in got for p in m["positions"] if p["tid"] == "t_probe"]
                    if got:
                        break
                await ev("__post({type:'pins',pins:[],showResolved:false})"); await asyncio.sleep(0.3)
                return got[-1]["rect"] if got and got[-1]["rect"] else None

            async def where(sel):
                """Centre of the element in page coordinates after scrolling it into the middle (parent scroll, else frame scroll)."""
                for _ in range(4):
                    r = await rect_in_frame(sel)
                    if not r:
                        return None
                    fr = json.loads(await ev("JSON.stringify(document.querySelector('iframe.frame').getBoundingClientRect())"))
                    cx, cy = fr["left"] + r["x"] + r["width"] / 2, fr["top"] + r["y"] + r["height"] / 2
                    if os.environ.get("QR_DEBUG"):
                        print("where", sel, "rect", r, "frame", {k: fr[k] for k in ("left", "top", "width", "height")}, "cy", round(cy), file=sys.stderr)
                    if r["width"] < 1:
                        return None  # hidden
                    if 70 < cy < H - 90:
                        return cx, cy
                    before = await ev("window.scrollY")
                    await ev("window.scrollBy(0,%d)" % (cy - H / 2)); await asyncio.sleep(0.4)
                    if await ev("window.scrollY") == before:   # the page itself does not scroll: the frame does
                        fy = await ev("window.__fy") or 0
                        await ev("__post({type:'scrollto',y:%d})" % max(0, fy + r["y"] + r["height"] / 2 - (H - fr["top"]) / 2)); await asyncio.sleep(0.9)
                return None

            async def tap_sel(sel, hold=0.05):
                p = await where(sel)
                assert p, f"cannot find/see {sel}"
                await tap(*p, hold=hold); return p

            async def toast_undo_pos():
                return json.loads(await ev("""(()=>{const b=document.querySelector('#toast.show .toast-action');if(!b)return 'null';const r=b.getBoundingClientRect();
                  return JSON.stringify([r.left+r.width/2,r.top+r.height/2])})()""") or "null")

            composer_open = lambda: ev("!!document.querySelector('.sheet-composer, .composer-pop, .composer')")  # noqa: E731

            # ---------------- 1. one tap on a Desk page ----------------
            await open_item(desk["id"])
            hidden_before = await rect_in_frame("#%s-qr1" % row1)
            checks["Desk page: buttons are visible (qr-ready set by the viewer's render)"] = bool(hidden_before and hidden_before["width"] > 10)
            await tap_sel("#%s-qr2" % row1); await asyncio.sleep(1.2)   # qr1 = Go with rec (row 1 has a Rec), qr2 = Already done
            t = threads_of(desk["id"])
            notes["tap_threads"] = [(x["messages"][0]["author"], x["messages"][0]["body"], x["anchor"]["selector"]) for x in t]
            checks["tap -> exactly one thread"] = len(t) == 1
            if t:
                m = t[0]["messages"]
                checks["thread is one owner message = the button text"] = len(m) == 1 and m[0]["author"] == "owner" and m[0]["body"] == "Already done"
                checks["anchored to the enclosing tr[id]"] = t[0]["anchor"]["selector"] == "#" + row1
                checks["no job started (Desk guard)"] = not any(Path(s.jobs_dir(desk["id"])).glob("j_*.json"))
                text = m[0]["body"]
                toast_txt = await ev("(()=>{const t=document.getElementById('toast');return t&&t.classList.contains('show')?t.innerText:''})()")
                notes["toast"] = toast_txt
                if os.environ.get("QR_SHOT"):   # a picture of the moment after the tap (for a human to look at)
                    import base64
                    shot = await cmd("Page.captureScreenshot", format="png")
                    Path(os.environ["QR_SHOT"]).write_bytes(base64.b64decode(shot["data"]))
                checks["toast says Sent: <text> and offers Undo"] = f"Sent: {text}" in toast_txt and "Undo" in toast_txt
                checks["no composer opened"] = not await composer_open()
                if Cm:
                    pend = Cm.pending(str(root))
                    notes["gate"] = [{k: p[k] for k in ("answer", "item", "day")} | {"where": p["where"] and {k: p["where"].get(k) for k in ("row", "table", "tab", "stale")}} for p in pend]
                    checks["Desk reader: one pending answer = the text"] = len(pend) == 1 and pend[0]["answer"] == text
                    checks["locate() maps it to the right row, not stale"] = bool(pend and pend[0]["where"] and pend[0]["where"]["row"] == 1 and not pend[0]["where"].get("stale"))
                    gi = Cm.gate_items(str(root))
                    checks["gate item kind artifact_comment"] = len(gi) == 1 and gi[0]["kind"] == "artifact_comment"
                # ---------------- 3. Undo ----------------
                u = await toast_undo_pos()
                checks["Undo button is on screen"] = bool(u)
                if u:
                    await tap(*u); await asyncio.sleep(1.0)
                checks["Undo deletes the thread"] = threads_of(desk["id"]) == []
                if Cm:
                    checks["gate sees nothing after Undo"] = Cm.pending(str(root)) == []
                notes["toast_after_undo"] = await ev("(()=>{const t=document.getElementById('toast');return t&&t.classList.contains('show')?t.innerText:''})()")

            # ---------------- 4. double tap ----------------
            await asyncio.sleep(2.2)
            p, p2 = await where("#%s-qr3" % row1), await where("#%s-qr2" % row1)   # measure first: the 2 s window must not run out while measuring
            await tap(*p, hold=0.03); await asyncio.sleep(0.12); await tap(*p, hold=0.03); await asyncio.sleep(0.5)
            checks["double tap sends once"] = len(threads_of(desk["id"])) == 1
            await tap(*p2); await asyncio.sleep(0.6)
            checks["another button on the same row within 2 s sends nothing more"] = len(threads_of(desk["id"])) == 1
            # undo it, then after the guard window the same row can be answered again
            u = await toast_undo_pos()
            if u:
                await tap(*u); await asyncio.sleep(0.8)
            await asyncio.sleep(2.3)
            await asyncio.sleep(0.3)
            p2 = await where("#%s-qr2" % row1)
            await tap(*p2); await asyncio.sleep(1.0)
            ts = threads_of(desk["id"])
            checks["after the 2 s window the row can be answered again"] = len(ts) >= 1 and ts[-1]["messages"][0]["body"] == "Already done"
            keep = len(ts)

            # ---------------- 5. comment mode ON ----------------
            await asyncio.sleep(2.2)
            cb = json.loads(await ev("(()=>{const b=document.querySelector('[data-act=comment]');const r=b.getBoundingClientRect();return JSON.stringify([r.left+r.width/2,r.top+r.height/2])})()"))
            await tap(*cb); await asyncio.sleep(1.0)
            checks["comment mode turned on"] = bool(await ev("document.documentElement.classList.contains('commenting') || !!document.querySelector('.commenting, .cbar:not([hidden])')"))
            p = await where("#%s-qr1" % "d0-t0-r2") or await where("#%s-qr3" % "d0-t0-r2")
            await tap(*p); await asyncio.sleep(1.2)
            ts = threads_of(desk["id"])
            checks["comment mode: a quick-reply tap sends exactly once"] = len(ts) == keep + 1 and ts[-1]["anchor"]["selector"] == "#d0-t0-r2"
            checks["comment mode: no composer for a quick reply"] = not await composer_open()
            # ---- 5b. comment mode still ON: the Desk's Catch up panel works (bridge exception), it is not a comment target ----
            n_before = len(threads_of(desk["id"]))

            async def tap_fixed(sel):   # a fixed-position control (the Catch up panel sits at the bottom): no scrolling, tap where the bridge says it is
                r_ = await rect_in_frame(sel)
                if not (r_ and r_["width"] > 1):   # not there (panel never opened): the checks below report it, no crash
                    return False
                fr_ = json.loads(await ev("JSON.stringify(document.querySelector('iframe.frame').getBoundingClientRect())"))
                await tap(fr_["left"] + r_["x"] + r_["width"] / 2, fr_["top"] + r_["y"] + r_["height"] / 2); await asyncio.sleep(0.7)
                return True

            async def seen(sel):
                r_ = await rect_in_frame(sel)
                return bool(r_ and r_["width"] > 0 and r_["height"] > 0)
            cu_ok = await seen("#cu-start")
            checks["cu: the page has a Catch up button"] = cu_ok
            if cu_ok:
                await asyncio.sleep(2.2)
                await tap_sel("#cu-start"); await asyncio.sleep(0.8)
                checks["cu (comment mode on): tap Catch up opens the panel"] = await seen("#cu .cu-card")
                checks["cu: ...and picks nothing (no composer right after the tap)"] = not await composer_open()
                checks["cu: the first open row is outlined"] = await seen("tr.cu-on")
                checks["cu: Back is disabled on the first question"] = await seen("#cu-back[disabled]")
                await tap_fixed("#cu-next")
                checks["cu: Next moves on (Back is enabled now), a row stays outlined"] = await seen("#cu-back:not([disabled])") and await seen("tr.cu-on")
                await tap_fixed("#cu-back")
                checks["cu: Back returns to the first question"] = await seen("#cu-back[disabled]") and await seen("tr.cu-on")
                for _ in range(15):
                    if await seen("#cu-fin:not([hidden])") or not await tap_fixed("#cu-next"):
                        break
                checks["cu: Next to the end shows the finish card"] = await seen("#cu-fin:not([hidden])") and not await seen("tr.cu-on")
                await tap_fixed("#cu-done2")
                checks["cu: Done on the finish card closes the panel"] = not await seen("#cu .cu-card")
                await tap_sel("#cu-start"); await asyncio.sleep(0.6)
                await tap_fixed("#cu-done")
                checks["cu: Done on a question closes the panel and clears the outline"] = not await seen("#cu .cu-card") and not await seen("tr.cu-on")
                checks["cu: no composer opened by any of it"] = not await composer_open()
                checks["cu: no comment created by any of it"] = len(threads_of(desk["id"])) == n_before
                notes["cu_threads"] = (n_before, len(threads_of(desk["id"])))

            await asyncio.sleep(2.2)
            p = await where("h1")   # not near the bottom, where the toast sits
            await tap(*p); await asyncio.sleep(1.2)
            notes["after_elsewhere_tap"] = await ev("JSON.stringify([...document.body.children].map(e=>e.className||e.tagName).slice(-8))")
            checks["comment mode: a tap elsewhere still opens the composer"] = bool(await composer_open())
            checks["comment mode: ...and creates no comment by itself"] = len(threads_of(desk["id"])) == keep + 1

            # ---------------- 6. forged / non-Desk ----------------
            await open_item(plain["id"])
            rr = await rect_in_frame("#%s-qr1" % row1)
            checks["non-Desk page: render has no qr-ready"] = b"__artifactHubQr=1" not in urllib.request.urlopen(f"{base}/api/plugins/artifact-hub/items/{plain['id']}/render").read()
            checks["non-Desk page: quick-reply buttons stay hidden"] = (rr is None) or rr["width"] < 1
            pf = await where("#forge-ok")
            if pf:
                await tap(*pf); await asyncio.sleep(1.0)
            checks["non-Desk page: a forged qrsend is ignored"] = threads_of(plain["id"]) == []
            await open_item(forge_desk["id"])
            pf = await where("#forge-text")
            if pf:
                await tap(*pf); await asyncio.sleep(1.0)
            checks["Desk page: a forged qrsend with another text is ignored"] = threads_of(forge_desk["id"]) == []

            # ---------------- 7. Hermes answered -> no undo ----------------
            await open_item(desk["id"])
            await asyncio.sleep(0.5)
            existing = threads_of(desk["id"])
            if existing:
                last = existing[-1]
                s.add_message(desk["id"], last["id"], "Hermes: noted.", "hermes")
                req = urllib.request.Request(f"{base}/api/plugins/artifact-hub/items/{desk['id']}/comments/{last['id']}", method="DELETE", headers={"Content-Type": "application/json"})
                try:
                    urllib.request.urlopen(req); code = 200
                except urllib.error.HTTPError as e:
                    code = e.code
                checks["Undo refused once Hermes answered (409), comment stays"] = code == 409 and any(x["id"] == last["id"] for x in threads_of(desk["id"]))
            else:
                checks["Undo refused once Hermes answered (409), comment stays"] = False  # nothing was sent earlier
    finally:
        proc.terminate(); srv.should_exit = True

    print(json.dumps(notes, indent=1, default=str)[:3000])
    for k, v in checks.items():
        print(("  ok   " if v else "  FAIL ") + k)
    if not R:
        print("  (Desk scripts not installed here: gate / locate() checks skipped)")
    ok = all(checks.values())
    print("QUICK REPLY E2E:", "PASS" if ok else "FAIL", f"({sum(checks.values())}/{len(checks)})")
    return 0 if ok else 1


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--page"); ap.add_argument("--record"); ap.add_argument("--day", default="2026-12-10")
    ap.add_argument("--bridge", help="use this bridge.js instead (to prove the test fails on a broken one)")
    a = ap.parse_args()
    sys.exit(asyncio.run(main(a.page, a.record, a.day, a.bridge)))
