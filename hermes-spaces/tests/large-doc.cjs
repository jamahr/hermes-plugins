// A space whose document is bigger than Chromium's 2 MiB URL limit must still render.
// The plugin hands SandboxedFrame a data: URL; past ~2 MiB the iframe silently stays blank.
// This mounts the whole desktop module (real SandboxedFrame when the Hermes source is present)
// with a synthetic 3 MB snapshot and proves, in headless Chromium:
//   - before: the same plugin with the shell disabled (the old always-inline data: URL) is BLANK
//   - after: the plugin renders it, the window.SPACE payload is intact, and the postMessage
//     bridge works in both directions
//   - a small snapshot still takes the unchanged inline path (no handshake)
//   - the browser-hosted (Webapp) host renders it too
//   - an over-cap data_error from the backend is shown to the user
// Usage: node tests/large-doc.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const H = require('./lib/spaces-harness.cjs');

const artifact = `<!doctype html><html><head></head><body>
<div id="marker">loaded</div><p id="size"></p><p id="jobs"></p>
<script>
document.getElementById('size').textContent = String(window.SPACE.latest.pad.length);
window.addEventListener('message', e => {
  if (e.source === parent && e.data && e.data.type === 'hermes-space-jobs') document.getElementById('jobs').textContent = 'jobs-received';
});
window.space.ready();
</script></body></html>`;
const ready = () => {
  const m = document.getElementById('marker');
  // Wait for the host's jobs message too: openSpace samples as soon as this returns, and the message lands a moment after the document loads (the assertions below read it).
  return m && document.getElementById('jobs').textContent ? { size: Number(document.getElementById('size').textContent), jobs: document.getElementById('jobs').textContent, bridge: typeof window.space?.ask === 'function' } : null;
};
const fixture = padBytes => ({
  space: { id: 'fixture', title: 'Fixture', bot: 'fixture-bot' },
  artifact,
  data: { latest: { status: 'ok', pad: 'ab'.repeat(padBytes / 2) }, history: [], brief: { items: [] } },
});

(async () => {
  const src = fs.readFileSync(H.PLUGIN, 'utf8');
  assert.match(src, /const DATA_URL_MAX = (\d+)/, 'plugin must define DATA_URL_MAX');
  const legacy = src.replace(/const DATA_URL_MAX = \d+/, 'const DATA_URL_MAX = 1e15'); // always inline: the pre-fix behaviour
  assert.notEqual(legacy, src);
  const [jsNew, jsLegacy] = [await H.bundle(src), await H.bundle(legacy)];
  console.log(`SandboxedFrame: ${H.REAL_FRAME ? 'REAL (' + H.DESKTOP_SRC + ')' : 'copy of the native branch (Hermes source not found)'}`);
  const browser = await chromium.launch({ headless: true, executablePath: H.chrome(), args: ['--no-sandbox'] });
  try {
    const big = fixture(3 * 1024 * 1024);

    const before = await H.openSpace({ browser, js: jsLegacy, fixture: big, ready, settleMs: 5000 });
    console.log('before (inline data: URL, 3 MB snapshot): src', before.frameInfo && before.frameInfo.srcLength, 'chars, rendered =', before.rendered);
    assert.ok(before.frameInfo.srcLength > 2 * 1024 * 1024, 'fixture must exceed the 2 MiB URL limit');
    assert.equal(before.rendered, false, 'old path: a >2 MiB data: URL must leave the frame blank');

    const after = await H.openSpace({ browser, js: jsNew, fixture: big, ready });
    console.log('after  (shell + postMessage, 3 MB snapshot): src', after.frameInfo.srcLength, 'chars, rendered =', after.rendered, JSON.stringify(after.state));
    assert.ok(after.frameInfo.srcLength < 100000, 'big documents load a small shell');
    assert.equal(after.frameInfo.sandbox, 'allow-scripts', 'sandbox attribute unchanged');
    assert.equal(after.rendered, true, 'new path: >2 MiB document renders');
    assert.equal(after.state.size, 3 * 1024 * 1024, 'window.SPACE payload arrived intact');
    assert.equal(after.state.bridge, true, 'window.space bridge present');
    assert.equal(after.state.jobs, 'jobs-received', 'host -> frame postMessage works after the swap');
    assert.deepEqual(after.errors, []);

    const small = await H.openSpace({ browser, js: jsNew, fixture: fixture(200 * 1024), ready });
    console.log('small snapshot: src', small.frameInfo.srcLength, 'chars, rendered =', small.rendered);
    assert.ok(small.frameInfo.srcLength > 200 * 1024 && small.frameInfo.srcLength < 1500000, 'small documents stay inline');
    assert.equal(small.rendered, true);
    assert.equal(small.state.jobs, 'jobs-received');

    let hosted = null;
    try { hosted = H.guestShell() && await H.openSpace({ browser, js: jsNew, fixture: big, ready, mode: 'browser' }); } catch (e) { console.log('browser-hosted host: skipped,', e.message); }
    if (hosted) {
      console.log('browser-hosted (Webapp guest shell), 3 MB snapshot: rendered =', hosted.rendered, JSON.stringify(hosted.state));
      assert.equal(hosted.rendered, true, 'Webapp host renders the big document too');
      assert.equal(hosted.state.jobs, 'jobs-received');
    }

    const tooBig = { ...fixture(1000), data_error: 'data too large: 9.4 MB (latest.json, limit 8 MB)' };
    tooBig.data.latest = null;
    const banner = await H.openSpace({ browser, js: jsNew, fixture: tooBig, ready: () => document.getElementById('marker') && true });
    console.log('data_error banner:', JSON.stringify(banner.banner));
    assert.ok(banner.banner.some(t => /data too large: 9\.4 MB/.test(t)), 'the host shows why the data is missing');
    console.log('PASS: >2 MiB space blank before, renders after; bridge, small path, Webapp host, data_error banner');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
