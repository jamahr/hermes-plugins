import json
from test_artifact_hub import Base, API


class TestDesktopBridge(Base):
    def test_artifacts_and_spaces(self):
        _, meta, _ = self.publish()
        iid = meta['id']
        self.assertEqual(self.client.get(f'{API}/desktop/items').json()['items'][0]['id'], iid)
        self.assertEqual(self.client.get(f'{API}/desktop/items/{iid}').json()['id'], iid)
        doc = self.client.get(f'{API}/desktop/items/{iid}/document').json()
        self.assertIn('Hello', doc['html'])
        self.assertNotIn('data-artifact-hub="bridge"', doc['html'])
        self.assertIn('sandbox', doc['csp'])
        self.assertEqual(doc['version'], 1)
        self.assertEqual(self.client.get(f'{API}/desktop/items/{iid}/thumb').status_code, 404)
        self.s.thumb_path(iid).write_bytes(b'png')
        self.assertTrue(self.client.get(f'{API}/desktop/items/{iid}/thumb').json()['data_url'].startswith('data:image/png;base64,'))
        space = self.home / 'spaces' / 'demo'
        space.mkdir(parents=True)
        (space / 'space.json').write_text(json.dumps({'title': 'Demo', 'icon': 'layout', 'secret': 'private'}))
        (space / 'brief.json').write_text(json.dumps({'status': 'ok', 'status_call': 'Fine'}))
        (space / 'artifact.html').write_text('<html><head></head><body>Space fixture</body></html>')
        rows = self.client.get(f'{API}/desktop/spaces').json()['spaces']
        self.assertEqual(rows[0]['title'], 'Demo')
        self.assertNotIn('secret', rows[0])
        self.assertIn('Space fixture', self.client.get(f'{API}/desktop/spaces/demo/document').json()['html'])
        (self.home / 'spaces' / 'escape').symlink_to(self.src, target_is_directory=True)
        self.assertEqual(self.client.get(f'{API}/desktop/spaces/escape/document').status_code, 404)
        self.assertFalse(any(row['id'] == 'escape' for row in self.client.get(f'{API}/desktop/spaces').json()['spaces']))
        self.assertNotEqual(self.client.get(f'{API}/desktop/spaces/%2e%2e/document').status_code, 200)
        self.assertNotEqual(self.client.get(f'{API}/desktop/spaces/invalid%2Fname/document').status_code, 200)
