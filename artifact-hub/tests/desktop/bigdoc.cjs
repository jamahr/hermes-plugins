// An artifact bigger than Chromium's 2 MiB URL limit must still render in the desktop Artifacts page.
// Mounts the real desktop module with the SDK's real SandboxedFrame (when the Hermes source is on
// this machine) in headless Chromium and proves: the pre-fix always-inline data: URL is blank for a
// 3 MB page, the shipped plugin renders it, the page's meta CSP still applies, a small page stays
// on the unchanged inline path. Usage: node tests/desktop/bigdoc.cjs
// Env: CHROME_BIN, PLAYWRIGHT_MODULE, HERMES_UI_DEPS (esbuild/react/@tanstack), HERMES_DESKTOP_SRC.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const skip = why => { console.log('SKIP: ' + why); process.exit(0); };
let chromium, build;
const DEPS = process.env.HERMES_UI_DEPS || path.join(os.homedir(), '.hermes/hermes-agent/.build/webapp-workspace/apps/desktop/node_modules');
const DESKTOP_SRC = process.env.HERMES_DESKTOP_SRC || path.join(os.homedir(), '.hermes/hermes-agent/apps/desktop/src');
try { ({ chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')); } catch { skip('playwright is not installed (set NODE_PATH or PLAYWRIGHT_MODULE)'); }
try { ({ build } = require(path.join(DEPS, 'esbuild'))); } catch { skip('esbuild/react not found (set HERMES_UI_DEPS to the desktop node_modules)'); }
const REAL_FRAME = fs.existsSync(path.join(DESKTOP_SRC, 'components/ui/sandboxed-frame.tsx'));
const PLUGIN = path.join(__dirname, '../../desktop/plugin.js');

const FRAME = REAL_FRAME
  ? `export {SandboxedFrame} from '@/components/ui/sandboxed-frame';`
  : `import {createElement as hf} from 'react';
export const SandboxedFrame = ({className, ref, src, title}) => /^(data:|https?:)/.test(src) ? hf('iframe', {className, ref, src, title, sandbox: 'allow-scripts', referrerPolicy: 'no-referrer'}) : null;`;
const SDK = `
import {createElement as h} from 'react';
${FRAME}
export {useQuery, useQueryClient} from '@tanstack/react-query';
export const host = {state: {profile: 'default'}, navigate: p => { location.hash = '#' + p }, pluginDecisions: {get: () => ({})}};
export const ROUTES_AREA = 'routes', SIDEBAR_NAV_AREA = 'sidebar.nav', PALETTE_AREA = 'palette';
export const useValue = x => x, useGatewayActivationEpoch = () => 0;
export const Button = ({children, ...p}) => h('button', p, children), EmptyState = ({title, description}) => h('p', {}, title, description);
const Box = ({children}) => h('span', {}, children);
export const Badge = Box, Codicon = () => null, ConfirmDialog = () => null, Dialog = () => null, DialogContent = Box, DialogDescription = Box, DialogFooter = Box, DialogHeader = Box, DialogTitle = Box,
  DropdownMenu = Box, DropdownMenuContent = Box, DropdownMenuItem = Box, DropdownMenuSeparator = () => null, DropdownMenuTrigger = Box, Tabs = Box, TabsList = Box, TabsTrigger = Box,
  Input = p => h('input', p), SearchField = ({value, placeholder}) => h('input', {value, placeholder, readOnly: true}), SegmentedControl = ({options}) => h('div', {}, options.map(o => h('button', {key: o.id}, o.label)));`;

async function bundle(source) {
  const out = await build({
    stdin: { contents: `import {createElement as h} from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import plugin from 'hub-plugin';
let render;
plugin.register({register(x) { if (x.area === 'routes') render = x.render; return () => {} },
  rest: async p => { const r = await fetch('/api' + p); const d = await r.json(); if (!r.ok) throw new Error(d.detail); return d },
  storage: {get: () => null, set: () => {}}, os: {openExternal: () => {}}});
createRoot(document.getElementById('root')).render(h(QueryClientProvider, {client: new QueryClient({defaultOptions: {queries: {retry: false}}})}, h(render)));`, resolveDir: __dirname },
    nodePaths: [DEPS], bundle: true, write: false, platform: 'browser', jsx: 'automatic', alias: { '@': DESKTOP_SRC }, loader: { '.tsx': 'tsx', '.ts': 'ts', '.css': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error',
    plugins: [{ name: 'sdk', setup(b) {
      b.onResolve({ filter: /^(hub-plugin|@hermes\/plugin-sdk)$/ }, a => ({ path: a.path, namespace: 'fx' }));
      b.onLoad({ filter: /.*/, namespace: 'fx' }, a => ({ contents: a.path === 'hub-plugin' ? source : SDK, resolveDir: a.path === 'hub-plugin' ? __dirname : DESKTOP_SRC, loader: 'js' }));
    } }],
  });
  return out.outputFiles[0].text;
}

const page = padBytes => `<!doctype html><html><body><div id="marker">loaded</div><p id="csp"></p>
<script>fetch('http://spaces.test/probe').then(() => { csp.textContent = 'allowed' }, () => { csp.textContent = 'blocked' })</script>
<!--${'ab'.repeat(padBytes / 2)}--></body></html>`;
const CSP = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'";

async function open(browser, js, padBytes, settle = 6000, csp = CSP) {
  const p = await browser.newPage();
  const errors = [];
  p.on('pageerror', e => errors.push(e.message));
  await p.route('http://spaces.test/**', route => {
    const u = new URL(route.request().url()).pathname;
    if (u === '/') return route.fulfill({ contentType: 'text/html', body: '<script>window.hermesDesktop={}</script><div id="root"></div><script src="/bundle.js"></script>' });
    if (u === '/bundle.js') return route.fulfill({ contentType: 'application/javascript', body: js });
    if (u === '/probe') return route.fulfill({ body: 'x', headers: { 'access-control-allow-origin': '*' } }); // CORS-open, so only the CSP can block it
    const j = o => route.fulfill({ json: o });
    if (u === '/api/desktop/deliverables') return j({ deliverables: [] });
    if (u === '/api/desktop/deliverables/d-one') return j({ id: 'd-one', title: 'Big page', page_count: 1, cover_id: 'one', pinned: false, updated_at: '2026-01-01', pages: [{ id: 'one', title: 'Big page', is_cover: true }] });
    if (u === '/api/desktop/spaces') return j({ spaces: [], hub_url: 'https://example.test/hub' });
    if (u === '/api/desktop/items/one') return j({ id: 'one', title: 'Big page', current_version: 1, viewer_url: 'https://example.test/a', updated_at: '2026-01-01', deliverable: { id: 'd-one', page_count: 1 } });
    if (u === '/api/desktop/items/one/document') return j({ html: page(padBytes), version: 1, csp });
    throw new Error('unexpected route ' + u);
  });
  await p.goto('http://spaces.test/#/artifact-hub?artifact=one');
  const el = await p.waitForSelector('iframe', { timeout: 15000 }).catch(() => null);
  const info = el ? await el.evaluate(e => ({ srcLength: (e.getAttribute('src') || '').length, sandbox: e.getAttribute('sandbox') })) : null;
  let state = null;
  const end = Date.now() + settle;
  while (Date.now() < end && !state) {
    for (const f of p.frames()) {
      if (f === p.mainFrame()) continue;
      state = await f.evaluate(() => (document.getElementById('marker') && document.getElementById('csp').textContent ? { csp: document.getElementById('csp').textContent } : null)).catch(() => null);
      if (state) break;
    }
    if (!state) await new Promise(r => setTimeout(r, 250));
  }
  await p.close();
  return { info, state, errors };
}

(async () => {
  const src = fs.readFileSync(PLUGIN, 'utf8');
  assert.match(src, /const DATA_URL_MAX = \d+/);
  const legacy = src.replace(/const DATA_URL_MAX = \d+/, 'const DATA_URL_MAX = 1e15');
  const [jsNew, jsOld] = [await bundle(src), await bundle(legacy)];
  console.log('SandboxedFrame:', REAL_FRAME ? 'REAL' : 'copy of the native branch');
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_BIN || undefined, args: ['--no-sandbox'] });
  try {
    const before = await open(browser, jsOld, 3 * 1024 * 1024, 5000);
    console.log('before (inline data: URL, 3 MB page): src', before.info.srcLength, 'chars, rendered =', !!before.state);
    assert.ok(before.info.srcLength > 2 * 1024 * 1024);
    assert.equal(before.state, null, 'old path: blank above 2 MiB');
    const after = await open(browser, jsNew, 3 * 1024 * 1024);
    console.log('after  (shell + postMessage, 3 MB page): src', after.info.srcLength, 'chars, rendered =', !!after.state, JSON.stringify(after.state));
    assert.ok(after.state, 'new path renders');
    assert.equal(after.info.sandbox, 'allow-scripts');
    assert.equal(after.state.csp, 'blocked', 'the page meta CSP still applies after the swap');
    assert.deepEqual(after.errors, []);
    const small = await open(browser, jsNew, 100 * 1024);
    console.log('small page: src', small.info.srcLength, 'chars, rendered =', !!small.state, JSON.stringify(small.state));
    assert.ok(small.state && small.info.srcLength > 100 * 1024 && small.info.srcLength < 1500000);
    assert.equal(small.state.csp, 'blocked');
    const control = await open(browser, jsNew, 100 * 1024, 6000, '');
    assert.equal(control.state && control.state.csp, 'allowed', 'control: without a CSP the probe is allowed, so "blocked" above is the policy');
    console.log('PASS: >2 MiB artifact blank before, renders after; CSP kept; small pages unchanged');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
