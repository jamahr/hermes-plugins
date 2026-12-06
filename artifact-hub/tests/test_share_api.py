from test_artifact_hub import Base, API, _app, plug, PLUGIN
import json
import subprocess
import sys
from starlette.testclient import TestClient
from artifact_hub_core import paths


class ShareApiTest(Base):
    def test_agent_tools_and_cli_cannot_create_shares(self):
        paths.SETTINGS_OVERRIDE = {'share_root': str(self.tmp / 'shares')}
        p = self.write('agent.html')
        result = json.loads(plug._tool_publish({'path': str(p)}))
        self.assertNotIn('share.example.com', result['url'])
        self.assertIsNone(self.s.meta(result['id']).get('share'))
        commands = []
        class Context:
            def register_tool(self, **kw): commands.append(kw['name'])
            def register_hook(self, *a, **kw): pass
            def register_skill(self, *a, **kw): pass
        plug.register(Context())
        self.assertEqual(commands, ['artifact_publish', 'artifact_comments', 'artifact_reply'])
        proc = subprocess.run([sys.executable, str(PLUGIN / 'bin' / 'artifact-hub'), 'share', result['id']], capture_output=True, text=True)
        self.assertNotEqual(proc.returncode, 0)
        self.assertFalse((self.tmp / 'shares').exists())

    def test_share_lifecycle_and_json_gate(self):
        paths.SETTINGS_OVERRIDE = {'share_root': str(self.tmp / 'shares')}
        _, meta, _ = self.publish()
        url = API + '/items/' + meta['id'] + '/share'
        self.assertIsNone(self.client.get(url).json()['share'])
        raw = TestClient(_app)
        self.assertEqual(raw.post(url, content='{}', headers={'content-type': 'text/plain'}).status_code, 415)
        response = self.client.post(url, json={'expires_in_days': None})
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()['share']['url'].startswith('https://share.example.com/s/'))
        expiry = self.client.post(url, json={'change_expiry': True, 'expires_in_days': 1})
        self.assertEqual(expiry.status_code, 200)
        self.assertIsNotNone(expiry.json()['share']['expires_at'])
        self.assertEqual(self.client.post(url + '/update', json={}).status_code, 200)
        self.assertEqual(self.client.delete(url).status_code, 200)
        self.assertIsNone(self.client.get(url).json()['share'])
