"""Screenshots + DOM checks of the Secure Share page via headless Chrome and CDP, against the dev harness.

    python tests/shoot.py [OUTDIR]        # default OUTDIR = tests/shots-out (not tracked)

Self-contained: makes a TEMP HERMES_HOME, starts tests/dev_server.py on a spare loopback port, creates fresh
fictional links for each shot (values are fake), drives the page, saves PNGs, checks scrollWidth <= innerWidth,
and kills everything afterwards. Nothing real is touched.
"""
import asyncio
import base64
import glob
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
TMP = Path(tempfile.mkdtemp(prefix="ssshoot-", dir=os.environ.get("TMPDIR")))
HOME = TMP / "home"
HOME.mkdir(mode=0o700)
os.environ["HERMES_HOME"] = str(HOME)
os.environ["SECURE_SHARE_ROOT_HOME"] = str(HOME)  # the temp home is its own root, as in conftest.py
PORT = 9822
CDP_PORT = 9556
BASE = f"http://127.0.0.1:{PORT}"
PAGE = BASE + "/dashboard-plugins/secure-share/app/index.html"
os.environ["SECURE_SHARE_BASE_URL"] = BASE

spec = importlib.util.spec_from_file_location("secure_share_core_shoot", HERE / "secure_share_core.py")
core = importlib.util.module_from_spec(spec)
sys.modules["secure_share_core_shoot"] = core
spec.loader.exec_module(core)  # bootstraps the Hermes venv so websockets imports below

import websockets  # noqa: E402

CHROME = os.environ.get("CHROME_BIN") or (sorted(glob.glob(os.path.expanduser(
    "~/.cache/ms-playwright/chromium_headless_shell-*/*/chrome-headless-shell"))) or [""])[-1]
if not CHROME:
    sys.exit("set CHROME_BIN to a headless Chrome binary (chrome-headless-shell or chromium)")
FAKE_SECRET = "FAKE-demo-key-1234"
FAKE_SENT = "Tz9!demo-FAKE-viewer-passw0rd"

ONLY_390_LIGHT = {"390-light"}
VIEWPORTS = [  # suffix, width, height, mobile, dark
    ("390-light", 390, 844, True, False),
    ("390-dark", 390, 844, True, True),
    ("1280-light", 1280, 800, False, False),
]

FILL = "(()=>{const e=document.querySelector(%s);e.value=%s;e.dispatchEvent(new Event('input',{bubbles:true}));return true})()"
CLICK = "(()=>{document.querySelector(%s).click();return true})()"


def fill(sel, val):
    return FILL % (json.dumps(sel), json.dumps(val))


def click(sel):
    return CLICK % json.dumps(sel)


def hash_of(res):
    return "#" + res["url"].split("#", 1)[1]


def mk_ask_secret():
    (HOME / ".env").unlink(missing_ok=True)  # an earlier "success" shot stored a key; every shot starts clean
    return hash_of(core.create_ask("OpenAI API key", "env:OPENAI_API_KEY", purpose="For the digest bot's summaries"))


def mk_ask_login():
    return hash_of(core.create_ask("GitHub login", "login:https://github.com", purpose="So Hermes can open the repo in the browser"))


def mk_send():
    return hash_of(core.create_send("Remote browser viewer password", FAKE_SENT,
                                    note="Use it at https://example.com/viewer. Username is alex."))


def mk_expired():
    res = core.create_send("Old password", "x", ttl=1)
    time.sleep(1.6)
    return hash_of(res)


def mk_ask_env_rejected():
    (HOME / ".env").unlink(missing_ok=True)
    return hash_of(core.create_ask("OpenAI API key", "env:OPENAI_API_KEY", purpose="For the digest bot's summaries"))


SHOTS = [  # name, hash factory, [js steps], checks (js expression that must be true), optional viewport filter
    ("ask-secret", mk_ask_secret, [fill("#f-value", FAKE_SECRET)],
     "document.querySelector('#f-value').type==='password' && !document.querySelector('button[type=submit]').disabled"),
    ("ask-login", mk_ask_login, [fill("#f-identifier", "alex@example.com"), fill("#f-password", FAKE_SECRET),
                                 "document.querySelector('details').open=true;true", fill("#f-otp", "JBSWY3DPEHPK3PXP")],
     "document.querySelector('#f-password').type==='password' && document.querySelector('#f-otp').type==='password'"),
    ("success", mk_ask_secret, [fill("#f-value", FAKE_SECRET), click("button[type=submit]")],
     "document.querySelectorAll('input').length===0 && location.hash==='' && document.body.innerText.includes('Sent.')"),
    ("send-before-reveal", mk_send, [],
     "document.body.innerText.includes('You can view this once. The link stops working after you reveal it.') && !document.body.innerText.includes(%s)" % json.dumps(FAKE_SENT)),
    ("send-after-reveal", mk_send, [click("button.big")],
     "document.querySelector('.secret-box').textContent===%s && location.hash==='' && document.body.innerText.includes('Copy it now. This link no longer works.') && document.body.innerText.includes('Save it in your password manager.')" % json.dumps(FAKE_SENT)),
    ("invalid", lambda: "#AAAAAAAAAAAA.not-a-real-token", [],
     "document.body.innerText.includes(\"This link doesn't work\")"),
    ("expired", mk_expired, [], "document.body.innerText.includes('This link has expired')"),
    # a value Hermes can't store as a setting (special characters): the page says so and the item stays pending
    ("ask-env-rejected", mk_ask_env_rejected, [fill("#f-value", "Kß9-pässwört-7Q"), click("button[type=submit]")],
     "document.body.innerText.includes(\"This value has a line break or special characters, so Hermes can't save it as a setting. Ask Hermes for a file link instead.\") && !document.querySelector('button[type=submit]').disabled && document.querySelectorAll('input').length===1",
     ONLY_390_LIGHT),
]


class Browser:
    def __init__(self, ws):
        self.ws, self.n, self.logs = ws, 0, []

    async def cmd(self, method, **params):
        self.n += 1
        my = self.n
        await self.ws.send(json.dumps({"id": my, "method": method, "params": params}))
        while True:
            msg = json.loads(await self.ws.recv())
            self._note(msg)
            if msg.get("id") == my:
                return msg.get("result", {})

    def _note(self, msg):
        if msg.get("method") == "Runtime.exceptionThrown":
            self.logs.append("EXC " + msg["params"]["exceptionDetails"].get("exception", {}).get("description", "?"))
        if msg.get("method") == "Log.entryAdded" and msg["params"]["entry"]["level"] in ("error", "warning"):
            self.logs.append(msg["params"]["entry"]["level"].upper() + " " + msg["params"]["entry"]["text"][:200])
        if msg.get("method") == "Runtime.consoleAPICalled" and msg["params"]["type"] in ("error", "warning"):
            self.logs.append("CONSOLE " + " ".join(str(a.get("value", a.get("description"))) for a in msg["params"]["args"])[:200])

    async def js(self, expr):
        res = await self.cmd("Runtime.evaluate", expression=expr, awaitPromise=True, returnByValue=True)
        if "exceptionDetails" in res:
            raise RuntimeError("js failed: " + res["exceptionDetails"].get("text", "") + expr[:80])
        return res.get("result", {}).get("value")

    async def setup(self, w, h, mobile, dark):
        await self.cmd("Emulation.setDeviceMetricsOverride", width=w, height=h, deviceScaleFactor=2, mobile=mobile)
        if mobile:
            await self.cmd("Emulation.setUserAgentOverride", userAgent="Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1")
        await self.cmd("Emulation.setEmulatedMedia", features=[{"name": "prefers-color-scheme", "value": "dark" if dark else "light"}])

    async def open(self, url, wait=1.0):
        await self.cmd("Page.navigate", url="about:blank")  # a hash-only change would not reload the page
        await asyncio.sleep(0.2)
        await self.cmd("Page.navigate", url=url)
        await asyncio.sleep(wait)


async def run_shots(b, outdir, results):
    for suffix, w, h, mobile, dark in VIEWPORTS:
        await b.setup(w, h, mobile, dark)
        for name, make, steps, check, *only in SHOTS:
            if only and suffix not in only[0]:
                continue
            hash_ = make()
            await b.open(PAGE + hash_, 1.0)
            for step in steps:
                await b.js(step)
                await asyncio.sleep(0.5)
            await asyncio.sleep(0.6)
            ok = await b.js(check)
            m = json.loads(await b.js("JSON.stringify({w:document.documentElement.scrollWidth,h:document.documentElement.scrollHeight,vw:innerWidth})"))
            shot = await b.cmd("Page.captureScreenshot", format="png")
            path = outdir / f"{name}-{suffix}.png"
            path.write_bytes(base64.b64decode(shot["data"]))
            overflow = m["w"] > m["vw"]
            results.append((path.name, bool(ok), not overflow))
            print(f"{path.name}: scrollW={m['w']} innerW={m['vw']} h={m['h']} {'OVERFLOW' if overflow else 'ok'} check={'ok' if ok else 'FAIL'}")


async def run_flows(b, results):
    """Behaviour checks that don't need a picture: sign-in round trip, offline view."""
    await b.setup(390, 844, True, False)

    def record(name, ok):
        results.append((name, bool(ok), True))
        print(f"flow {name}: {'ok' if ok else 'FAIL'}")

    # signed out -> button stashes the hash in sessionStorage -> login -> back with the link restored and the stash deleted
    hash_ = mk_ask_secret()
    urllib.request.urlopen(BASE + "/_dev/auth/off").read()
    await b.open(PAGE + hash_, 1.0)
    record("signed-out view", "Sign in to continue" in await b.js("document.body.innerText"))
    await b.js(click(".actions button"))
    await asyncio.sleep(1.5)
    # L2: the link is taken out of the address bar as soon as the page has read it, also after the sign-in round trip
    record("link kept out of the address bar", await b.js("location.pathname + location.search + location.hash") == "/dashboard-plugins/secure-share/app/index.html")
    record("stash deleted after restore", await b.js("sessionStorage.getItem('secure-share-hash')") is None)
    record("restored link shows the request", "Hermes is asking for" in await b.js("document.body.innerText") and "OpenAI API key" in await b.js("document.body.innerText"))
    record("localStorage never used", await b.js("localStorage.length") == 0)

    # network error -> Retry view
    ident = (await b.cmd("Page.addScriptToEvaluateOnNewDocument", source="window.fetch=()=>Promise.reject(new TypeError('offline'))"))["identifier"]
    await b.open(PAGE + mk_ask_secret(), 1.0)
    txt = await b.js("document.body.innerText")
    record("network error view has Retry", "Couldn't reach the server" in txt and "Retry" in txt)
    await b.cmd("Page.removeScriptToEvaluateOnNewDocument", identifier=ident)


async def run_flows_2(b, results):
    """Flows that need a working fetch (a fresh browser, without the offline stub)."""
    await b.setup(390, 844, True, False)

    def record(name, ok):
        results.append((name, bool(ok), True))
        print(f"flow {name}: {'ok' if ok else 'FAIL'}")

    # layout and labels on the ask pages (the UX critique's fixes)
    await b.open(PAGE + mk_ask_login(), 1.0)
    num = lambda expr: b.js(expr)  # noqa: E731
    record("login: toggles have accessible names", await b.js("[...document.querySelectorAll('.toggle')].map(t=>t.getAttribute('aria-label')).join('|')") == "Show password|Show 2FA key")
    record("login: 2FA field has a visible label", await b.js("(document.querySelector('label[for=f-otp]')||{}).textContent") == "2FA setup key")
    record("login: disclosure has a CSS chevron, no glyph", await b.js("getComputedStyle(document.querySelector('summary'),'::after').content") != "none" and "\u25bc" not in await b.js("document.body.innerText"))
    await b.open(PAGE + mk_ask_secret(), 1.0)
    record("header lines up with the card content", abs(await b.js("document.querySelector('.brand svg path:nth-child(2)').getBoundingClientRect().left") - await b.js("(()=>{const c=document.querySelector('#card');const s=getComputedStyle(c);return c.getBoundingClientRect().left+parseFloat(s.borderLeftWidth)+parseFloat(s.paddingLeft)})()")) <= 1)
    record("card padding equal top and bottom, last child flush", await b.js("(()=>{const c=document.querySelector('#card');const s=getComputedStyle(c);return s.paddingTop===s.paddingBottom && getComputedStyle(c.lastElementChild).marginBottom==='0px'})()"))
    record("one lock only, no lock tile in the card", await b.js("document.querySelectorAll('#card .badge').length===0 && [...document.querySelectorAll('#card svg')].filter(s=>s.getClientRects().length>0).length===1"))
    record("headline is the label, purpose is no bigger than body", await b.js("(()=>{const h=document.querySelector('h1');const p=document.querySelector('.purpose');return h.textContent==='OpenAI API key' && !h.textContent.includes(':') && parseFloat(getComputedStyle(p).fontSize)<=parseFloat(getComputedStyle(document.body).fontSize) && parseFloat(getComputedStyle(h).fontSize)>parseFloat(getComputedStyle(p).fontSize)})()"))
    record("privacy line sits right under the headline", await b.js("(()=>{const k=[...document.querySelector('#card').children].map(e=>e.className||e.tagName);return k.indexOf('callout privacy')>=0 && k.indexOf('callout privacy')<=3})()"))
    record("expiry is the last thing in the card", await b.js("document.querySelector('#card').lastElementChild.className==='expiry' && /^Link expires in /.test(document.querySelector('.expiry').textContent)"))
    record("ghost secondary button", await b.js("document.querySelector('button.ghost').textContent==='Not now' && getComputedStyle(document.querySelector('button.ghost')).backgroundColor==='rgba(0, 0, 0, 0)'"))
    record("corner radii: card 16, controls 10", await b.js("getComputedStyle(document.querySelector('#card')).borderTopLeftRadius==='16px' && ['input','button.primary','button.ghost'].every(q=>getComputedStyle(document.querySelector(q)).borderTopLeftRadius==='10px')"))

    # framed: the page refuses to render
    await b.open(BASE + "/_dev/framed", 1.0)
    inner = await b.js("(()=>{const f=document.querySelector('iframe');return f&&f.contentDocument?f.contentDocument.body.innerText:null})()")
    record("framed page renders nothing but a notice", inner is not None and "Open this link directly" in inner and "OpenAI" not in inner)

    # decline
    h = mk_ask_secret()
    await b.open(PAGE + h, 1.0)
    await b.js(click("button.ghost"))
    await asyncio.sleep(0.8)
    record("decline", "nothing was sent" in await b.js("document.body.innerText") and core.status(h[1:].split('.')[0])["state"] == "declined")

    # button disabled while empty, enabled after typing
    await b.open(PAGE + mk_ask_secret(), 1.0)
    record("send disabled when empty", await b.js("document.querySelector('button[type=submit]').disabled"))
    await b.js(fill("#f-value", "abc"))
    record("send enabled after typing", not await b.js("document.querySelector('button[type=submit]').disabled"))
    await b.js(click(".toggle"))
    record("show toggle unmasks", await b.js("document.querySelector('#f-value').type") == "text")
    record("input attributes", await b.js("(()=>{const e=document.querySelector('#f-value');return e.autocomplete==='one-time-code'&&e.getAttribute('autocapitalize')==='off'&&e.getAttribute('autocorrect')==='off'&&e.spellcheck===false})()"))

    # hostile label/note render as text
    evil = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script>'
    res = core.create_send(evil, "v", note=evil)
    await b.open(PAGE + hash_of(res), 1.0)
    record("untrusted label/note are text", not await b.js("window.__pwned") and await b.js("document.querySelectorAll('h1 img, .note img, .card script').length") == 0
           and "<img" in await b.js("document.querySelector('h1').textContent"))

    # reveal, copy button feedback, second visit says used
    h = mk_send()
    await b.open(PAGE + h, 1.0)
    await b.js("navigator.clipboard.writeText=()=>Promise.resolve(); true")
    await b.js(click("button.big"))
    await asyncio.sleep(0.8)
    await b.js(click("button.primary"))
    await asyncio.sleep(0.4)
    record("copy shows Copied", await b.js("document.querySelector('button.primary').textContent") == "Copied ✓")
    await b.open(PAGE + h, 1.0)
    record("second visit: already used", "already used" in await b.js("document.body.innerText"))

    # hide after 60 s away (virtual time), then Show again
    h = mk_send()
    await b.open(PAGE + h, 1.0)
    await b.js(click("button.big"))
    await asyncio.sleep(0.8)
    await b.js("Object.defineProperty(document,'visibilityState',{get:()=>'hidden',configurable:true});document.dispatchEvent(new Event('visibilitychange'));true")
    await b.cmd("Emulation.setVirtualTimePolicy", policy="advance", budget=65000)
    for _ in range(40):
        await asyncio.sleep(0.25)
        if await b.js("document.querySelector('.hidden-note') && !document.querySelector('.hidden-note').hidden"):
            break
    record("hidden for safety after 60s away", await b.js("document.querySelector('.secret-box').hidden && document.querySelector('.secret-box').textContent===''"))
    await b.cmd("Emulation.setVirtualTimePolicy", policy="pause")
    await b.js("Object.defineProperty(document,'visibilityState',{get:()=>'visible',configurable:true});true")
    await b.js(click("button.ghost"))
    record("show again works", await b.js("!document.querySelector('.secret-box').hidden && document.querySelector('.secret-box').textContent.length>5"))


async def main(outdir):
    outdir.mkdir(parents=True, exist_ok=True)
    env = {**os.environ, "HERMES_HOME": str(HOME)}
    server = subprocess.Popen([sys.executable, str(HERE / "tests" / "dev_server.py"), str(PORT)], env=env,
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    prof = tempfile.mkdtemp(prefix="chrome-", dir=str(TMP))
    chrome = subprocess.Popen([CHROME, f"--remote-debugging-port={CDP_PORT}", f"--user-data-dir={prof}", "--no-sandbox",
                               "--hide-scrollbars", "about:blank"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    results = []
    try:
        for _ in range(80):
            try:
                urllib.request.urlopen(BASE + "/_dev/auth/on", timeout=1).read()
                break
            except Exception:
                time.sleep(0.25)
        for _ in range(50):
            try:
                tabs = json.load(urllib.request.urlopen(f"http://127.0.0.1:{CDP_PORT}/json"))
                ws_url = next(t["webSocketDebuggerUrl"] for t in tabs if t["type"] == "page")
                break
            except Exception:
                time.sleep(0.2)
        async with websockets.connect(ws_url, max_size=64 * 1024 * 1024) as ws:
            b = Browser(ws)
            await b.cmd("Runtime.enable")
            await b.cmd("Log.enable")
            await b.cmd("Page.enable")
            await run_shots(b, outdir, results)
            urllib.request.urlopen(BASE + "/_dev/auth/on").read()
            await run_flows(b, results)
            await run_flows_2(b, results)
            logs = sorted(set(b.logs))
        if logs:
            print("CONSOLE (deduped):")
            for line in logs:
                print("  ", line)
    finally:
        chrome.kill()
        server.kill()
        shutil.rmtree(TMP, ignore_errors=True)
    bad = [r for r in results if not (r[1] and r[2])]
    print(f"\n{len(results)} checks, {len(bad)} failing")
    for r in bad:
        print("FAIL:", r)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main(Path(sys.argv[1]) if len(sys.argv) > 1 else HERE / "tests" / "shots-out")))
