import importlib.util
import json
import os
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path


HERE = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('share_server', HERE / 'share_server.py')
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)


class PublicServerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(dir=os.environ.get('TMPDIR'))
        self.root = Path(self.tmp.name)
        self.token = 'A' * 32
        d = self.root / self.token
        d.mkdir()
        (d / 'meta.json').write_text(json.dumps({'token': self.token, 'revoked': False, 'expires_at': None, 'views': 0}))
        (d / 'index.html').write_text('<h1>public</h1>')
        self.httpd = server.make_server(self.root, 0)
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        self.base = 'http://127.0.0.1:%s' % self.httpd.server_port

    def tearDown(self):
        self.httpd.shutdown()
        self.thread.join()
        self.httpd.server_close()
        self.tmp.cleanup()

    def get(self, path):
        try:
            return urllib.request.urlopen(self.base + path)
        except urllib.error.HTTPError as e:
            return e

    def test_public_page_is_sandboxed_and_read_only(self):
        before = {p.name: p.read_bytes() for p in (self.root / self.token).iterdir()}
        with self.get('/s/' + self.token) as r:
            self.assertEqual(r.status, 200)
            self.assertEqual(r.read(), b'<h1>public</h1>')
            csp = r.headers['Content-Security-Policy']
            self.assertIn('sandbox allow-scripts', csp)
            self.assertNotIn('allow-same-origin', csp)
            self.assertIn("connect-src 'none'", csp)
            self.assertIsNone(r.headers.get('Set-Cookie'))
            self.assertEqual(r.headers['X-Robots-Tag'], 'noindex, nofollow')
        self.assertEqual({p.name: p.read_bytes() for p in (self.root / self.token).iterdir()}, before)

    def test_unknown_revoked_expired_and_symlink_are_identical(self):
        with self.get('/s/' + 'B' * 32) as r:
            self.assertEqual(r.status, 404)
            missing = r.read()
        meta = self.root / self.token / 'meta.json'
        for fields in ({'revoked': True, 'expires_at': None}, {'revoked': False, 'expires_at': '2000-01-01T00:00:00+00:00'}):
            meta.write_text(json.dumps({'token': self.token, 'views': 0, **fields}))
            with self.get('/s/' + self.token) as r:
                self.assertEqual((r.status, r.read()), (404, missing))
        (self.root / ('C' * 32)).symlink_to(self.root / self.token, target_is_directory=True)
        with self.get('/s/' + 'C' * 32) as r:
            self.assertEqual((r.status, r.read()), (404, missing))
        with self.get('/s/%2e%2e/meta.json') as r:
            self.assertEqual((r.status, r.read()), (404, missing))

    def test_file_symlinks_do_not_escape_share_root(self):
        page = self.root / self.token / 'index.html'
        page.unlink()
        outside = self.root.parent / (self.root.name + '-outside')
        outside.write_text('secret')
        try:
            page.symlink_to(outside)
            with self.get('/s/' + self.token) as r:
                self.assertEqual((r.status, r.read()), (404, b'Not found\n'))
        finally:
            outside.unlink()

    def test_server_has_no_dashboard_import(self):
        import ast
        tree = ast.parse((HERE / 'share_server.py').read_text())
        names = [n.module or '' for n in ast.walk(tree) if isinstance(n, ast.ImportFrom)]
        names += [a.name for n in ast.walk(tree) if isinstance(n, ast.Import) for a in n.names]
        self.assertFalse(any('dashboard' in n or 'plugin_api' in n for n in names))

    def test_non_get_requests_are_generic_404(self):
        req = urllib.request.Request(self.base + '/s/' + self.token, method='POST', data=b'')
        try:
            urllib.request.urlopen(req)
        except urllib.error.HTTPError as r:
            with r:
                self.assertEqual((r.status, r.read()), (404, b'Not found\n'))
        else:
            self.fail('POST unexpectedly accepted')

    def test_no_other_routes(self):
        with self.get('/') as r:
            self.assertEqual(r.status, 404)
        with self.get('/robots.txt') as r:
            self.assertEqual((r.status, r.read()), (200, b'User-agent: *\nDisallow: /\n'))


if __name__ == '__main__':
    unittest.main()
