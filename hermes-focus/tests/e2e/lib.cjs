// Shared live-E2E helpers: `hermes webapp` (the browser-hosted Desktop) + Playwright + the plugin's own API on a TEST
// state file and, by default, a throwaway SYNTHETIC state.db (tests/fixture_sessions.py). See README "Tests".
//
// Environment (all optional; a git-ignored .env.e2e in the repo root is read first, real environment wins):
//   PLAYWRIGHT_PATH   folder containing the `playwright` package (a node_modules dir or the package itself);
//                     default: a normal require('playwright')
//   CHROME_BIN        a Chromium/Chrome binary; default: the one Playwright already has installed (never downloaded)
//   HERMES_BIN        the hermes CLI (default: `hermes` on PATH); its webapp must be enabled and the gateway running
//   HERMES_PYTHON     the Python that runs Hermes (has fastapi + uvicorn); default `python3`
//   HERMES_AGENT_SRC  Hermes checkout, put on sys.path for the backend host
//   FOCUS_E2E_OUT     where screenshots (<out>/screens) and result JSON go; default: a folder under the OS temp dir
//   FOCUS_E2E_REAL_SESSIONS=1   opt in: read your real ~/.hermes/state.db (read-only) instead of the synthetic one
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')
const crypto = require('crypto')

const ROOT = path.join(__dirname, '..', '..')
try {
  for (const line of fs.readFileSync(path.join(ROOT, '.env.e2e'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/)
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2')
  }
} catch (_) { /* no .env.e2e */ }

const REAL_SESSIONS = process.env.FOCUS_E2E_REAL_SESSIONS === '1'
const HERMES_BIN = process.env.HERMES_BIN || 'hermes'
const HERMES_PYTHON = process.env.HERMES_PYTHON || 'python3'

function loadPlaywright() {
  const tries = process.env.PLAYWRIGHT_PATH ? [process.env.PLAYWRIGHT_PATH, path.join(process.env.PLAYWRIGHT_PATH, 'playwright')] : ['playwright']
  const errs = []
  for (const t of tries) { try { return require(t) } catch (e) { errs.push(t + ': ' + String(e.message).split('\n')[0]) } }
  return { missing: 'Playwright not found (' + errs.join('; ') + '). Install it (npm i playwright, no browser download needed) or set PLAYWRIGHT_PATH.' }
}
const PW = loadPlaywright()

// Why this suite cannot run here, or null. Nothing is ever installed or downloaded to fix it.
function whyCannotRun() {
  if (PW.missing) return PW.missing
  if (parseInt(process.versions.node, 10) < 18) return `Node ${process.versions.node} is too old; Playwright needs Node 18+ (20+ recommended)`
  const chrome = process.env.CHROME_BIN || (() => { try { return PW.chromium.executablePath() } catch (_) { return '' } })()
  if (!chrome || !fs.existsSync(chrome)) return 'no Chromium found: set CHROME_BIN (Playwright browsers are never downloaded by these tests)'
  const probe = require('child_process').spawnSync(HERMES_BIN, ['--version'], { encoding: 'utf8' })
  if (probe.error || probe.status !== 0) return `hermes CLI not found or not working (HERMES_BIN=${HERMES_BIN})`
  const py = require('child_process').spawnSync(HERMES_PYTHON, ['-c', 'import fastapi, uvicorn'], { encoding: 'utf8' })
  if (py.error || py.status !== 0) return `${HERMES_PYTHON} cannot import fastapi and uvicorn: set HERMES_PYTHON to the Python that runs Hermes`
  return null
}
// Why the renderer tests (tests/renderer) cannot run: they need Playwright, Chromium and a Python with fastapi + uvicorn, but not Hermes itself.
function whyRendererCannotRun() {
  if (PW.missing) return PW.missing
  if (parseInt(process.versions.node, 10) < 18) return `Node ${process.versions.node} is too old; Playwright needs Node 18+ (20+ recommended)`
  const chrome = process.env.CHROME_BIN || (() => { try { return PW.chromium.executablePath() } catch (_) { return '' } })()
  if (!chrome || !fs.existsSync(chrome)) return 'no Chromium found: set CHROME_BIN (Playwright browsers are never downloaded by these tests)'
  const py = require('child_process').spawnSync(HERMES_PYTHON, ['-c', 'import fastapi, uvicorn'], { encoding: 'utf8' })
  if (py.error || py.status !== 0) return `${HERMES_PYTHON} cannot import fastapi and uvicorn: set HERMES_PYTHON to a Python that has them`
  return null
}
// In synthetic mode a card click makes the host app look a fixture chat up in ITS OWN session store, which has never
// heard of it: a 404 per profile. Not the plugin's doing; drop them (and their paired console line) and say how many.
function dropFixtureLookups(errors) {
  let n = 0
  for (let k; (k = errors.findIndex(x => /^http 404 GET \/api\/sessions\/fx_/.test(x))) >= 0;) { errors.splice(k, 1); n++; const c = errors.findIndex(x => /status of 404/.test(x)); if (c >= 0) errors.splice(c, 1) }
  if (n) console.log('HOST_LOOKUPS_404_IGNORED', n, '(the host app does not know the synthetic chats)')
  return n
}
// Call first thing in a suite: prints "SKIPPED: reason" and exits 0 (a stated skip, never a silent pass).
function preflight(name) {
  const why = whyCannotRun()
  if (why) { console.log(`SKIPPED ${name}: ${why}`); process.exit(0) }
  if (REAL_SESSIONS) console.log('MODE real sessions (FOCUS_E2E_REAL_SESSIONS=1): the board reads your real state.db read-only')
  else console.log('MODE synthetic sessions (tests/fixture_sessions.py)')
}
const { chromium } = PW

const children = [] // every child process we start, killed on exit even when `timeout` cuts the run short
const HOME = process.env.HERMES_HOME || path.join(os.homedir(), '.hermes')
const REAL_STATE = path.join(HOME, 'hermes-focus', 'state.json')
const RESULTS = process.env.FOCUS_E2E_OUT || path.join(os.tmpdir(), 'hermes-focus-e2e') // result JSON; screenshots go to <out>/screens
const SHOTS = path.join(RESULTS, 'screens')

async function startWebapp(stateFile) {
  if (path.resolve(stateFile) === REAL_STATE) throw new Error('refusing to run against the real state file')
  const env = Object.assign({}, process.env, { HERMES_FOCUS_STATE: stateFile })
  const proc = spawn(HERMES_BIN, ['webapp', '--no-open', '--skip-build'], { stdio: ['ignore', 'pipe', 'pipe'], env })
  let out = ''
  proc.stdout.on('data', b => { out += b }); proc.stderr.on('data', b => { out += b })
  let url
  for (let i = 0; i < 300; i++) { url = out.match(/http:\/\/127[^\s]+/)?.[0]; if (url) break; await new Promise(r => setTimeout(r, 100)) }
  if (!url) { proc.kill(); throw new Error('webapp did not print a URL:\n' + out.slice(-800)) }
  children.push(proc)
  return { proc, url, out: () => out }
}

// The plugin's own API runs in a scratch host (see backend.py); the renderer, sessions and chats stay real.
async function startBackend(stateFile, port, haikuBudget = 0, opts = {}) {
  const real = path.resolve(REAL_STATE)
  if (path.resolve(stateFile) === real) throw new Error('refusing to run against the real state file')
  try { const r = await fetch(`http://127.0.0.1:${port}/api/plugins/hermes-focus/health`); if (r.ok) throw new Error(`port ${port} is already served by a stale test backend`) } catch (e) { if (/stale test backend/.test(e.message)) throw e }
  // The scratch API runs in its own HERMES_HOME. Summaries are off unless a settings file says otherwise, so the suites write one
  // that approves a FAKE provider and model (the model call itself is replaced by canned text in backend.py). With a real-call
  // budget the machine's own home is used instead: that is the only way to exercise the real summary route.
  const env = Object.assign({}, process.env, { FOCUS_FAKE_DELAY: process.env.FOCUS_FAKE_DELAY || '1.2' })
  if (opts.home) env.HERMES_HOME = opts.home // the caller owns the home (and its settings.json)
  else if (!haikuBudget) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-e2e-home-'))
    fs.mkdirSync(path.join(home, 'hermes-focus'), { recursive: true })
    fs.writeFileSync(path.join(home, 'hermes-focus', 'settings.json'), JSON.stringify({ summaries: 'on', summary_provider: 'fake-provider', summary_model: 'fake-small-model' }))
    env.HERMES_HOME = home
  }
  const proc = spawn(HERMES_PYTHON, [path.join(__dirname, 'backend.py'), stateFile, String(port), String(haikuBudget)], { stdio: ['ignore', 'pipe', 'pipe'], env })
  let out = ''
  proc.stdout.on('data', b => { out += b }); proc.stderr.on('data', b => { out += b })
  for (let i = 0; i < 300; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/plugins/hermes-focus/health`); if (r.ok) children.push(proc); return { proc, port, out: () => out } } catch (_) { /* not up yet */ }
    await new Promise(r => setTimeout(r, 200))
  }
  proc.kill(); throw new Error('backend did not start:\n' + out.slice(-800))
}

async function openPage(url, opts = {}) {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_BIN || undefined, args: ['--no-sandbox'] })
  const ctxOpts = { viewport: opts.viewport || { width: 1280, height: 800 }, colorScheme: opts.dark ? 'dark' : 'light' }
  if (opts.touch) Object.assign(ctxOpts, { hasTouch: true, isMobile: false })
  const context = await browser.newContext(ctxOpts)
  await context.addInitScript(() => localStorage.setItem('hermes.desktop.pluginDecisions.v2', JSON.stringify({ 'hermes-focus': true })))
  const hooks = { failNext: 0, failIf: null, calls: [], inflight: 0, hostLookups: [] }
  if (opts.backendPort) {
    await context.route(/\/api\/plugins\/hermes-focus\//, async route => {
      const req = route.request(), u = new URL(req.url())
      hooks.calls.push(req.method() + ' ' + u.pathname.replace('/api/plugins/hermes-focus', '') + u.search)
      if ((hooks.failNext > 0 && req.method() !== 'GET') || (hooks.failIf && hooks.failIf(req))) {
        if (hooks.failNext > 0) hooks.failNext--
        hooks.simulated = (hooks.simulated || 0) + 1
        return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'internal', detail: 'simulated server error' }) })
      }
      hooks.inflight++
      try { const resp = await route.fetch({ url: `http://127.0.0.1:${opts.backendPort}${u.pathname}${u.search}` }); return await route.fulfill({ response: resp }) } catch (e) { if (/disposed|closed|Target page/i.test(String(e.message))) return; throw e } finally { hooks.inflight-- }
    })
  }
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', e => errors.push('pageerror: ' + e.message))
  page.on('console', m => {
    if (m.type() !== 'error') return
    // the host's own notification haptics (its toasts), not ours: our code only vibrates after a real touch hold
    if (/Blocked call to navigator\.vibrate/.test(m.text())) { hooks.hostVibrate = (hooks.hostVibrate || 0) + 1; return }
    errors.push('console: ' + m.text())
  })
  page.on('request', r => { const m = r.url().match(/\/api\/sessions\/([^/?]+)(?:\?|$)/); if (m) hooks.hostLookups.push(decodeURIComponent(m[1])) })
  page.on('response', r => { if (r.status() >= 400 && r.status() !== 401) errors.push(`http ${r.status()} ${r.request().method()} ${r.url().replace(/^https?:\/\/[^/]+/, '').slice(0, 120)}`) })
  await page.goto(url)
  return { browser, context, page, errors, hooks }
}

async function token(page) {
  return page.evaluate(() => {
    for (let i = 0; i < sessionStorage.length; i++) { const k = sessionStorage.key(i); if (k.startsWith('hermes.webapp.session.v1')) return sessionStorage.getItem(k) }
    return null
  })
}

// What this run really tested, asserted rather than assumed:
//  1. the plugin.js the browser-hosted Desktop serves is, byte for byte, the checkout's desktop/plugin.js (sha256 compared);
//  2. through the real host, outside every intercepted route, an unauthenticated request to the plugin API route is refused (401)
//     and one with the session token is let through (200).
// Gap (named in PUBLISH-CHECKLIST.md): `hermes webapp` cannot be started in an isolated HERMES_HOME (one gateway per host), so the
// served API behind this auth check is the host's own installed copy, not the checkout's; the checkout's API is exercised by the
// pytest suite and the scratch host in backend.py, which has no auth layer of its own.
async function verifyHost(page, webUrl) {
  const origin = new URL(webUrl).origin
  const tok = await token(page)
  if (!tok) throw new Error('HOST_CHECK: no webapp session token in the page')
  const bare = await fetch(origin + '/api/plugins/hermes-focus/health')
  const authed = await fetch(origin + '/api/plugins/hermes-focus/health', { headers: { Authorization: 'Bearer ' + tok } })
  if (bare.status !== 401) throw new Error(`HOST_CHECK: unauthenticated plugin route answered ${bare.status}, expected 401`)
  if (authed.status !== 200) throw new Error(`HOST_CHECK: authenticated plugin route answered ${authed.status}, expected 200`)
  const get = p => fetch(origin + p, { headers: { Authorization: 'Bearer ' + tok } }).then(r => r.json())
  const root = (await get('/api/desktop-plugins/root')).root // also makes the host copy the installed package's desktop half into its served folder
  const served = (await get('/api/desktop-plugins/read?path=' + encodeURIComponent(path.join(root, 'hermes-focus', 'plugin.js')))).text
  const want = crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'desktop', 'plugin.js'))).digest('hex')
  const got = crypto.createHash('sha256').update(Buffer.from(String(served), 'utf8')).digest('hex')
  console.log(`HOST_AUTH unauthenticated=${bare.status} authenticated=${authed.status}`)
  console.log(`PLUGIN_BYTES served=${got.slice(0, 16)} checkout=${want.slice(0, 16)} ${got === want ? 'MATCH' : 'MISMATCH'}`)
  if (got !== want) throw new Error('PLUGIN_BYTES_MISMATCH: the Desktop is serving a different plugin.js than this checkout. Install the checkout first (copy it to <HERMES_HOME>/plugins/hermes-focus, see README "Tests") and rerun.')
}

async function focusTab(page, timeout = 30000) {
  // the tab strip entry for the plugin pane
  const tab = page.getByRole('tab', { name: /^focus$/i }).first()
  await tab.waitFor({ timeout })
  return tab
}

function shot(page, name, opts = {}) {
  fs.mkdirSync(SHOTS, { recursive: true })
  const p = path.join(SHOTS, name + '.png')
  return page.screenshot(Object.assign({ path: p }, opts)).then(() => p)
}

process.on('exit', () => { for (const c of children) { try { c.kill() } catch (_) { /* gone */ } } })
process.on('SIGTERM', () => process.exit(143))
module.exports = { verifyHost, whyRendererCannotRun, chromium, preflight, dropFixtureLookups, REAL_SESSIONS, RESULTS, startWebapp, startBackend, openPage, token, focusTab, shot, SHOTS, REAL_STATE, sleep: ms => new Promise(r => setTimeout(r, ms)) }
