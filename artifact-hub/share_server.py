"""Standalone loopback-only server for frozen public snapshots.

The argument is the shares directory, not the artifact store. No dashboard code is imported.
"""
from __future__ import annotations

import argparse
import hmac
import json
import os
import re
import stat
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TOKEN = re.compile(r"[A-Za-z0-9_-]{32}\Z")
MAX_PAGE = 24 * 1024 * 1024
CSP = ("sandbox allow-scripts allow-popups allow-modals allow-downloads; "
       "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob: https://cdn.jsdelivr.net https://cdnjs.cloudflare.com "
       "https://unpkg.com https://cdn.tailwindcss.com https://esm.sh; "
       "style-src 'unsafe-inline' data: https://fonts.googleapis.com https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com; "
       "font-src data: https://fonts.gstatic.com https://cdn.jsdelivr.net https://cdnjs.cloudflare.com; "
       "img-src data: blob: https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com; "
       "media-src data: blob: https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com; "
       "connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'")
NOT_FOUND = b'Not found\n'


def _read(dfd, name, maximum):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=dfd)
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_size > maximum:
            raise ValueError('not a permitted regular file')
        data = bytearray()
        while len(data) <= maximum:
            chunk = os.read(fd, min(65536, maximum + 1 - len(data)))
            if not chunk:
                break
            data.extend(chunk)
        if len(data) > maximum:
            raise ValueError('too large')
        return bytes(data)
    finally:
        os.close(fd)


def _snapshot(root_fd, token):
    # Always do a fixed-length constant-time comparison even for malformed tokens.
    raw = token if TOKEN.fullmatch(token) else '!' * 32
    hmac.compare_digest(raw.encode('ascii'), b'!' * 32)
    if raw != token:
        return None
    try:
        dfd = os.open(token, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=root_fd)
        try:
            return _snapshot_read(dfd, token)
        finally:
            os.close(dfd)
    except (OSError, ValueError, TypeError, AttributeError, json.JSONDecodeError):
        return None


def _snapshot_read(dfd, token):
    meta = json.loads(_read(dfd, 'meta.json', 16384))
    stored = meta.get('token')
    if not isinstance(stored, str) or not TOKEN.fullmatch(stored) or not hmac.compare_digest(stored, token):
        return None
    if meta.get('revoked') is not False:
        return None
    expiry = meta.get('expires_at')
    if expiry is not None:
        dt = datetime.fromisoformat(expiry.replace('Z', '+00:00'))
        if dt.tzinfo is None or dt <= datetime.now(timezone.utc):
            return None
    return _read(dfd, 'index.html', MAX_PAGE)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass  # URLs contain bearer tokens; never log them.

    def _reply(self, status, body, content_type):
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Content-Security-Policy', CSP)
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('X-Robots-Tag', 'noindex, nofollow')
        self.send_header('Cache-Control', 'private, max-age=60' if status == 200 and content_type.startswith('text/html') else 'no-store')
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.end_headers()
        self.wfile.write(body)

    def _not_found(self):
        self._reply(404, NOT_FOUND, 'text/plain; charset=utf-8')

    do_POST = do_PUT = do_PATCH = do_DELETE = do_OPTIONS = _not_found

    def do_GET(self):
        if self.path == '/robots.txt':
            self._reply(200, b'User-agent: *\nDisallow: /\n', 'text/plain; charset=utf-8')
            return
        token = self.path[3:] if self.path.startswith('/s/') else ''
        page = _snapshot(self.server.root_fd, token)
        if page is None:
            self._reply(404, NOT_FOUND, 'text/plain; charset=utf-8')
        else:
            self._reply(200, page, 'text/html; charset=utf-8')


def make_server(shares, port=9131):
    fd = os.open(shares, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        httpd = ThreadingHTTPServer(('127.0.0.1', port), Handler)
        httpd.root_fd = fd
        original_close = httpd.server_close
        def close():
            original_close()
            os.close(fd)
        httpd.server_close = close
        return httpd
    except BaseException:
        os.close(fd)
        raise


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--shares', required=True, help='path to shares directory only')
    ap.add_argument('--port', type=int, default=9131)
    args = ap.parse_args()
    with make_server(args.shares, args.port) as httpd:
        httpd.serve_forever()


if __name__ == '__main__':
    main()
