// Offline Chromium test for the real Spaces desktop module in a sandboxed iframe.
// Only the surrounding SDK shell/HTTP responses are fixtures; no live bot is used.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const deps = process.env.HERMES_UI_DEPS || path.join(os.homedir(), '.hermes/hermes-agent/.build/webapp-workspace/apps/desktop/node_modules');
const { build } = require(path.join(deps, 'esbuild'));
const plugin = process.env.SPACES_DESKTOP_SOURCE || path.join(__dirname, '../desktop/plugin.js');
const plan = 'Verify 2 < 3 — without changes.';
const artifact = `<!doctype html><html><head></head><body>
<button data-approve>Approve: Check a fixture</button><button data-go hidden>Run it</button>
<p id="plan" hidden></p><p id="status"></p>
<script>
const approve = document.querySelector('[data-approve]'), run = document.querySelector('[data-go]');
const plan = window.SPACE.brief.items[0].approve;
let hash = 0x811c9dc5;
for (const b of new TextEncoder().encode(plan.trim())) hash = Math.imul(hash ^ b, 0x01000193) >>> 0;
const key = hash.toString(16).padStart(8, '0');
const status = document.getElementById('status');
approve.onclick = () => { run.hidden = false; const el = document.getElementById('plan'); el.textContent = plan; el.hidden = false; };
run.onclick = () => { run.hidden = true; status.textContent = 'Starting…'; window.space.act(0, key); };
window.addEventListener('message', ({source, data}) => {
  if (source !== window.parent) return;
  if (data.type === 'hermes-space-jobs' && data.jobs.length) status.textContent = data.jobs.at(-1).state;
  if (data.type === 'hermes-space-act-error') status.textContent = data.error;
});
window.space.ready();
</script></body></html>`;

const sdk = `
import {createElement as h} from 'react';
export {useQuery, useQueryClient} from '@tanstack/react-query';
export const host = {state: {profile: 'default'}, notify: () => {}};
export const ROUTES_AREA = 'route', SIDEBAR_NAV_AREA = 'sidebar', PALETTE_AREA = 'palette';
export const useValue = x => x, useGatewayActivationEpoch = () => 1;
export const SandboxedFrame = props => h('iframe', {...props, sandbox: 'allow-scripts'});
export const Button = ({children, ...props}) => h('button', props, children);
export const Textarea = props => h('textarea', props);
export const EmptyState = ({title, description}) => h('p', {}, title, description);
export const Codicon = () => null, StatusDot = () => null, MessageTextContent = () => null;
export const DropdownMenu = ({children}) => children, DropdownMenuTrigger = ({children}) => children;
export const DropdownMenuContent = () => null, DropdownMenuItem = () => null;`;

(async () => {
  const dir = path.join(__dirname, '..');
  const source = fs.readFileSync(plugin, 'utf8');
  const bundle = await build({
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
      resolveDir: dir,
    },
    nodePaths: [deps], bundle: true, write: false, platform: 'browser',
    define: {'process.env.NODE_ENV': '"production"'},
    plugins: [{name: 'sdk-harness', setup(b) {
      b.onResolve({filter: /^(spaces-plugin|@hermes\/plugin-sdk)$/}, args => ({path: args.path, namespace: 'fixture'}));
      b.onLoad({filter: /.*/, namespace: 'fixture'}, args => ({contents: args.path === 'spaces-plugin' ? source : sdk, resolveDir: dir}));
    }}],
  });
  const browser = await chromium.launch({headless: true, executablePath: process.env.CHROME_BIN || process.env.CHROMIUM || undefined, args: ['--no-sandbox']});
  try {
    const page = await browser.newPage();
    const errors = [], posts = [];
    page.on('pageerror', e => errors.push(e.message));
    let reply = 'accept', job = null, withholdPoll = true, dropBridge = false;
    await page.route('http://spaces.test/**', async route => {
      const p = new URL(route.request().url()).pathname;
      if (p === '/') {
        const block = dropBridge ? `<script>addEventListener('message', e => {
          if (e.data?.type === 'hermes-space-act') e.stopImmediatePropagation();
        }, true);</script>` : '';
        return route.fulfill({contentType: 'text/html', body: `${block}<div id="root"></div><script src="/bundle.js"></script>`});
      }
      if (p === '/bundle.js') return route.fulfill({contentType: 'application/javascript', body: bundle.outputFiles[0].text});
      if (p.endsWith('/jobs')) return route.fulfill({json: {jobs: job && !withholdPoll ? [job] : [], running: []}});
      if (p.endsWith('/act')) {
        const body = route.request().postDataJSON();
        posts.push(body);
        if (reply === 'refuse') return route.fulfill({status: 409, json: {detail: 'The plan changed; refresh and check it.'}});
        if (reply === 'empty') return route.fulfill({json: {ok: true}});
        job = {id: '1796380000000-abcdef', key: body.key, title: 'Check a fixture', state: 'queued'};
        return route.fulfill({json: {ok: true, job}});
      }
      if (p.endsWith('/fixture')) return route.fulfill({json: {space: {id: 'fixture', title: 'Fixture', bot: 'fixture-bot'}, artifact, data: {brief: {items: [{approve: plan}]}}}});
      throw new Error(`unexpected route: ${p}`);
    });
    const frame = page.frameLocator('iframe[title="Fixture space"]');
    let run = 0;
    const open = async () => {
      await page.goto(`http://spaces.test/?test=${++run}#/spaces?space=fixture`);
      await frame.getByRole('button', {name: /^Approve:/}).click();
      await frame.getByText('Run it', {exact: true}).waitFor();
    };
    await open();
    assert.equal(posts.length, 0, 'Approve only opens the confirmation; Run it is required to POST');
    const seenPlan = await frame.locator('#plan').innerText();
    await frame.getByRole('button', {name: 'Run it', exact: true}).click();
    const raw = Buffer.from(plan);
    let h = 0x811c9dc5;
    for (const b of raw) h = Math.imul(h ^ b, 0x01000193) >>> 0;
    assert.equal(seenPlan, plan, 'frame must not rewrite the exact approved instruction');
    await page.getByText(/Approval queued.*1796380000000-abcdef/).waitFor({timeout: 3000});
    assert.deepEqual(posts, [{index: 0, key: h.toString(16).padStart(8, '0')}]);
    await frame.getByText('queued', {exact: true}).waitFor({timeout: 3000});
    console.log('PASS: Approve → confirmation only; Run it → one POST and visible receipt, even with no job in polling');

    reply = 'refuse';
    await open();
    await frame.getByRole('button', {name: 'Run it', exact: true}).click();
    await page.getByRole('alert').getByText(/plan changed/i).waitFor({timeout: 3000});
    await frame.getByText(/plan changed/i).waitFor({timeout: 3000});
    console.log('PASS: 409 is visible in both the artifact and the host');

    reply = 'empty';
    await open();
    await frame.getByRole('button', {name: 'Run it', exact: true}).click();
    await page.getByRole('alert').getByText(/no job receipt/i).waitFor({timeout: 3000});
    console.log('PASS: HTTP success without a job is not reported as queued');

    dropBridge = true;
    await open();
    const before = posts.length;
    await frame.getByRole('button', {name: 'Run it', exact: true}).click();
    const noResponse = frame.getByRole('alert').filter({hasText: /no response/i});
    try { await noResponse.waitFor({timeout: 24000}); }
    catch (e) {
      throw new Error(`watchdog not visible; iframe=${await frame.locator('body').innerText()}, POSTs=${posts.length - before}, errors=${errors.join('; ')}`, {cause: e});
    }
    assert.equal(posts.length, before, 'a dropped bridge message never reached the backend');
    console.log('PASS: a dropped bridge message shows a bounded visible error; no implicit retry');

    withholdPoll = false;
    job = {...job, state: 'interrupted', error: 'It may have made changes; check what happened before approving again.'};
    await page.reload();
    await page.getByText(/interrupted/i).first().waitFor({timeout: 3000});
    await page.getByText(/may have made changes/i).first().waitFor({timeout: 3000});
    assert.deepEqual(errors, []);
    console.log('PASS: an interrupted job is visible on first load, with a verify-before-retry warning; no JS errors');
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
