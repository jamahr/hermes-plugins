import os
import re
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from artifact_hub_core import paths, store, shares


class SharesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(dir=os.environ.get('TMPDIR'))
        root = Path(self.tmp.name)
        self.source = root / 'page.html'
        self.source.write_text('<html><head></head><body><h1>one</h1></body></html>')
        self.old = paths.SETTINGS_OVERRIDE
        paths.SETTINGS_OVERRIDE = {'allowed_roots': [str(root)], 'share_root': str(root / 'shares')}
        self.store = store.Store(root / 'store')
        self.item, _ = self.store.publish(str(self.source))
        self.id = self.item['id']

    def tearDown(self):
        paths.SETTINGS_OVERRIDE = self.old
        self.tmp.cleanup()

    def test_create_update_revoke(self):
        first = shares.create(self.store, self.id, 7)
        self.assertRegex(first['token'], r'^[A-Za-z0-9_-]{32}$')
        self.assertIsNotNone(first['expires_at'])
        self.assertEqual(shares.create(self.store, self.id, 7)['token'], first['token'])
        directory = Path(paths.settings()['share_root']) / first['token']
        self.assertEqual((directory / 'index.html').stat().st_mode & 0o777, 0o644)
        self.assertEqual((directory / 'meta.json').stat().st_mode & 0o777, 0o644)
        self.assertEqual(directory.stat().st_mode & 0o777, 0o755)
        doc = (directory / 'index.html').read_text()
        self.assertIn('data-artifact-hub="theme"', doc)
        self.assertNotIn('data-artifact-hub="bridge"', doc)
        self.source.write_text('<html><body>version two</body></html>')
        updated = shares.update(self.store, self.id)
        self.assertEqual(updated['token'], first['token'])
        self.assertEqual(updated['version'], 2)
        self.assertIn('version two', (directory / 'index.html').read_text())
        shares.revoke(self.store, self.id)
        self.assertIsNone(shares.current(self.store, self.id))
        self.assertFalse((directory / 'index.html').exists())
        self.assertIn('"revoked": true', (directory / 'meta.json').read_text())
        self.assertEqual([x['type'] for x in self.store.activity(self.id) if x['type'] in ('unshared', 'share_updated', 'shared')], ['unshared', 'share_updated', 'shared'])

    def test_dashboard_origin_rejected(self):
        paths.SETTINGS_OVERRIDE['share_base'] = paths.public_base()
        with self.assertRaises(paths.Refused):
            shares.create(self.store, self.id, None)
        self.assertIsNone(self.store.meta(self.id).get('share'))

    def test_change_expiry_keeps_token(self):
        first = shares.create(self.store, self.id, None)
        changed = shares.set_expiry(self.store, self.id, 1)
        self.assertEqual(changed['token'], first['token'])
        self.assertIsNotNone(changed['expires_at'])
        self.assertIsNone(shares.set_expiry(self.store, self.id, None)['expires_at'])

    def test_reject_invalid_expiry(self):
        for value in (0, 3, -1, True, '7'):
            with self.assertRaises(paths.Refused):
                shares.create(self.store, self.id, value)


if __name__ == '__main__':
    unittest.main()
