import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

MODULE = Path(__file__).resolve().parents[2] / 'dashboard' / 'spaces_render.py'
spec = importlib.util.spec_from_file_location('spaces_render_test', MODULE)
render = importlib.util.module_from_spec(spec)
spec.loader.exec_module(render)

class RenderTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.env = patch.dict(os.environ, {'HERMES_SPACES_ROOT': self.tmp.name})
        self.env.start()
        self.addCleanup(self.env.stop)
        self.space = Path(self.tmp.name) / 'test'
        self.space.mkdir()
        (self.space / 'space.json').write_text('{"title":"Test"}')
        (self.space / 'artifact.html').write_text('<html><head></head><body>Hi</body></html>')

    def test_bad_ids_and_symlink(self):
        (Path(self.tmp.name) / 'linked').symlink_to(self.space, target_is_directory=True)
        for value in ('../test', 'bad/id', 'TEST', '', 'missing', 'linked'):
            with self.subTest(value=value), self.assertRaises(KeyError):
                render.render_space_document(value, theme='light', seen=None)

    def test_escape_and_missing_optional_files(self):
        (self.space / 'brief.json').write_text(json.dumps({'headline':'</script><img src=x>&\u2028\u2029'}))
        html = render.render_space_document('test', theme='dark', seen=None)
        self.assertIn('window.SPACE=', html)
        self.assertNotIn('</script><img', html)
        for value in ('\\u003c', '\\u003e', '\\u0026', '\\u2028', '\\u2029'):
            self.assertIn(value, html)
        self.assertIn('"latest": null', html)

    def test_seen_selects_snapshot_at_visit(self):
        data = self.space / 'data'
        data.mkdir()
        (data / 'history.jsonl').write_text('\n'.join(json.dumps(x) for x in [
            {'t':'2026-01-01T00:00:00Z','count':1},
            {'t':'2026-01-03T00:00:00Z','count':3}]))
        html = render.render_space_document('test', theme='light', seen='2026-01-02T00:00:00Z')
        self.assertIn('"last_seen_at": "2026-01-02T00:00:00Z", "last": {"t": "2026-01-01T00:00:00Z", "count": 1}', html)

    def test_bad_params_and_missing_artifact(self):
        for theme, seen in [('blue', None), ('light','bad')]:
            with self.assertRaises(ValueError):
                render.render_space_document('test', theme=theme, seen=seen)
        (self.space / 'artifact.html').unlink()
        with self.assertRaises(KeyError):
            render.render_space_document('test', theme='light', seen=None)

if __name__ == '__main__': unittest.main()
