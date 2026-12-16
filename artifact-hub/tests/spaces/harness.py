"""Disposable localhost harness: real Spaces API, fake runners, no model calls.

Needs ARTIFACT_HUB_TEST_SPACES_API (path of a hermes-spaces dashboard/plugin_api.py); the Space it serves is the
synthetic tests/fixtures/sample-space (override the source folder with ARTIFACT_HUB_TEST_SPACE_SOURCE).
"""
import importlib.util
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import time

from fastapi import FastAPI, HTTPException
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles
import uvicorn

HERE = Path(__file__).resolve().parent
PLUGIN = HERE.parents[1]
tmp = tempfile.TemporaryDirectory(prefix='spaces-harness-')
os.environ['HERMES_SPACES_ROOT'] = tmp.name
SPACE_ID = 'sample-space'
source = Path(os.environ.get('ARTIFACT_HUB_TEST_SPACE_SOURCE') or PLUGIN / 'tests' / 'fixtures' / SPACE_ID)
SPACES_API = os.environ.get('ARTIFACT_HUB_TEST_SPACES_API')
if not SPACES_API or not Path(SPACES_API).is_file():
    sys.exit('set ARTIFACT_HUB_TEST_SPACES_API to a hermes-spaces dashboard/plugin_api.py')
target = Path(tmp.name) / SPACE_ID
target.mkdir()
for name in ('space.json', 'brief.json', 'artifact.html'):
    if (source / name).is_file(): shutil.copy2(source / name, target / name)
for name in ('data', 'versions'):
    if (source / name).is_dir(): shutil.copytree(source / name, target / name, symlinks=True)
# Only the disposable copy gets a synthetic approval, never the source space.
brief = json.loads((target / 'brief.json').read_text())
brief['items'] = [{'title': 'Synthetic harness fix', 'status':'warn', 'detail':'Safe test fixture.', 'fix_summary':'Fake repair', 'effort':'one minute', 'approve':'I approve a fake local job. Change nothing.'}]
brief['decision'] = {'call':'act','headline':'Test approval','effort':'one minute','cost_of_waiting':'None in this test'}
(target / 'brief.json').write_text(json.dumps(brief))

def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod

api = load('_spaces_test_api', SPACES_API)
renderer = load('_spaces_test_render', PLUGIN / 'dashboard' / 'spaces_render.py')
def fake_ask(base, meta, path, record, prompt):
    try:
        record['state'] = 'answering'
        for chunk in ('**Fake**', ' ans', 'wer'):
            record['answer'] += chunk
            api._write_json(path, record)
            time.sleep(.8)
        record['state'] = 'done'; record['finished_at'] = time.time()
        api._write_json(path, record)
    finally: api._running.pop(base.name, None)
def fake_job(base, meta, path, record, prompt, lease):
    try:
        record['state'] = 'running'; api._write_json(path, record)
        time.sleep(.4)
        record.update(state='done', result='DONE: Fake job', finished_at=time.time())
        api._write_json(path, record)
    finally: os.close(lease)
api._run_ask = fake_ask
api._run_job = fake_job
app = FastAPI()
app.include_router(api.router, prefix='/api/plugins/hermes-spaces')
@app.get('/api/plugins/artifact-hub/spaces/{space_id}/render')
def render(space_id: str, theme: str = 'light', seen: str = ''):
    try: html = renderer.render_space_document(space_id, theme=theme, seen=seen or None)
    except KeyError: raise HTTPException(404, 'not found')
    except ValueError as exc: raise HTTPException(400, str(exc))
    return HTMLResponse(html, headers={'Content-Security-Policy':'sandbox allow-scripts allow-popups allow-modals allow-forms allow-downloads', 'X-Content-Type-Options':'nosniff', 'Cache-Control':'no-store'})
@app.get('/api/plugins/artifact-hub/health')
def hub_health():
    return {'ok': True}   # an older hub: no `features`, so the "This screen isn't working" menu item stays hidden
app.mount('/plugin', StaticFiles(directory=str(PLUGIN)), name='plugin')
if __name__ == '__main__':
    uvicorn.run(app, host='127.0.0.1', port=int(sys.argv[1]), log_level='warning')
