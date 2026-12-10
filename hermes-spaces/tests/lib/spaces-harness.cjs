// Shared offline harness: bundle the real Spaces desktop module, mount it in headless Chromium
// with a fixture backend, and let the SDK's real SandboxedFrame (when the Hermes desktop source
// is on this machine) create the iframe. Only HTTP responses and the SDK's non-frame widgets are
// fixtures. No live bot, no real approval.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PLAYWRIGHT = process.env.PLAYWRIGHT_MODULE || 'playwright';
const DEPS = process.env.HERMES_UI_DEPS || path.join(os.homedir(), '.hermes/hermes-agent/.build/webapp-workspace/apps/desktop/node_modules');
const DESKTOP_SRC = process.env.HERMES_DESKTOP_SRC || path.join(os.homedir(), '.hermes/hermes-agent/apps/desktop/src');
const AGENT = process.env.HERMES_AGENT_DIR || path.join(os.homedir(), '.hermes/hermes-agent');
const FRAME_FILE = path.join(DESKTOP_SRC, 'components/ui/sandboxed-frame.tsx');
const REAL_FRAME = fs.existsSync(FRAME_FILE);
const PLUGIN = process.env.SPACES_DESKTOP_SOURCE || path.join(__dirname, '../../desktop/plugin.js');
const chrome = () => process.env.CHROME_BIN || process.env.CHROME_BIN || process.env.CHROMIUM || undefined;

// Without the Hermes source the frame is a copy of SandboxedFrame's native-Electron branch:
// a plain iframe, sandbox allow-scripts, src only (no srcdoc, no blob:).
const FRAME_SDK = REAL_FRAME
  ? `export {SandboxedFrame} from '@/components/ui/sandboxed-frame';`
  : `import {createElement as h} from 'react';
export const SandboxedFrame = ({className, onLoad, ref, src, style, title}) =>
  /^(data:|https?:)/.test(src) ? h('iframe', {className, onLoad, ref, src, style, title, sandbox: 'allow-scripts', referrerPolicy: 'no-referrer', loading: 'lazy'}) : null;`;

const SDK = `
import {createElement as h} from 'react';
${FRAME_SDK}
export {useQuery, useQueryClient} from '@tanstack/react-query';
export const host = {state: {profile: 'default'}, notify: () => {}};
export const ROUTES_AREA = 'route', SIDEBAR_NAV_AREA = 'sidebar', PALETTE_AREA = 'palette';
export const useValue = x => x, useGatewayActivationEpoch = () => 1;
export const Button = ({children, ...props}) => h('button', props, children);
export const Textarea = props => h('textarea', props);
export const EmptyState = ({title, description}) => h('p', {}, title, description);
export const Codicon = () => null, StatusDot = () => null, MessageTextContent = () => null;
export const DropdownMenu = ({children}) => children, DropdownMenuTrigger = ({children}) => children;
export const DropdownMenuContent = () => null, DropdownMenuItem = () => null;`;

function loadEsbuild() { return require(path.join(DEPS, 'esbuild')); }

async function bundle(pluginSource) {
  const { build } = loadEsbuild();
  const out = await build({
    stdin: {
      contents: `import {createElement as h} from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import plugin from 'spaces-plugin';
let render;
plugin.register({register(x) { if (x.area === 'route') render = x.render },
  storage: {get: (k,d) => k.startsWith('panel:') ? false : d, set: () => {}},
  rest: async (route, opts) => {
    const r = await fetch('/api/plugins/hermes-spaces' + route, {method: opts?.method, body: JSON.stringify(opts?.body)});
    const data = await r.json();
    if (!r.ok) throw new Error(data.detail);
    return data;
  }});
createRoot(document.getElementById('root')).render(h(QueryClientProvider, {client:new QueryClient({defaultOptions:{queries:{retry:false}}})}, h(render)));`,
      resolveDir: path.join(__dirname, '..'),
    },
    nodePaths: [DEPS], bundle: true, write: false, platform: 'browser', jsx: 'automatic',
    // '.css': 'empty' — Hermes Desktop 1.0.0's SandboxedFrame pulls in pixel-icon.tsx, which imports a stylesheet; esbuild has no loader for it here.
    alias: { '@': DESKTOP_SRC }, loader: { '.tsx': 'tsx', '.ts': 'ts', '.css': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error',
    plugins: [{ name: 'sdk-harness', setup(b) {
      b.onResolve({ filter: /^(spaces-plugin|@hermes\/plugin-sdk)$/ }, args => ({ path: args.path, namespace: 'fixture' }));
      b.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({
        contents: args.path === 'spaces-plugin' ? pluginSource : SDK,
        resolveDir: args.path === 'spaces-plugin' ? path.join(__dirname, '..') : DESKTOP_SRC,
        loader: 'js',
      }));
    } }],
  });
  return out.outputFiles[0].text;
}

// The webapp guest shell (a real file in the Hermes source) for the browser-hosted host mode.
function guestShell() {
  const r = spawnSync('python3', ['-I', '-c', 'import json,sys;sys.path.insert(0,sys.argv[1]);import hermes_cli.webapp_previews as w;print(json.dumps({"html":w.PREVIEW_HTML,"policy":w.GUEST_POLICY}))', AGENT], { encoding: 'utf8' });
  if (r.status !== 0) return null;
  try { return JSON.parse(r.stdout); } catch { return null; }
}

// mode: 'electron' (native desktop: window.hermesDesktop present, plain iframe) or
//       'browser' (Webapp-hosted: frame content goes through the gateway guest shell)
async function openSpace({ browser, js, fixture, mode = 'electron', settleMs = 6000, ready, readyArg }) {
  const { chromium } = require(PLAYWRIGHT);
  const own = !browser;
  browser = browser || await chromium.launch({ headless: true, executablePath: chrome(), args: ['--no-sandbox'] });
  const shell = mode === 'browser' ? guestShell() : null;
  if (mode === 'browser' && !shell) throw new Error('browser mode needs hermes_cli.webapp_previews (HERMES_AGENT_DIR)');
  const page = await browser.newPage({ viewport: { width: 1180, height: 900 } });
  const errors = [], consoleErrors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });
  const boot = mode === 'browser'
    ? `document.documentElement.dataset.hermesDesktopHost='browser';`
    : `window.hermesDesktop={};`;
  await page.route('http://spaces.test/**', async route => {
    const p = new URL(route.request().url()).pathname;
    if (p === '/') return route.fulfill({ contentType: 'text/html', body: `<script>${boot}</script><div id="root"></div><script src="/bundle.js"></script>` });
    if (p === '/bundle.js') return route.fulfill({ contentType: 'application/javascript', body: js });
    if (p === '/assets/webapp-guest.html' && shell) return route.fulfill({ contentType: 'text/html', headers: { 'Content-Security-Policy': shell.policy, 'Cache-Control': 'no-store' }, body: shell.html });
    if (p.endsWith('/jobs')) return route.fulfill({ json: { jobs: [], running: [] } });
    if (p.endsWith('/asks')) return route.fulfill({ json: { asks: [], running: false } });
    if (p.endsWith('/fixture')) return route.fulfill({ json: fixture });
    throw new Error(`unexpected route: ${p}`);
  });
  await page.goto('http://spaces.test/#/spaces?space=fixture');
  const handle = await page.waitForSelector('iframe', { timeout: 15000 }).catch(() => null);
  const frameInfo = handle ? await handle.evaluate(el => ({ srcLength: (el.getAttribute('src') || '').length, sandbox: el.getAttribute('sandbox') })) : null;
  let state = null;
  const deadline = Date.now() + settleMs;
  while (Date.now() < deadline) {
    // Native: the iframe is the document. Webapp: the iframe is the gateway shell and the document is nested in it.
    for (const f of page.frames()) {
      if (f === page.mainFrame()) continue;
      state = await f.evaluate(ready, readyArg).catch(() => null);
      if (state) break;
    }
    if (state) break;
    await new Promise(r => setTimeout(r, 250));
  }
  const banner = await page.evaluate(() => [...document.querySelectorAll('[role=alert]')].map(e => e.textContent));
  if (own) await browser.close();
  return { rendered: !!state, state, frameInfo, errors, consoleErrors, banner };
}

module.exports = { PLUGIN, REAL_FRAME, DESKTOP_SRC, bundle, openSpace, chrome, PLAYWRIGHT, guestShell };
