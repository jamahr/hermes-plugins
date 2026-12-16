"""Headless Chromium: PDF/PNG export and thumbnail capture, locked down.

The page is never loaded from ``file://``. The composed snapshot (assets already inlined) is served from an ephemeral
127.0.0.1 server on a random port that holds only that one document under a random path; Chromium is driven over CDP
with ``Fetch`` interception that fails every request except that origin and https to public hosts (no loopback, private,
link-local, CGNAT or metadata ranges, numeric IP forms included). The document carries the same network CSP as the
viewer frame. When this process is root, Chromium runs as ``nobody`` (``setpriv``) inside ``bwrap`` with /root hidden
and a throwaway HOME/profile on a tmpfs. ``--no-sandbox`` stays only because Chromium's own sandbox cannot start here
(no unprivileged user namespaces, and it refuses to run sandboxed as root). One Chromium at a time per process; the
rest queue (a few) or get 429. 30 s hard limit, the whole process group is killed.
"""

from __future__ import annotations

import base64
import collections
import glob
import http.server
import io
import ipaddress
import json
import os
import re
import secrets
import shutil
import signal
import socket
import stat as statmod
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from urllib.parse import urlsplit

from . import paths, render
from .paths import Refused

TIMEOUT = 30
AUTO_THUMBS = True  # tests switch this off
MAX_QUEUE = 4        # renders allowed to wait behind the running one; more get 429
QUEUE_WAIT = 90.0
BLOCKED_LOG: "collections.deque[tuple[str, str]]" = collections.deque(maxlen=500)  # (url, reason) of every request refused
_CHROME_GLOB = "~/.cache/ms-playwright/chromium_headless_shell-*/*/chrome-headless-shell"
NOBODY = 65534
BLOCKED_SCHEMES = ["ws://*", "wss://*", "file://*", "ftp://*"]  # belt and braces; the proxy is what actually stops WebSockets
CAPTURE_CSP = "sandbox allow-scripts; " + render.NET_POLICY  # no popups, no modals, no forms, no downloads, no network but CDNs


def chrome_path() -> str | None:
    env = os.environ.get("ARTIFACT_HUB_CHROME")
    if env and os.path.isfile(env):
        return env
    cands = sorted(glob.glob(os.path.expanduser(_CHROME_GLOB)))
    return cands[-1] if cands else shutil.which("chromium") or shutil.which("chrome-headless-shell")


# ---- one Chromium at a time ------------------------------------------------------------------------------------

_slot = threading.Lock()
_waiting = 0
_wlock = threading.Lock()


class _Slot:
    def __enter__(self):
        global _waiting
        with _wlock:
            if _waiting >= MAX_QUEUE:
                raise Refused("busy", "too many exports are waiting; try again in a minute", 429)
            _waiting += 1
        got = False
        try:
            got = _slot.acquire(timeout=QUEUE_WAIT)
        finally:
            with _wlock:
                _waiting -= 1
        if not got:
            raise Refused("busy", "the renderer is busy; try again in a minute", 429)
        return self

    def __exit__(self, *exc):
        _slot.release()


# ---- network policy ---------------------------------------------------------------------------------------------

_resolve = socket.getaddrinfo  # tests replace this
_NATIVE_NETS = [ipaddress.ip_network(n) for n in (
    "0.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "192.0.0.0/24", "198.18.0.0/15", "224.0.0.0/3",
    "::/128", "::1/128", "fc00::/7", "fe80::/10", "ff00::/8", "2001::/32", "100::/64")]


def ip_is_public(ip) -> bool:
    if isinstance(ip, ipaddress.IPv6Address):
        if ip.ipv4_mapped is not None:
            return ip_is_public(ip.ipv4_mapped)
        if ip.sixtofour is not None:
            return ip_is_public(ip.sixtofour)
        if ip in ipaddress.ip_network("64:ff9b::/96"):  # NAT64: the low 32 bits are an IPv4 address
            return ip_is_public(ipaddress.IPv4Address(int(ip) & 0xFFFFFFFF))
    if not ip.is_global or ip.is_multicast or ip.is_reserved or ip.is_link_local or ip.is_loopback or ip.is_unspecified:
        return False
    return not any(ip in n for n in _NATIVE_NETS if n.version == ip.version)


def _numeric_host(host: str):
    """IPv4/IPv6 literal in any spelling (127.1, 0x7f.0.0.1, 2130706433, [::1]) -> address, or None for a name."""
    h = host.strip("[]")
    try:
        return ipaddress.ip_address(h)
    except ValueError:
        pass
    if re.fullmatch(r"[0-9a-fA-FxX.]+", h):
        try:
            return ipaddress.IPv4Address(socket.inet_aton(h))
        except OSError:
            return False  # looks numeric but is not a valid address: refuse
    return None


def resolve_public(host: str, cache: dict | None = None) -> list[str] | None:
    """Resolve ``host`` and return its addresses only if every one is public (else None). Numeric spellings of an IP are
    parsed, never resolved. The proxy connects to exactly these addresses, so DNS cannot change its mind afterwards."""
    host = (host or "").rstrip(".")
    if not host or has_ctl(host):
        return None
    if cache is not None and host in cache:
        return cache[host]
    ip = _numeric_host(host)
    if ip is False:
        out = None
    elif ip is not None:
        out = [str(ip)] if ip_is_public(ip) else None
    else:
        try:
            infos = _resolve(host, None, type=socket.SOCK_STREAM)
            addrs = sorted({i[4][0].split("%")[0] for i in infos})
            out = addrs if addrs and all(ip_is_public(ipaddress.ip_address(a)) for a in addrs) else None
        except (OSError, ValueError):
            out = None
    if cache is not None:
        cache[host] = out
    return out


def host_is_public(host: str, cache: dict | None = None) -> bool:
    return resolve_public(host, cache) is not None


def has_ctl(s: str) -> bool:
    return any(ord(c) < 0x20 or ord(c) == 0x7F for c in s)


def url_allowed(url: str, origin: str, cache: dict | None = None) -> tuple[bool, str]:
    """May Chromium fetch ``url``? Only the ephemeral document origin, data:/blob:/about:blank, and https to public hosts."""
    try:
        u = urlsplit(url)
    except ValueError:
        return False, "unparseable url"
    scheme = (u.scheme or "").lower()
    if scheme in ("data", "blob"):
        return True, "inline"
    if scheme == "about":
        return (url == "about:blank"), "about"
    if scheme == "http":
        if f"http://{u.hostname}:{u.port}" == origin and "@" not in u.netloc:
            return True, "document origin"
        return False, "http to anything but the document origin"
    if scheme == "https":
        if u.username or u.password:
            return False, "credentials in url"
        try:
            host = u.hostname
        except ValueError:
            return False, "bad host"
        if host_is_public(host or "", cache):
            return True, "public https"
        return False, "https to a non-public host"
    return False, f"scheme {scheme or '?'} is not allowed"


# ---- the one-document server ------------------------------------------------------------------------------------

class _DocServer:
    def __init__(self, doc: bytes, csp: str):
        self.token = secrets.token_urlsafe(18)
        self.path = f"/{self.token}/index.html"
        body, header_csp = doc, csp
        path = self.path

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _send(self, head_only: bool):
                if self.path.split("?", 1)[0] != path:
                    self.send_response(404)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.send_header("X-Content-Type-Options", "nosniff")
                if header_csp:
                    self.send_header("Content-Security-Policy", header_csp)
                self.end_headers()
                if not head_only:
                    self.wfile.write(body)

            def do_GET(self):
                self._send(False)

            def do_HEAD(self):
                self._send(True)

        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.port = self.httpd.server_address[1]
        self.origin = f"http://127.0.0.1:{self.port}"
        self.url = self.origin + self.path
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True, name="ah-docserver")
        self.thread.start()

    def close(self):
        try:
            self.httpd.shutdown()
            self.httpd.server_close()
        except Exception:  # noqa: BLE001
            pass


# ---- the filtering proxy -----------------------------------------------------------------------------------------
# Chromium is started with --proxy-server pointing here and loopback NOT bypassed, so every connection it makes, WebSockets
# and DNS included, passes the same policy as the Fetch interception, and https connects only to the addresses checked.

class _Proxy:
    def __init__(self, origin: str, doc_port: int):
        import socketserver
        outer = self
        self.origin, self.doc_port, self.cache = origin, doc_port, {}

        class H(socketserver.BaseRequestHandler):
            def handle(self):
                try:
                    outer.serve(self.request)
                except Exception:  # noqa: BLE001 - a broken connection is just closed
                    pass

        class S(socketserver.ThreadingMixIn, socketserver.TCPServer):
            daemon_threads = True
            allow_reuse_address = True

        self.srv = S(("127.0.0.1", 0), H)
        self.port = self.srv.server_address[1]
        threading.Thread(target=self.srv.serve_forever, daemon=True, name="ah-proxy").start()

    def close(self):
        try:
            self.srv.shutdown()
            self.srv.server_close()
        except Exception:  # noqa: BLE001
            pass

    @staticmethod
    def _deny(sock, url, why):
        BLOCKED_LOG.append((url[:300], "proxy: " + why))
        try:
            sock.sendall(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
        except OSError:
            pass

    def serve(self, sock):
        sock.settimeout(15)
        buf = b""
        while b"\r\n\r\n" not in buf and len(buf) < 32768:
            chunk = sock.recv(4096)
            if not chunk:
                return
            buf += chunk
        head, _, rest = buf.partition(b"\r\n\r\n")
        line = head.split(b"\r\n", 1)[0].decode("latin-1")
        parts = line.split(" ")
        if len(parts) != 3:
            return
        method, target = parts[0].upper(), parts[1]
        if method == "CONNECT":
            host, _, port = target.rpartition(":")
            addrs = resolve_public(host.strip("[]"), self.cache)
            if addrs is None or not port.isdigit() or not 0 < int(port) < 65536:
                return self._deny(sock, "connect://" + target, "CONNECT to a non-public host")
            up = None
            for a in addrs:
                try:
                    up = socket.create_connection((a, int(port)), timeout=10)
                    break
                except OSError:
                    continue
            if up is None:
                return self._deny(sock, "connect://" + target, "unreachable")
            sock.sendall(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            if rest:
                up.sendall(rest)
            self._relay(sock, up)
            return
        ok, why = url_allowed(target, self.origin, self.cache)
        u = urlsplit(target)
        if not ok or u.scheme != "http" or method not in ("GET", "HEAD"):
            return self._deny(sock, target, why if not ok else "only GET/HEAD to the document origin")
        up = socket.create_connection(("127.0.0.1", self.doc_port), timeout=10)
        path = (u.path or "/") + ("?" + u.query if u.query else "")
        up.sendall(f"{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{self.doc_port}\r\nConnection: close\r\n\r\n".encode("latin-1"))
        self._relay(sock, up)

    @staticmethod
    def _relay(a, b):
        import select
        end = time.monotonic() + TIMEOUT + 5
        socks = [a, b]
        try:
            while time.monotonic() < end:
                r, _, _ = select.select(socks, [], [], 1.0)
                for s_ in r:
                    data = s_.recv(65536)
                    if not data:
                        return
                    (b if s_ is a else a).sendall(data)
        except OSError:
            pass
        finally:
            for s_ in (a, b):
                try:
                    s_.close()
                except OSError:
                    pass


# ---- launching Chromium -----------------------------------------------------------------------------------------

def _nobody_can_run(path: str) -> bool:
    p = Path(path)
    for part in [*reversed(p.parents), p]:
        try:
            m = os.stat(part).st_mode
        except OSError:
            return False
        if not m & 0o001 or (part == p and not m & 0o004):
            return False
    return True


_CHROME_ARGS = ["--no-sandbox", "--disable-gpu", "--hide-scrollbars", "--disable-dev-shm-usage", "--no-first-run",
                "--disable-extensions", "--disable-background-networking", "--disable-sync", "--no-default-browser-check",
                "--disable-component-update", "--deny-permission-prompts", "--remote-debugging-port=0"]


def _launch(chrome: str, proxy_port: int) -> tuple[subprocess.Popen, str | None]:
    """Start Chromium, all of whose traffic goes through the filtering proxy. Returns (process, profile dir to delete)."""
    _CHROME = [*_CHROME_ARGS, f"--proxy-server=http://127.0.0.1:{proxy_port}", "--proxy-bypass-list=<-loopback>"]
    bwrap, setpriv = shutil.which("bwrap"), shutil.which("setpriv")
    base_env = {"PATH": "/usr/local/bin:/usr/bin:/bin", "LANG": "C.UTF-8"}
    kw = dict(stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True, start_new_session=True)
    if os.geteuid() != 0:
        prof = tempfile.mkdtemp(prefix="ah-chrome-")
        env = dict(base_env, HOME=prof)
        return subprocess.Popen([chrome, *_CHROME, f"--user-data-dir={prof}", "about:blank"], env=env, **kw), prof
    if not setpriv:
        raise Refused("no_browser", "refusing to run Chromium as root (setpriv is missing)", 501)
    drop = [setpriv, f"--reuid={NOBODY}", f"--regid={NOBODY}", "--clear-groups", "--"]
    if bwrap:
        cdir = str(Path(chrome).resolve().parent)
        cmd = [bwrap, "--die-with-parent", "--new-session", "--unshare-pid", "--unshare-ipc", "--unshare-uts",
               "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/root", "--tmpfs", "/home",
               "--perms", "1777", "--tmpfs", "/tmp", "--tmpfs", "/mnt", "--ro-bind", cdir, "/mnt/chrome",
               "--clearenv", "--setenv", "HOME", "/tmp", "--setenv", "PATH", base_env["PATH"], "--setenv", "LANG", "C.UTF-8",
               *drop, "/mnt/chrome/" + Path(chrome).name, *_CHROME, "--user-data-dir=/tmp/profile", "about:blank"]
        return subprocess.Popen(cmd, **kw), None
    if not _nobody_can_run(chrome):
        raise Refused("no_browser", "Chromium is not reachable by an unprivileged user and bwrap is missing", 501)
    prof = tempfile.mkdtemp(prefix="ah-chrome-")
    os.chown(prof, NOBODY, NOBODY)
    os.chmod(prof, 0o700)
    env = dict(base_env, HOME=prof)
    return subprocess.Popen([*drop, chrome, *_CHROME, f"--user-data-dir={prof}", "about:blank"], env=env, **kw), prof


# ---- CDP --------------------------------------------------------------------------------------------------------

class _CDP:
    def __init__(self, ws, deadline: float, origin: str):
        self.ws, self.deadline, self.origin = ws, deadline, origin
        self.seq = 0
        self.events: list[dict] = []
        self.cache: dict = {}
        self.pending: set[int] = set()

    def _send(self, method, params=None, session=None) -> int:
        self.seq += 1
        msg = {"id": self.seq, "method": method, "params": params or {}}
        if session:
            msg["sessionId"] = session
        self.ws.send(json.dumps(msg))
        return self.seq

    def _recv(self) -> dict:
        left = self.deadline - time.monotonic()
        if left <= 0:
            raise Refused("export_timeout", "rendering took longer than 30 seconds", 504)
        try:
            return json.loads(self.ws.recv(timeout=left))
        except TimeoutError:
            raise Refused("export_timeout", "rendering took longer than 30 seconds", 504)

    def _handle(self, d: dict) -> None:
        m = d.get("method")
        sess = d.get("sessionId")
        p = d.get("params") or {}
        if m == "Fetch.requestPaused":
            url = (p.get("request") or {}).get("url", "")
            ok, why = url_allowed(url, self.origin, self.cache)
            if ok:
                self._send("Fetch.continueRequest", {"requestId": p["requestId"]}, sess)
            else:
                BLOCKED_LOG.append((url[:300], why))
                self._send("Fetch.failRequest", {"requestId": p["requestId"], "errorReason": "BlockedByClient"}, sess)
        elif m == "Target.attachedToTarget":
            child = p.get("sessionId")
            if child:
                self._send("Fetch.enable", {"patterns": [{"urlPattern": "*"}]}, child)
                self._send("Network.enable", {}, child)
                self._send("Network.setBlockedURLs", {"urls": BLOCKED_SCHEMES}, child)
                self._send("Target.setAutoAttach", {"autoAttach": True, "waitForDebuggerOnStart": True, "flatten": True}, child)
                self._send("Runtime.runIfWaitingForDebugger", {}, child)
        elif m == "Page.javascriptDialogOpening":
            self._send("Page.handleJavaScriptDialog", {"accept": False}, sess)
        elif m:
            self.events.append(d)

    def call(self, method, params=None, session=None, wait_for: str | None = None):
        rid = self._send(method, params, session)
        result, got = None, wait_for is None
        if wait_for and any(e.get("method") == wait_for for e in self.events):
            got = True
        while result is None or not got:
            d = self._recv()
            if d.get("id") == rid:
                if "error" in d:
                    raise Refused("export_failed", str((d["error"] or {}).get("message", "browser error"))[:200], 502)
                result = d.get("result", {})
            elif "id" in d:
                continue
            else:
                self._handle(d)
                if wait_for and d.get("method") == wait_for:
                    got = True
        return result

    def sleep(self, seconds: float):
        end = min(time.monotonic() + seconds, self.deadline)
        while time.monotonic() < end:
            left = end - time.monotonic()
            try:
                d = json.loads(self.ws.recv(timeout=max(0.01, left)))
            except TimeoutError:
                return
            if "id" not in d:
                self._handle(d)


def _run_chrome(doc: bytes, kind: str, size, idle: float, csp: str, extra: dict | None = None) -> bytes:
    """kind 'png' or 'pdf'. Serves ``doc`` from an ephemeral server and loads it in a locked-down Chromium.
    ``extra`` (screen-feedback pictures): ``dark`` emulates prefers-color-scheme: dark; ``js`` is a constant expression built by this
    module (never page text) that runs through DevTools after load; ``clip`` = (x, y) is the top-left of the screenshot."""
    extra = extra or {}
    chrome = chrome_path()
    if not chrome:
        raise Refused("no_browser", "headless Chromium is not installed on this server", 501)
    try:
        from websockets.sync.client import connect
    except ImportError:
        raise Refused("no_browser", "the websockets package is needed for rendering", 501)
    with _Slot():
        deadline = time.monotonic() + TIMEOUT
        server = _DocServer(doc, csp)
        proxy = _Proxy(server.origin, server.port)
        proc, prof = None, None
        try:
            proc, prof = _launch(chrome, proxy.port)
            ws_url = None
            while time.monotonic() < deadline:
                line = proc.stderr.readline()
                if not line:
                    break
                m = re.search(r"DevTools listening on (ws://\S+)", line)
                if m:
                    ws_url = m.group(1)
                    break
            if not ws_url:
                raise Refused("export_failed", "the browser did not start", 502)
            with connect(ws_url, max_size=64 * 1024 * 1024, open_timeout=10, close_timeout=1) as ws:
                c = _CDP(ws, deadline, server.origin)
                try:
                    c.call("Browser.setDownloadBehavior", {"behavior": "deny"})
                except Refused:
                    pass
                tid = c.call("Target.createTarget", {"url": "about:blank"})["targetId"]
                sess = c.call("Target.attachToTarget", {"targetId": tid, "flatten": True})["sessionId"]
                c.call("Fetch.enable", {"patterns": [{"urlPattern": "*"}]}, sess)
                c.call("Network.enable", session=sess)  # Fetch does not see WebSockets; these schemes are refused outright
                c.call("Network.setBlockedURLs", {"urls": BLOCKED_SCHEMES}, sess)
                c.call("Target.setAutoAttach", {"autoAttach": True, "waitForDebuggerOnStart": True, "flatten": True}, sess)
                c.call("Page.enable", session=sess)
                c.call("Emulation.setDeviceMetricsOverride", {"width": size[0], "height": size[1], "deviceScaleFactor": 1, "mobile": False}, sess)
                if extra.get("dark"):
                    c.call("Emulation.setEmulatedMedia", {"features": [{"name": "prefers-color-scheme", "value": "dark"}]}, sess)
                c.call("Page.navigate", {"url": server.url}, sess, wait_for="Page.loadEventFired")
                c.call("Runtime.evaluate", {"expression": "document.fonts && document.fonts.ready ? document.fonts.ready.then(() => true) : true",
                                            "awaitPromise": True, "timeout": 8000}, sess)
                if extra.get("js"):
                    c.call("Runtime.evaluate", {"expression": extra["js"], "timeout": 4000}, sess)
                c.sleep(idle)
                if kind == "pdf":
                    r = c.call("Page.printToPDF", {"printBackground": True, "displayHeaderFooter": False}, sess)
                else:
                    r = c.call("Page.captureScreenshot", {"format": "png", "clip": {"x": extra.get("clip", (0, 0))[0], "y": extra.get("clip", (0, 0))[1], "width": size[0], "height": size[1], "scale": 1}}, sess)
                out = base64.b64decode(r["data"])
                if not out:
                    raise Refused("export_failed", "the browser produced no output", 502)
                return out
        finally:
            server.close()
            proxy.close()
            if proc is not None:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except OSError:
                    pass
                proc.wait()
                if proc.stderr:
                    proc.stderr.close()
            if prof:
                shutil.rmtree(prof, ignore_errors=True)


def render_snapshot_png(doc: bytes, size, dark: bool, scroll, csp: str) -> bytes:
    """Screen-feedback picture: ``doc`` is a sanitized copy of what a page showed. Drawn with scripts OFF (``csp`` has script-src 'none'
    and no allow-scripts), so nothing in the copy can run. The page scroll and each scrolled inner box (``data-ah-scroll``, an integer
    the copy carries) are applied through DevTools with a fixed expression: page text is never evaluated."""
    sx, sy = int(scroll[0]), int(scroll[1])
    js = ("(()=>{try{document.querySelectorAll('[data-ah-scroll]').forEach(e=>{const n=parseInt(e.getAttribute('data-ah-scroll'),10);"
          "if(n>0)e.scrollTop=n});window.scrollTo(%d,%d)}catch(e){}return 1})()") % (sx, sy)
    return _run_chrome(doc, "png", size, CAPTURE_IDLE, csp, {"dark": dark, "js": js, "clip": (sx, sy)})


def render_file(snapshot: bytes, src_dir: Path | None, kind: str, size=(1280, 800)) -> bytes:
    """kind: 'pdf' or 'png'. Renders the snapshot (theme fallbacks, no bridge, assets inlined) in locked-down Chromium."""
    doc, _ = render.compose(snapshot, "", src_dir, capture=True)
    return _run_chrome(doc, kind, size, 0.3, CAPTURE_CSP)


THUMB_W, THUMB_H = 600, 375  # 16:10, matches the hub card


def to_thumb(png: bytes, width: int = THUMB_W, height: int = THUMB_H) -> bytes:
    """Crop the top of the page to the card's aspect ratio (no letterboxing), then downscale."""
    try:
        from PIL import Image
    except ImportError:
        return png
    im = Image.open(io.BytesIO(png)).convert("RGB")
    want = width / height
    if im.width / im.height > want:  # too wide: trim the sides, keep the top
        w = max(1, round(im.height * want))
        left = (im.width - w) // 2
        im = im.crop((left, 0, left + w, im.height))
    else:  # too tall: keep the top of the page
        im = im.crop((0, 0, im.width, max(1, round(im.width / want))))
    im = im.resize((width, height), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, "PNG", optimize=True)
    return buf.getvalue()


CAPTURE_SIZE = (1200, 750)
CAPTURE_IDLE = 0.5  # seconds of quiet after load + fonts


def capture_png(snapshot: bytes, src_dir: Path | None, size=CAPTURE_SIZE, _csp: str = CAPTURE_CSP) -> bytes:
    """Thumbnail source image: 1200x750, device scale 1, after load + fonts + 500 ms idle. ``_csp=""`` (tests only)
    drops the document's own CSP so the request interception alone is exercised."""
    doc, _ = render.compose(snapshot, "", src_dir, capture=True)
    return _run_chrome(doc, "png", size, CAPTURE_IDLE, _csp)


def capture_thumb(snapshot: bytes, src_dir: Path | None) -> bytes:
    return to_thumb(capture_png(snapshot, src_dir))


MIN_UPLOAD_W, MIN_UPLOAD_H = 64, 40  # a 1x1 pixel stretched by object-fit looks like a flat colour block


def normalise_upload(raw: bytes) -> bytes:
    """Validate an uploaded image and re-encode as PNG (max 600 px wide)."""
    try:
        from PIL import Image
    except ImportError:
        if raw[:8] == b"\x89PNG\r\n\x1a\n":
            return raw
        raise Refused("bad_image", "only PNG uploads are supported on this server")
    try:
        im = Image.open(io.BytesIO(raw))
        im.load()
    except Exception:  # noqa: BLE001
        raise Refused("bad_image", "that is not a valid image")
    if im.width * im.height > 40_000_000:
        raise Refused("bad_image", "image dimensions are too large")
    if im.width < MIN_UPLOAD_W or im.height < MIN_UPLOAD_H:
        raise Refused("bad_image", f"that image is too small to use as a thumbnail (at least {MIN_UPLOAD_W}x{MIN_UPLOAD_H})")
    im = im.convert("RGB")
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return to_thumb(buf.getvalue())  # 600x375, top-cropped to 16:10 like captures, so every card looks the same


def square_icon(png: bytes | None, size: int, label: str) -> bytes:
    try:
        from PIL import Image, ImageDraw
    except ImportError:
        raise Refused("no_pillow", "icons need Pillow", 501)
    if png:
        im = Image.open(io.BytesIO(png)).convert("RGB")
        s = min(im.size)
        im = im.crop(((im.width - s) // 2, 0, (im.width - s) // 2 + s, s)).resize((size, size), Image.Resampling.LANCZOS)
    else:
        im = Image.new("RGB", (size, size), (59, 108, 246))
        d = ImageDraw.Draw(im)
        initials = "".join(w[0] for w in label.split()[:2]).upper() or "A"
        d.text((size // 2, size // 2), initials, fill=(255, 255, 255), anchor="mm")
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


# ---- debounced background capture -----------------------------------------------------------------------

_timers: dict[str, threading.Timer] = {}
_tlock = threading.Lock()


def schedule_thumb(store, item_id: str, delay: float = 2.0) -> None:
    if not AUTO_THUMBS or os.environ.get("ARTIFACT_HUB_NO_THUMBS"):
        return

    def run():
        try:
            meta = store.meta(item_id)
            if (meta.get("thumb") or {}).get("custom"):
                return
            data = store.read_snapshot(item_id, meta["current_version"])
            try:
                src_dir = store.verified_source(meta).parent
            except Refused:  # the source moved or was swapped for a symlink: capture the saved copy without its assets
                src_dir = None
            png = capture_thumb(data, src_dir)
            store.set_thumb(item_id, png, custom=False)
        except Exception:  # noqa: BLE001 - best effort
            pass
        finally:
            with _tlock:
                _timers.pop(item_id, None)

    with _tlock:
        old = _timers.pop(item_id, None)
        if old:
            old.cancel()
        t = threading.Timer(delay, run)
        t.daemon = True
        _timers[item_id] = t
        t.start()
