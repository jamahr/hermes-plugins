// Mounts a real space folder (copy it first; this only reads) through the whole Spaces desktop
// module and the SDK's SandboxedFrame, and fails if the view is blank or throws.
// Prints sizes and booleans only, never the space's values.
// Usage: node tests/render-real-space.cjs <space-dir> [min-text-chars]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('./lib/spaces-harness.cjs');

const dir = process.argv[2];
const minText = Number(process.argv[3] || 200);
if (!dir) { console.error('usage: node tests/render-real-space.cjs <space-dir> [min-text-chars]'); process.exit(2); }
const read = f => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return null; } };
const json = f => { const t = read(f); return t ? JSON.parse(t) : null; };

(async () => {
  const history = (read('data/history.jsonl') || '').split('\n').filter(Boolean).slice(-540).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const fixture = {
    space: { ...json('space.json'), id: 'fixture' },
    artifact: read('artifact.html'),
    data: { latest: json('data/latest.json'), history, brief: json('brief.json') },
  };
  const sizes = { artifact: fixture.artifact.length, latest: (read('data/latest.json') || '').length, history_rows: history.length };
  console.log('space sizes', JSON.stringify(sizes), '| SandboxedFrame:', H.REAL_FRAME ? 'real' : 'native-branch copy');
  const js = await H.bundle(fs.readFileSync(H.PLUGIN, 'utf8'));
  // Non-blank = visible text and height in the frame that holds the artifact.
  const ready = min => {
    const t = document.body && document.body.innerText ? document.body.innerText.trim().length : 0;
    return t >= min && document.body.scrollHeight > 300 ? { text: t, height: document.body.scrollHeight, bridge: typeof window.space?.ask === 'function', hasSpace: !!window.SPACE && !!window.SPACE.latest } : null;
  };
  const r = await H.openSpace({ js, fixture, ready, readyArg: minText, settleMs: 20000 });
  console.log('frame src chars', r.frameInfo && r.frameInfo.srcLength, '| rendered', r.rendered, '| state', JSON.stringify(r.state), '| page errors', r.errors.length, '| console errors', r.consoleErrors.length, '| banners', r.banner.length);
  assert.ok(r.rendered, 'the space view is blank');
  assert.equal(r.state.hasSpace, true, 'window.SPACE.latest reached the artifact');
  assert.deepEqual(r.errors, [], 'JS errors in the page or frame');
  assert.deepEqual(r.consoleErrors, [], 'console errors');
  console.log('PASS: real space renders non-blank with no JS errors');
})().catch(err => { console.error(String(err.message || err).split('\n')[0]); process.exitCode = 1; });
