"""Real-browser touch regression test of the injected bridge (mobile-emulated headless Chromium over CDP).

    PYTHONPATH=<dir with playwright> python plugin/tests/bridge_touch_smoke.py [--bridge PATH]

Embeds /items/{id}/render in a sandboxed iframe (like the viewer) at 390x844 with touch emulation, turns comment mode on
with the viewer's postMessage, then checks: a finger tap picks exactly once (selector for the tapped element, no link
navigation); a drag (scroll) does not pick and still scrolls; a mouse click still picks once; outside comment mode a tap
picks nothing. ``--bridge PATH`` swaps in another bridge.js (to prove the test fails on the old one).

Desk quick replies (phase 2, same phone setup, no viewer): on a dated Desk page a tap on a [data-qr] button sends exactly one "qrsend"
(text, anchor of its tr[id]) with comment mode off AND on, a double tap or a second button on the row inside 2 s sends nothing more,
comment mode still picks elsewhere, the anchor maps back to the same row with the Desk's own locate() and text guard (when the Desk
scripts are installed), and on a non-Desk page the buttons stay hidden and a tap sends nothing. The comment, toast and Undo half
(needs the viewer) is quick_reply_e2e.py.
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

            async def rect_of(sel):   # rect of sel in the frame, or None when nothing matches (no text fallback: anchor text is empty)
                await ev("msgs.length=0; post({type:'pins',pins:[{tid:'t_1',n:1,anchor:{selector:%s,text:'',xpct:.5,ypct:.5},status:'open'}],showResolved:false})" % json.dumps(sel))
                await asyncio.sleep(0.5)
                an = [m for m in json.loads(await ev("JSON.stringify(msgs)")) if m["type"] == "anchors"][-1]["positions"][0]["rect"]
                await ev("post({type:'pins',pins:[],showResolved:false})"); await asyncio.sleep(0.4)
                return an if an and an["width"] > 0 and an["height"] > 0 else None
            taplog = []   # (picks, qrsends) seen right after each tap_sel tap
            async def tap_sel(sel):
                x_, y_ = await center(sel)
                await touch("touchStart", [(x_, y_)]); await asyncio.sleep(0.05); await touch("touchEnd", []); await asyncio.sleep(0.7)
                taplog.append((len(await picks()), len(await qrs())))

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

            # ------------------------------------------------ phase 2: Desk quick replies ------------------------------------------------
            import qr_support
            from artifact_hub_core import store as storemod
            st = storemod.get_store()
            seed = root / "seed"
            (seed / "the-desk-2026-12-10.html").write_text(qr_support.synthetic_desk(), encoding="utf-8")
            (seed / "notes.html").write_text(qr_support.synthetic_desk(), encoding="utf-8")
            origin = {"session_id": "dev", "platform": "harness", "tool": "seed"}
            desk_id = st.publish(str(seed / "the-desk-2026-12-10.html"), title="The Desk · Thu Dec 10", project="t", origin=origin)[0]["id"]
            plain_id = st.publish(str(seed / "notes.html"), title="Bill notes", project="t", origin=origin)[0]["id"]
            r["desk_id"] = desk_id
            seq = [0]

            async def load_item(iid):
                seq[0] += 1
                pg = root / f"parent-{seq[0]}.html"
                pg.write_text(parent.read_text().replace(f"items/{expl}/render", f"items/{iid}/render"))
                await cmd("Page.navigate", url=f"file://{pg}")
                await asyncio.sleep(3)
            async def qrs():
                return [m for m in json.loads(await ev("JSON.stringify(msgs)")) if m["type"] == "qrsend"]
            async def tapc(x, y, hold=0.05):
                await touch("touchStart", [(x, y)]); await asyncio.sleep(hold); await touch("touchEnd", [])

            await load_item(desk_id)
            qx, qy = await center("#d0-t0-r1-qr2")          # "Already done"
            qx3, qy3 = await center("#d0-t0-r1-qr3")
            r["qr_visible"] = qx > 0 and qy > 0
            # a. comment mode OFF: one tap, one qrsend, no pick
            await ev("msgs.length=0")
            await tapc(qx, qy); await asyncio.sleep(0.8)
            r["qr_off"] = await qrs(); r["qr_off_picks"] = len(await picks())
            # b. double tap + a second button of the same row inside 2 s: nothing more
            await asyncio.sleep(2.3); await ev("msgs.length=0")
            await tapc(qx, qy, 0.03); await asyncio.sleep(0.1); await tapc(qx, qy, 0.03); await asyncio.sleep(0.2); await tapc(qx3, qy3); await asyncio.sleep(0.6)
            r["qr_double"] = await qrs()
            await asyncio.sleep(2.3); await ev("msgs.length=0")          # c. after the window it sends again
            await tapc(qx3, qy3); await asyncio.sleep(0.6)
            r["qr_after_window"] = await qrs()
            # d. a swipe that starts on a button is a scroll, not a reply
            await asyncio.sleep(2.3); await ev("msgs.length=0")
            await touch("touchStart", [(qx, qy)])
            for k in range(1, 7):
                await touch("touchMove", [(qx, qy - 10 * k)]); await asyncio.sleep(0.03)
            await touch("touchEnd", []); await asyncio.sleep(0.6)
            r["qr_swipe"] = await qrs()
            # e. comment mode ON: a quick reply still sends once (no pick); a tap elsewhere still picks (no qrsend)
            await ev("post({type:'mode',comment:true})"); await asyncio.sleep(0.3)
            await asyncio.sleep(2.3); await ev("msgs.length=0")
            await tapc(qx, qy); await asyncio.sleep(0.8)
            r["qr_on"] = await qrs(); r["qr_on_picks"] = len(await picks())
            await asyncio.sleep(2.3); await ev("msgs.length=0")
            hx, hy = await center("h1")
            await tapc(hx, hy); await asyncio.sleep(0.8)
            r["qr_on_elsewhere"] = await qrs(); r["qr_on_elsewhere_picks"] = await picks()
            await ev("msgs.length=0")
            mx, my = await center("#d0-t0-r1-qr2")
            await cmd("Input.dispatchMouseEvent", type="mouseMoved", x=mx, y=my)           # mouse in comment mode too
            await cmd("Input.dispatchMouseEvent", type="mousePressed", x=mx, y=my, button="left", clickCount=1)
            await cmd("Input.dispatchMouseEvent", type="mouseReleased", x=mx, y=my, button="left", clickCount=1)
            await asyncio.sleep(0.8)
            r["qr_mouse_on"] = await qrs(); r["qr_mouse_on_picks"] = len(await picks())
            # g. comment mode ON: the Catch up panel works (bridge exception for #cu-start / #cu), nothing is picked or sent
            await ev("msgs.length=0")
            r["cu_closed_before"] = await rect_of("#cu .cu-card") is None
            await tap_sel("#cu-start")
            r["cu_start_picks"], r["cu_start_qrs"] = taplog[-1]
            r["cu_open"] = await rect_of("#cu .cu-card") is not None
            r["cu_row1_on"] = await rect_of("#d0-t0-r1.cu-on") is not None
            await tap_sel("#cu-next")
            r["cu_next_row2_on"] = await rect_of("#d0-t0-r2.cu-on") is not None and await rect_of("#d0-t0-r1.cu-on") is None
            await tap_sel("#cu-back")
            r["cu_back_row1_on"] = await rect_of("#d0-t0-r1.cu-on") is not None
            await tap_sel("#cu-next"); await tap_sel("#cu-next")
            r["cu_finish_card"] = await rect_of("#cu-fin") is not None and await rect_of("#cu-main") is None
            await tap_sel("#cu-back2")
            r["cu_back_from_finish_row2_on"] = await rect_of("#d0-t0-r2.cu-on") is not None
            # an ordinary row tap while the panel is OPEN still picks (the exception is only the button and the panel). The walk scrolled
            # row 2 to the top of the page, above the panel (row 3 would sit under it).
            await ev("msgs.length=0")
            rx, ry = await center("#d0-t0-r2-c0 p")
            await tapc(rx, ry); await asyncio.sleep(0.8)
            r["cu_open_row_pick"] = await picks(); await ev("msgs.length=0")
            await tap_sel("#cu-next"); await tap_sel("#cu-done2")
            r["cu_done2_closed"] = await rect_of("#cu .cu-card") is None and await rect_of("tr.cu-on") is None
            await tap_sel("#cu-start"); await tap_sel("#cu-done")
            r["cu_done_closed"] = await rect_of("#cu .cu-card") is None and await rect_of("tr.cu-on") is None
            r["cu_all_picks"] = sum(a for a, _ in taplog); r["cu_all_qrs"] = sum(b for _, b in taplog); r["cu_taps"] = len(taplog)
            await asyncio.sleep(1.0); await ev("msgs.length=0")
            rx, ry = await center("#d0-t0-r3-c0 p")        # panel closed again: an ordinary row picks as before
            await tapc(rx, ry); await asyncio.sleep(0.8)
            r["cu_after_row_pick"] = await picks()
            # mouse click on the Catch up button in comment mode (desktop): opens it, no pick
            await ev("msgs.length=0")
            cxm, cym = await center("#cu-start")
            await cmd("Input.dispatchMouseEvent", type="mouseMoved", x=cxm, y=cym)
            await cmd("Input.dispatchMouseEvent", type="mousePressed", x=cxm, y=cym, button="left", clickCount=1)
            await cmd("Input.dispatchMouseEvent", type="mouseReleased", x=cxm, y=cym, button="left", clickCount=1)
            await asyncio.sleep(0.8)
            r["cu_mouse_picks"] = len(await picks()); r["cu_mouse_open"] = await rect_of("#cu .cu-card") is not None
            await tap_sel("#cu-done")
            # f. non-Desk page: buttons hidden, a tap in the same place sends nothing
            await load_item(plain_id)
            await ev("msgs.length=0; post({type:'pins',pins:[{tid:'t_1',n:1,anchor:{selector:'#d0-t0-r1-qr2',text:''},status:'open'}],showResolved:false})"); await asyncio.sleep(0.6)
            pos = [m for m in json.loads(await ev("JSON.stringify(msgs)")) if m["type"] == "anchors"]
            r["plain_qr_rect"] = pos[-1]["positions"][0]["rect"] if pos else None
            await ev("post({type:'pins',pins:[],showResolved:false}); msgs.length=0"); await asyncio.sleep(0.4)
            await tapc(qx, qy); await asyncio.sleep(0.8)
            r["plain_taps"] = await qrs()
            r["plain_flag"] = "__artifactHubQr=1;" in urllib.request.urlopen(f"http://127.0.0.1:{port}/api/plugins/artifact-hub/items/{plain_id}/render").read().decode()
            # h. non-Desk page, comment mode on: the exception does not apply (no flag): a tap on the same button is a normal pick
            await ev("post({type:'mode',comment:true})"); await asyncio.sleep(0.3); await ev("msgs.length=0")
            await tap_sel("#cu-start")
            r["plain_cu_picks"] = taplog[-1][0]; r["plain_cu_open"] = await rect_of("#cu .cu-card") is not None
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
    qa = lambda L, i=0: (L[i]["anchor"] if len(L) > i else {})  # noqa: E731
    desk_checks = {
        "qr: buttons visible on a dated Desk page": bool(r.get("qr_visible")),
        "qr tap (comment mode off) -> exactly one qrsend 'Already done', no pick": len(r["qr_off"]) == 1 and r["qr_off"][0]["text"] == "Already done" and r["qr_off_picks"] == 0,
        "qr anchor = the enclosing row (#d0-t0-r1) with its text": qa(r["qr_off"]).get("selector") == "#d0-t0-r1" and qa(r["qr_off"]).get("text", "").startswith("1. Delete the 13"),
        "qr anchor text leaves out the generated -g cell": "Not now" not in qa(r["qr_off"]).get("text", "x"),
        "qr double tap + 2nd button inside 2 s -> one qrsend": len(r["qr_double"]) == 1,
        "qr again after the 2 s window -> one more qrsend": len(r["qr_after_window"]) == 1 and r["qr_after_window"][0]["text"] == "Not true any more",
        "qr swipe starting on a button -> nothing sent": r["qr_swipe"] == [],
        "comment mode on: qr tap -> one qrsend, no pick": len(r["qr_on"]) == 1 and r["qr_on_picks"] == 0,
        "comment mode on: tap elsewhere -> one pick, no qrsend": len(r["qr_on_elsewhere_picks"]) == 1 and r["qr_on_elsewhere"] == [],
        "comment mode on: mouse click on a qr button -> one qrsend, no pick": len(r["qr_mouse_on"]) == 1 and r["qr_mouse_on_picks"] == 0,
        "non-Desk page: render has no qr flag": r["plain_flag"] is False,
        "non-Desk page: qr buttons hidden (zero size)": not r["plain_qr_rect"] or r["plain_qr_rect"]["width"] < 1,
        "non-Desk page: a tap where the button would be sends nothing": r["plain_taps"] == [],
        # Catch up while comment mode is on
        "cu (comment mode on): panel starts closed": r["cu_closed_before"],
        "cu: tap Catch up -> panel opens, row 1 outlined, no pick, no qrsend": r["cu_open"] and r["cu_row1_on"] and r["cu_start_picks"] == 0 and r["cu_start_qrs"] == 0,
        "cu: Next -> row 2 outlined (row 1 no longer)": r["cu_next_row2_on"],
        "cu: Back -> row 1 outlined again": r["cu_back_row1_on"],
        "cu: Next past the last row -> finish card": r["cu_finish_card"],
        "cu: Back from the finish card -> last question": r["cu_back_from_finish_row2_on"],
        "cu: panel OPEN, tap on an ordinary row -> still exactly one pick": len(r["cu_open_row_pick"]) == 1 and "r2" in r["cu_open_row_pick"][0]["anchor"]["selector"] + r["cu_open_row_pick"][0]["anchor"]["text"],
        "cu: Done on the finish card closes the panel and clears the outline": r["cu_done2_closed"],
        "cu: Done on the question card closes the panel": r["cu_done_closed"],
        "cu: stepping through (Catch up/Next/Back/Done, 10 taps) made no pick and no qrsend": r["cu_taps"] >= 10 and r["cu_all_picks"] == 0 and r["cu_all_qrs"] == 0,
        "cu: panel closed again, ordinary row tap -> one pick": len(r["cu_after_row_pick"]) == 1,
        "cu: mouse click on Catch up in comment mode -> opens, no pick": r["cu_mouse_open"] and r["cu_mouse_picks"] == 0,
        "non-Desk page (no flag), comment mode on: a tap on a same-looking button is a pick and opens nothing": r["plain_cu_picks"] == 1 and not r["plain_cu_open"],
    }
    R_, Cm_ = None, None
    try:
        if (Path(os.path.expanduser("~/.hermes/scripts")) / "coo_desk_comments.py").is_file():
            sys.path.insert(0, os.path.expanduser("~/.hermes/scripts"))
            import coo_desk_render as R_, coo_desk_comments as Cm_  # noqa: E402
    except Exception as exc:  # noqa: BLE001
        print("  (Desk scripts not importable, locate() checks skipped: %s)" % exc)
        R_ = None
    if R_ and r["qr_off"]:
        from quick_reply_e2e import synthetic_record
        rec = synthetic_record(R_, "2026-12-10")
        loc = R_.locate(rec, r["qr_off"][0]["anchor"]["selector"])
        desk_checks["locate() maps the qr anchor to row 1"] = bool(loc and loc["row"] == 1)
        desk_checks["Desk text guard accepts the qr anchor (not stale)"] = bool(loc and Cm_._anchor_matches(r["qr_off"][0]["anchor"], loc))
    checks.update(desk_checks)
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
