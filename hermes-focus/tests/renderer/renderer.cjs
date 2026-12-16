// Renderer tests: the exact checkout's desktop/plugin.js, loaded into a real Chromium page against the real plugin API
// (tests/e2e/backend.py on a scratch state file, synthetic sessions, isolated HERMES_HOME). The Hermes SDK is a small stub,
// so each test controls scope changes (profile, connection, activation epoch) and can hold, release, fail or
// answer any REST call. No Hermes install, no network, no real model.
//
//   node tests/renderer/renderer.cjs          prints one PASS/FAIL line per case and `SUMMARY renderer: n/N`
//
// Needs Playwright + Chromium (see README "Tests"). Prints `SKIPPED renderer: <reason>` and exits 0 when they are absent.
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert'), crypto = require('crypto')
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-renderer-home-'))
process.env.HERMES_HOME = HOME // before lib.cjs reads it: the scratch home is "the real one" as far as the harness's guard goes
const L = require('../e2e/lib.cjs')
const PLUGIN_JS = process.env.FOCUS_PLUGIN_JS || path.join(__dirname, '..', '..', 'desktop', 'plugin.js') // override only to run these cases against an older plugin.js
const EXPECTED = 86
const why = L.whyRendererCannotRun()
if (why) { console.log('SKIPPED renderer: ' + why); process.exit(0) }

const PORT = 9470, API = `http://127.0.0.1:${PORT}/api/plugins/hermes-focus`
const STATE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'focus-renderer-')), 'state.json')
const results = [], ALL_ERRORS = [], OPEN = new Set()
const sleep = ms => new Promise(r => setTimeout(r, ms))

// ---- the plugin file, turned into a classic script that runs against window.__sdk (stubs); its source is otherwise untouched
function pluginScript() {
  let src = fs.readFileSync(PLUGIN_JS, 'utf8')
  const swaps = [
    [/^import \* as SDK from '@hermes\/plugin-sdk'$/m, 'const SDK = window.__sdk'],
    [/^import \{([^}]*)\} from '@hermes\/plugin-sdk'$/m, 'const SDK = window.__sdk; const {$1} = window.__sdk'],
    [/^import \{([^}]*)\} from 'react'$/m, 'const {$1} = window.__react'],
    [/^import \{ jsx \} from 'react\/jsx-runtime'$/m, 'const { jsx } = window.__jsxrt'],
    [/^export default \{/m, 'window.__plugin = {']
  ]
  for (const [a, b] of swaps) src = src.replace(a, b)
  assert.ok(src.includes('window.__plugin = {') && src.includes('window.__sdk') && !/^import /m.test(src), 'plugin.js has an import form this harness does not know')
  return `(function(){\n${src}\nwindow.__t = { get engine() { return engine }, parseWhen: typeof parseWhen === 'function' ? parseWhen : undefined, parseDay: typeof parseDay === 'function' ? parseDay : undefined, dayText: typeof dayText === 'function' ? dayText : undefined }\n})()`
}
const PLUGIN_BYTES = fs.readFileSync(PLUGIN_JS)
const PLUGIN_SHA = crypto.createHash('sha256').update(PLUGIN_BYTES).digest('hex')

const STUBS = () => {
  const atom = v => { let val = v; const subs = new Set(); return { get: () => val, set: x => { val = x; subs.forEach(f => f(val)) }, subscribe: f => { subs.add(f); f(val); return () => subs.delete(f) } } }
  window.__epoch = { v: 0 }
  window.__notes = []; window.__calls = []; window.__opened = []; window.__openOpts = []; window.__disposers = []; window.__registered = []; window.__revealed = []; window.__navigated = []; window.__hold = null; window.__openResult = 'ok'
  window.__sdk = {
    host: {
      state: { profile: atom('A'), connectionId: atom('local'), focusedStoredSessionId: atom(null), focusedSessionOwner: atom({ connectionId: 'local', profile: 'A' }) },
      notify: n => { window.__notes.push(n) },
      revealPane: id => { window.__revealed.push(id) }, navigate: p => { window.__navigated.push(p) },
      openSession: (id, opts) => { window.__opened.push(id); window.__openOpts.push(opts || null); if (window.__openResult === 'nohydrate') return opts && opts.awaitHydration ? Promise.reject(new Error('hydration timed out')) : Promise.resolve(); return window.__openResult === 'ok' ? Promise.resolve() : Promise.reject(new Error('cannot open')) }
    },
    PANES_AREA: 'panes', ROUTES_AREA: 'routes', SIDEBAR_NAV_AREA: 'sidebar.nav', PALETTE_AREA: 'palette', SESSION_ROW_AREAS: { trailing: 'row' },
    SessionStatusDot: function SessionStatusDot() { return null }, SIDEBAR_ROW_LEAD: 'grid size-3.5 shrink-0 place-items-center', // stand-ins: the real component only exists in the Desktop (see the status-dot cases, D1-D12)
    gatewayActivationEpoch: () => window.__epoch.v, useGatewayActivationEpoch: () => window.__epoch.v, useValue: a => a.get()
  }
  window.__react = { Fragment: 'FRAGMENT', useEffect: (...a) => window.__hooks.useEffect(...a), useLayoutEffect() {}, useRef: (...a) => window.__hooks.useRef(...a), useSyncExternalStore: (...a) => window.__hooks.useSyncExternalStore(...a) }
  window.__hooks = { useRef: () => ({ current: null }), useSyncExternalStore() {}, useEffect() {} } // a case may swap in working versions to run the pane component by hand
  window.__jsxrt = { jsx: () => null }
  const api = '/api/plugins/hermes-focus'
  const real = (path, opts) => {
    const method = (opts && opts.method) || 'GET'
    return fetch(api + path, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify((opts && opts.body) || {}) })
      .then(async r => { const t = await r.text(); if (!r.ok) { const e = new Error(r.status + ': ' + t); e.status = r.status; throw e } return JSON.parse(t) })
  }
  window.__real = real
  window.__mkCtx = tag => ({
    register: s => { window.__registered.push(s); return () => { const i = window.__registered.indexOf(s); if (i >= 0) window.__registered.splice(i, 1) } }, addEventListener: (t, ty, fn, o) => t.addEventListener(ty, fn, o), setInterval: () => 0, onDispose: fn => { window.__disposers.push(fn) },
    storage: { get: (k, d) => d, set: () => {} },
    rest: (path, opts) => {
      const call = { path, method: (opts && opts.method) || 'GET', body: opts && opts.body, via: tag, scope: window.__sdk.host.state.profile.get() + '|' + window.__epoch.v, done: false }
      window.__calls.push(call)
      if (window.__hold && window.__hold(call)) {
        return new Promise((res, rej) => {
          call.held = true
          call.release = () => { call.held = false; real(path, opts).then(res, rej) }
          call.resolveWith = v => { call.held = false; res(v) }
          call.rejectWith = msg => { call.held = false; const e = new Error(msg); rej(e) }
          call.commitThenFail = msg => { call.held = false; real(path, opts).then(() => rej(new Error(msg)), () => rej(new Error(msg))) }
        })
      }
      return real(path, opts)
    }
  })
  window.__ctx = window.__mkCtx('A')
  window.__mkItem = (id, extra) => Object.assign({ id, status: 'now', note: null, until: null, review: null, review_day: null, review_due: false, returned_at: null, added_at: 1, moved_at: 1, summary: null,
    op: 'op-' + id, inc: 'inc-' + id, summary_gen: 0, exists: true, title: 'Chat ' + id, last_activity: Date.now() - 60000, source: 'desktop', lineage: [id], msg_count: 2, can_undo: false,
    summary_stale: false, summarizing: false, summary_failed: false, meta_unavailable: false }, extra || {})
  // The Desktop's session menu, imitated from the real markup (Radix context menu: a body-level popper wrapper holding role=menu with the
  // row's "Session actions" label; the row is the context-menu trigger, open, and carries the plugin's hidden marker). Closing it works
  // the way Radix does: Escape on the document, then the focus hand-back event, which the plugin may decline.
  window.__hostMenu = o => {
    o = Object.assign({ id: 'sid1', title: 'Chat sid1', group: null, label: null, marker: true, kebab: false, rowState: 'open', portal: false, noAppearance: false, bare: false, kebabLabel: null }, o || {})
    if (!o.label) o.label = o.portal ? 'Chat actions' : 'Session actions' // the Portal shell words the same host string differently
    document.querySelectorAll('.host-row,.host-group,[data-radix-popper-content-wrapper]').forEach(e => e.remove())
    const host = window.__host = { closed: false, refocus: null }
    const row = document.createElement('div'); row.className = 'host-row'; row.setAttribute('data-hermes-context-menu-trigger', ''); row.setAttribute('data-state', o.kebab ? 'closed' : o.rowState)
    row.innerHTML = (o.marker ? `<span hidden aria-hidden="true" data-hf-sid="${o.id}"></span>` : '') + `<button type="button" data-slot="row-button">${o.title}</button>${o.portal ? `<button type="button" aria-haspopup="menu" aria-label="${o.kebabLabel || 'Chat actions: ' + o.title}" data-state="${o.kebab ? 'open' : 'closed'}"></button>` : `<button type="button" data-session-actions aria-label="Session actions" data-state="${o.kebab ? 'open' : 'closed'}"></button>`}`
    let holder = row
    if (o.group) { const g = document.createElement('div'); g.className = 'host-group'; g.setAttribute('data-gateway-group', o.group); g.appendChild(row); holder = g }
    document.body.appendChild(holder)
    const wrap = document.createElement('div'); wrap.setAttribute('data-radix-popper-content-wrapper', ''); wrap.style.cssText = 'position:fixed;left:120px;top:60px;z-index:50'
    const menu = document.createElement('div'); menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', o.label); menu.setAttribute('data-radix-menu-content', ''); menu.tabIndex = -1
    menu.className = 'host-menu z-50 w-max min-w-40 overflow-y-auto'; menu.style.cssText = 'min-width:170px;padding:4px;background:#fff;color:#222;border:1px solid #ccc;border-radius:8px;overflow-x:hidden;overflow-y:auto;max-height:420px;font:12px sans-serif'
    const item = (label, o2) => {
      o2 = o2 || {}; const d = document.createElement('div'); d.setAttribute('role', 'menuitem'); d.tabIndex = -1; d.setAttribute('data-radix-collection-item', ''); d.setAttribute('data-slot', o2.sub ? 'context-menu-sub-trigger' : 'context-menu-item')
      if (!o2.sub) d.setAttribute('data-variant', o2.destructive ? 'destructive' : 'default')
      if (o2.sub) { d.setAttribute('aria-haspopup', 'menu'); d.setAttribute('aria-expanded', 'false'); d.setAttribute('data-state', 'closed'); d.id = 'radix-' + label.replace(/\W/g, '') }
      d.className = 'host-item flex items-center gap-2 rounded-md px-2 py-1 text-xs'; d.style.cssText = 'display:flex;align-items:center;gap:8px;padding:4px 8px;height:24px'
      const G = (cls, st) => o.portal ? `<svg aria-hidden="true" class="codicon ${cls || ''}" width="1em" height="1em" viewBox="0 0 24 24" style="${st || ''}"><path d="M7 9h10"/></svg>` : `<i aria-hidden="true" class="codicon ${cls || ''}" style="${st || ''}"></i>`
      d.innerHTML = o2.svg ? `<svg width="14" height="14" viewBox="0 0 24 24"><path d="M7 9h10"/></svg>${label}` : G() + `<span>${label}</span>` + (o2.sub ? G('chev', 'margin-left:auto') : '')
      return d
    }
    const sep = () => { const d = document.createElement('div'); d.setAttribute('role', 'separator'); d.style.cssText = 'height:1px;background:#ddd;margin:4px -4px'; return d }
    ;(o.bare ? [item('Open in new tab'), item('Rename…'), item('Delete', { destructive: true })] : [item('Open in new tab'), item('New window'), sep(), item('Rename…'), item('Unpin'), item('Mark as unread'), ...(o.noAppearance ? [] : [item('Appearance', { sub: true })]), item('Copy ID', { svg: true }), sep(), item('Branch'), item('Export'), item('Move to project', { sub: true }), sep(), item('Archive'), item('Delete', { destructive: true })]).forEach(x => menu.appendChild(x))
    wrap.appendChild(menu); document.body.appendChild(wrap)
    const onKey = e => {
      if (e.key !== 'Escape' || !menu.isConnected) return
      setTimeout(() => {
        if (!menu.isConnected) return
        wrap.remove(); row.setAttribute('data-state', 'closed'); host.closed = true
        const ev = new CustomEvent('focusScope.autoFocusOnUnmount', { cancelable: true }); menu.dispatchEvent(ev); host.refocus = !ev.defaultPrevented
        if (host.refocus) { const b = row.querySelector('[data-slot=row-button]'); if (b) b.focus() } // what Radix does when nobody declines
        document.removeEventListener('keydown', onKey, true)
      }, 40)
    }
    document.addEventListener('keydown', onKey, true)
    return menu
  }
  // ---- the status-dot bridge, imitated ------------------------------------------------------------------------------------------
  // STUBBED: the Desktop's SessionStatusDot and React. What is imitated, exactly: (1) the dot's DOM, copied from the SDK source
  // (session-status-dot.tsx: span.flex > span with aria-label / role=status / title per state, English labels from the host's i18n table), and
  // repainted in place the way React does it (the dot's child is swapped inside its own root); (2) the pane component's commit: it keeps one
  // box (span) per card in a holder, in key order, adding with insertBefore(next box) and removing with holder.removeChild(box) - the two
  // calls that THROW (NotFoundError) if a node was moved out of the holder - and then runs the layout effect (engine.adoptDots).
  // Real React and the real SessionStatusDot are exercised by the E2E suites (tests/e2e/dot.cjs).
  const DOTS = { 'needs-input': ['Needs your input', 'Waiting for your answer', 'bg-amber-500'], working: ['Session running', null, 'bg-(--ui-accent)'], stalled: ['Session running', 'Session running', 'border'], background: ['Background task running', 'Background task running', 'border'], unread: ['Finished \u2014 unread', 'Finished \u2014 unread', 'bg-(--ui-success)'], draft: [null, 'Draft \u2014 nothing sent yet', 'border'], idle: [null, null, 'size-1'] }
  window.__DOTS = DOTS
  window.__dotStates = {}
  window.__paintDot = (root, state) => {
    const d = DOTS[state] || DOTS.idle, el = document.createElement('span')
    if (state === 'idle') { el.setAttribute('aria-hidden', 'true'); el.className = 'size-1 rounded-full bg-(--ui-text-quaternary)' }
    else { el.className = 'size-1.5 rounded-full ' + d[2]; if (d[0]) { el.setAttribute('aria-label', d[0]); el.setAttribute('role', 'status') } if (d[1]) el.title = d[1] }
    root.replaceChildren(el)
  }
  window.__setDot = (id, state) => { window.__dotStates[id] = state; (window.__pane ? window.__pane.dots.get(id) || [] : []).forEach(r => window.__paintDot(r, state)) }
  window.__mkPane = e => {
    const holder = document.createElement('div'); holder.hidden = true; holder.setAttribute('data-hf-dots', ''); document.body.appendChild(holder)
    const pane = window.__pane = { holder, throws: [], commits: 0, made: 0, removed: 0, dots: new Map(), boxes: new Map(), off: null, live: true }
    const commit = () => {
      if (!pane.live) return
      pane.commits++
      try {
        const key = e.getDotKey(), cut = key.indexOf('\u0002'), gen = key.slice(0, cut), ids = key.length > cut + 1 ? key.slice(cut + 1).split('\u0001') : []
        const want = ids.map(id => gen + ':' + id), wantSet = new Set(want)
        for (const [k, b] of Array.from(pane.boxes)) if (!wantSet.has(k)) { holder.removeChild(b); pane.boxes.delete(k); pane.removed++; const id = b.getAttribute('data-hf-dotbox'); const l = pane.dots.get(id); if (l) { const r = b.__dotRoot; pane.dots.set(id, l.filter(x => x !== r)) } }
        for (let i = 0; i < ids.length; i++) {
          const k = want[i]; let b = pane.boxes.get(k)
          if (!b) {
            b = document.createElement('span'); b.setAttribute('data-hf-dotbox', ids[i]); const mid = document.createElement('span'); mid.className = 'hf-dw'; mid.setAttribute('data-hf-dotw', ids[i])
            const dot = document.createElement('span'); dot.className = 'flex items-center gap-0.5'; window.__paintDot(dot, window.__dotStates[ids[i]] || 'idle'); mid.appendChild(dot); b.appendChild(mid); b.__dotRoot = dot
            pane.boxes.set(k, b); pane.made++; pane.dots.set(ids[i], (pane.dots.get(ids[i]) || []).concat(dot))
          }
          let ref = null; for (let j = i + 1; j < ids.length && !ref; j++) ref = pane.boxes.get(want[j]) || null
          if (b.parentNode !== holder || (ref ? b.nextSibling !== ref : b.nextSibling !== null)) holder.insertBefore(b, ref)
        }
      } catch (err) { pane.throws.push(String(err && err.name || err) + ': ' + String(err && err.message || '')) }
      e.adoptDots()
    }
    pane.commit = commit; pane.off = e.subDots(() => queueMicrotask(commit))
    return holder
  }
  // every card with a live chat holds exactly its own dot; no dot is anywhere but a card slot or its box; React-side operations never threw
  window.__inv = () => {
    const bad = [], e = window.__t.engine, root = e.root, pane = window.__pane
    if (pane && pane.throws.length) bad.push('react-side throw: ' + pane.throws.join(' | '))
    const slots = Array.from(root.querySelectorAll('[data-hf-slot]'))
    for (const sl of slots) { const w = sl.querySelectorAll('[data-hf-dotw]'); if (w.length !== 1 || w[0].getAttribute('data-hf-dotw') !== sl.getAttribute('data-hf-slot')) bad.push('slot ' + sl.getAttribute('data-hf-slot') + ' holds ' + w.length) }
    for (const w of document.querySelectorAll('[data-hf-dotw]')) { const sl = w.parentElement; const ok = (sl && sl.hasAttribute('data-hf-slot') && root.contains(sl)) || (sl && sl.hasAttribute('data-hf-dotbox') && pane && pane.holder.contains(sl)); if (!ok) bad.push('stray dot ' + w.getAttribute('data-hf-dotw')) }
    if (pane) { const ids = e.dotKey.slice(e.dotKey.indexOf('\u0002') + 1); const n = ids ? ids.split('\u0001').length : 0; if (pane.holder.children.length !== n) bad.push('boxes ' + pane.holder.children.length + ' vs wanted ' + n); if (slots.length !== n) bad.push('slots ' + slots.length + ' vs wanted ' + n) }
    for (const c of root.querySelectorAll('.hf-card:not(.ghost)')) { const it = e.by(c.dataset.id); const has = !!c.querySelector('[data-hf-slot]'); if (!!(it && it.exists) !== has) bad.push('card ' + c.dataset.id + ' slot=' + has) }
    return bad
  }
  window.__state = (rev, items, extra) => Object.assign({ rev, now: Date.now(), today: '2026-12-08', tz: 'EST', items, summarizer: { enabled: false, state: 'off', provider: null, model: null, reason: 'summaries are off' }, sessions_ok: true }, extra || {})
}

async function client(opts = {}) {
  const browser = opts.browser || await L.chromium.launch({ headless: true, executablePath: process.env.CHROME_BIN || undefined, args: ['--no-sandbox'] })
  const context = await browser.newContext({ viewport: { width: 700, height: 800 }, timezoneId: opts.tz || 'America/New_York', locale: 'en-US' })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', e => { errors.push(String(e.message)); ALL_ERRORS.push(String(e.message)) })
  await page.goto(`http://127.0.0.1:${PORT}/__blank`)
  await page.evaluate(STUBS)
  if (opts.hold) await page.evaluate(`window.__hold = ${opts.hold}`)
  if (opts.noDot) await page.evaluate(() => { delete window.__sdk.SessionStatusDot })
  if (opts.noHostNotify) await page.evaluate(() => { delete window.__sdk.host.notify })
  if (opts.descJsx) await page.evaluate(() => { window.__jsxrt.jsx = (t, p, k) => ({ t, p, k }) }) // elements as plain descriptors, to read what a slot would render
  if (opts.shell) await page.evaluate(sh => { document.documentElement.dataset.shell = sh }, opts.shell)
  if (opts.noReveal) await page.evaluate(() => { delete window.__sdk.host.revealPane })
  if (opts.pane) await page.evaluate(() => { window.__wantPane = true })
  if (opts.noEpochHook) await page.evaluate(() => { delete window.__sdk.useGatewayActivationEpoch; delete window.__sdk.gatewayActivationEpoch; window.__jsxrt.jsx = (t, p, ...ch) => ({ t, p, ch }) })
  await page.addScriptTag({ content: pluginScript() })
  await page.evaluate(() => {
    window.__plugin.register(window.__ctx)
    if (!window.__t.engine) return // a Desktop without the activation-epoch hook: the plugin registers only its explanation pane
    const root = document.createElement('div'); root.id = 'root'; root.className = 'hf-root'; root.style.cssText = 'width:300px;height:700px;position:relative'; document.body.appendChild(root)
    const e = window.__t.engine; e.attach(root, window.__wantPane ? window.__mkPane(e) : null); e.setVisible(true)
  })
  const c = {
    browser, context, page, errors,
    ev: (fn, arg) => page.evaluate(fn, arg),
    until: (fn, arg, timeout = 8000) => page.waitForFunction(fn, arg, { timeout }),
    calls: () => page.evaluate(() => window.__calls.map(c => ({ method: c.method, path: c.path, body: c.body, held: !!c.held, scope: c.scope, via: c.via }))),
    notes: () => page.evaluate(() => window.__notes.map(n => ({ message: n.message, action: n.action && n.action.label, secondary: n.secondaryAction && n.secondaryAction.label }))),
    lastNoteAction: () => page.evaluate(() => { const n = window.__notes[window.__notes.length - 1]; if (n && n.action) n.action.onClick(); return !!(n && n.action) }),
    setFocus: (id, owner) => page.evaluate(([id, owner]) => { window.__sdk.host.state.focusedSessionOwner.set(owner); window.__sdk.host.state.focusedStoredSessionId.set(id) }, [id, owner]),
    switchProfile: p => page.evaluate(p => window.__sdk.host.state.profile.set(p), p),
    close: async () => { OPEN.delete(c); await context.close(); if (!opts.browser) await browser.close() }
  }
  OPEN.add(c)
  return c
}
const openAll = c => c.ev(() => { const e = window.__t.engine; for (const k of Object.keys(e.ui.open)) e.ui.open[k] = true; e.render() })
const heldCalls = c => c.ev(() => window.__calls.filter(x => x.held).length)
const releaseHeld = (c, pred) => c.ev(p => { const f = p ? eval('(' + p + ')') : () => true; window.__calls.filter(x => x.held && f(x)).forEach(x => x.release()) }, pred || null)
const api = async (m, p, b) => { const r = await fetch(API + p, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, body: await r.json() } }
const resetState = () => { fs.writeFileSync(STATE, JSON.stringify({ version: 1, rev: 0, items: {}, removed: {} })); try { fs.unlinkSync(path.join(HOME, 'hermes-focus', 'settings.json')) } catch (_) { /* none */ } }
const summariesOn = () => { fs.mkdirSync(path.join(HOME, 'hermes-focus'), { recursive: true }); fs.writeFileSync(path.join(HOME, 'hermes-focus', 'settings.json'), JSON.stringify({ summaries: 'on', summary_provider: 'fake-provider', summary_model: 'fake-small-model' })) }
const waitState = async (pred, ms = 6000) => { const end = Date.now() + ms; for (;;) { try { if (pred(readState())) return } catch (_) { /* mid-write */ } if (Date.now() > end) throw new Error('state file never reached the expected value: ' + fs.readFileSync(STATE, 'utf8').slice(0, 300)); await sleep(50) } }
const readState = () => JSON.parse(fs.readFileSync(STATE, 'utf8'))
const sessionIds = async n => (await api('GET', '/desktop/sessions?limit=' + (n || 6))).body.sessions.map(s => s.id)
const SHOT = L.SHOTS

async function step(name, fn) {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return // debugging aid: run one case (the final count check then fails on purpose)
  resetState()
  const t = Date.now()
  try { await fn(); results.push({ name, pass: true }); console.log('PASS', name, `(${Date.now() - t} ms)`) }
  catch (e) {
    for (const c of OPEN) await c.context.close().catch(() => {})
    OPEN.clear(); results.push({ name, pass: false }); console.log('FAIL', name, '::', String(e && e.stack || e).split('\n').slice(0, 14).join(' | ').slice(0, 1400)) }
}

;(async () => {
  console.log('PLUGIN_JS_SHA256', PLUGIN_SHA, '(' + PLUGIN_BYTES.length + ' bytes, the checkout\'s own desktop/plugin.js)')
  const be = await L.startBackend(STATE, PORT, 0, { home: HOME })
  const browser = await L.chromium.launch({ headless: true, executablePath: process.env.CHROME_BIN || undefined, args: ['--no-sandbox'] })
  const mk = o => client(Object.assign({ browser }, o || {}))
  try {
    // ============================================================ B1: scope (connection, profile, activation epoch)
    await step('B1 a late read from profile A cannot fill profile B or raise its revision floor', async () => {
      const c = await mk({ hold: '() => true' })
      await c.until(() => window.__calls.length >= 1)
      await c.switchProfile('B') // A's read is still in flight; B's read starts
      await c.until(() => window.__calls.length >= 2)
      const [a, b] = await c.ev(() => window.__calls.map(x => x.scope))
      assert.notEqual(a, b)
      await c.ev(() => { const [ca, cb] = window.__calls; cb.resolveWith(window.__state(1, [window.__mkItem('b1')])) })
      await c.ev(() => { window.__calls[0].resolveWith(window.__state(10, [window.__mkItem('a1')])) }) // A answers late, at a much higher revision
      await sleep(150)
      const s = await c.ev(() => ({ ids: window.__t.engine.items.map(i => i.id), rev: window.__t.engine.rev }))
      assert.deepEqual(s, { ids: ['b1'], rev: 1 })
      // the other order: A's answer first, B's second (B's rev 1 must not be dropped as "older")
      await c.switchProfile('C'); await c.until(() => window.__calls.length >= 3)
      await c.ev(() => { window.__calls[1].resolveWith(window.__state(10, [window.__mkItem('b-late')])); window.__calls[2].resolveWith(window.__state(1, [window.__mkItem('c1')])) })
      await sleep(150)
      assert.deepEqual(await c.ev(() => window.__t.engine.items.map(i => i.id)), ['c1'])
      await c.close()
    })

    await step('B1 a write queued under B is never dispatched under C, and a late acknowledgement does not touch C', async () => {
      const c = await mk({ hold: '(x) => x.method !== "GET"' })
      await c.switchProfile('B')
      await c.ev(() => { const e = window.__t.engine; e.applyState(window.__state(3, [window.__mkItem('alpha'), window.__mkItem('bravo')])) })
      await c.ev(() => { const e = window.__t.engine; e.commit('alpha', 'waiting', { note: 'x' }, 'move'); e.commit('bravo', 'waiting', { note: 'y' }, 'move') })
      await sleep(100)
      assert.equal((await c.calls()).filter(x => x.method !== 'GET').length, 1, 'the second write waits behind the first')
      await c.switchProfile('C')
      await c.ev(() => window.__calls.filter(x => x.held).forEach(x => x.resolveWith({ rev: 99, op: 'opX', item: window.__mkItem('alpha', { status: 'waiting', note: 'x' }) })))
      await sleep(250)
      assert.equal((await c.calls()).filter(x => x.method !== 'GET').length, 1, 'nothing more was sent after the scope changed')
      const s = await c.ev(() => ({ items: window.__t.engine.items.length, rev: window.__t.engine.rev, writes: window.__t.engine.writes }))
      assert.ok(s.rev < 99 && s.writes === 0, JSON.stringify(s))
      assert.equal((await c.notes()).filter(n => n.action).length, 0, 'no Undo for a write that belonged to another profile')
      await c.close()
    })

    await step('B1 the same session id in two profiles: A\'s acknowledgement leaves B\'s card alone', async () => {
      const c = await mk({ hold: '(x) => x.method !== "GET"' })
      await c.ev(() => window.__t.engine.applyState(window.__state(5, [window.__mkItem('x')])))
      await c.ev(() => window.__t.engine.commit('x', 'waiting', { note: 'from A' }, 'move'))
      await c.switchProfile('B')
      await c.ev(() => window.__t.engine.applyState(window.__state(3, [window.__mkItem('x', { note: null })])))
      await c.ev(() => window.__calls.filter(x => x.held).forEach(x => x.resolveWith({ rev: 9, op: 'opA', item: window.__mkItem('x', { status: 'waiting', note: 'from A' }) })))
      await sleep(250)
      const s = await c.ev(() => ({ st: window.__t.engine.by('x').status, note: window.__t.engine.by('x').note, rev: window.__t.engine.rev }))
      assert.deepEqual(s, { st: 'now', note: null, rev: 3 })
      assert.equal((await c.notes()).length, 0)
      await c.close()
    })

    await step('B1 a summary trigger from profile A never reaches profile B, and a late summary does not land in B', async () => {
      const c = await mk({ hold: '(x) => x.method !== "GET" || x.held' })
      const on = { summarizer: { enabled: true, state: 'on', provider: 'p', model: 'm', reason: null } }
      await c.ev(o => window.__t.engine.applyState(window.__state(2, [window.__mkItem('x'), window.__mkItem('y')], o)), on)
      await sleep(100)
      const sums = await c.ev(() => window.__calls.filter(x => /summarize/.test(x.path)).length)
      assert.ok(sums >= 1, 'summaries were requested under A')
      await c.switchProfile('B')
      await c.ev(o => window.__t.engine.applyState(window.__state(2, [window.__mkItem('x', { inc: 'other' })], o)), { summarizer: { enabled: false } })
      await c.ev(() => window.__calls.filter(x => x.held && /summarize/.test(x.path)).forEach(x => x.resolveWith({ summary: { text: 'A text', msg_count: 2 }, summary_gen: 5, cached: false })))
      await sleep(200)
      assert.equal(await c.ev(() => window.__t.engine.by('x').summary), null, 'B\'s card did not receive A\'s summary')
      // an eligible A snapshot that lands late must not start summaries for B
      const c2 = await mk({ hold: '(x) => x.path === "/desktop/state"' })
      await c2.until(() => window.__calls.length >= 1)
      await c2.switchProfile('B'); await c2.ev(() => { window.__hold = null })
      await c2.ev(o => window.__calls[0].resolveWith(window.__state(7, [window.__mkItem('x'), window.__mkItem('y')], o)), on)
      await sleep(250)
      assert.equal(await c2.ev(() => window.__calls.filter(x => /summarize/.test(x.path)).length), 0)
      await c.close(); await c2.close()
    })

    await step('B1 while the pane is hidden, a scope change still discards in-flight work and reads the new scope at once (the session menu and row glyphs need it)', async () => {
      const c = await mk({ hold: '(x) => x.path === "/desktop/state"' })
      await c.until(() => window.__calls.length >= 1)
      await c.ev(() => { const e = window.__t.engine; e.setVisible(false); e.detach(document.getElementById('root')) })
      await c.switchProfile('B')
      await c.ev(() => window.__calls[0].resolveWith(window.__state(9, [window.__mkItem('a-late')])))
      await sleep(150)
      assert.deepEqual(await c.ev(() => { const e = window.__t.engine; return { n: e.items.length, rev: e.rev, st: e.status } }), { n: 0, rev: 0, st: 'loading' })
      assert.deepEqual(await c.ev(() => window.__calls.filter(x => x.held && x.path === '/desktop/state').map(x => x.scope)), ['B|0'], 'the new scope is read while hidden')
      await c.ev(() => { window.__hold = null; window.__calls.filter(x => x.held).forEach(x => x.release()); const e = window.__t.engine; e.setVisible(true) })
      await c.until(() => window.__t.engine.status === 'ready')
      assert.ok(await c.ev(() => window.__calls.length) >= 2)
      await c.close()
    })

    await step('B1 menus, prompts, the picker and toast buttons of the old scope are discarded and do nothing', async () => {
      const c = await mk()
      await c.ev(() => { window.__hold = null; window.__t.engine.applyState(window.__state(4, [window.__mkItem('x'), window.__mkItem('y')])) })
      await c.ev(() => { const e = window.__t.engine; e.openMenu('x', { left: 10, right: 20, top: 10, bottom: 20, width: 10, height: 10 }, null) })
      assert.equal(await c.ev(() => document.querySelectorAll('.hf-menu').length), 1)
      await c.ev(() => { window.__t.engine.beginMove('y', 'waiting') })
      assert.equal(await c.ev(() => document.querySelectorAll('.hf-pop').length), 1)
      await c.ev(() => { const e = window.__t.engine; e.toast('Moved \u00b7 Chat x', [{ label: 'Undo', fn: () => e.undo('x', 'opX', false) }]) })
      await c.ev(() => { const e = window.__t.engine; e.closeAll(true); e.openPicker(document.querySelector('.hf-head [data-pick]')) })
      assert.equal(await c.ev(() => document.querySelectorAll('.hf-pick').length), 1)
      const before = (await c.calls()).length
      await c.switchProfile('B')
      assert.equal(await c.ev(() => document.querySelectorAll('.hf-menu,.hf-pop,.hf-toast').length), 0)
      assert.equal(await c.lastNoteAction(), true)
      await sleep(150)
      const after = (await c.calls()).filter(x => x.method !== 'GET')
      assert.equal(after.length, 0, 'the stale Undo sent nothing: ' + JSON.stringify(after))
      assert.ok(before >= 0)
      await c.close()
    })

    await step('B1 an activation-epoch change alone (same profile, same connection) fences too, even with no subscription firing', async () => {
      const c = await mk({ hold: '(x) => x.path === "/desktop/state"' })
      await c.until(() => window.__calls.length >= 1)
      await c.ev(() => { window.__epoch.v++ })
      await c.ev(() => window.__calls[0].resolveWith(window.__state(8, [window.__mkItem('old')])))
      await sleep(150)
      assert.equal(await c.ev(() => window.__t.engine.items.length), 0)
      await c.close()
    })

    await step('B1 a connection change alone fences too', async () => {
      const c = await mk({ hold: '(x) => x.path === "/desktop/state"' })
      await c.until(() => window.__calls.length >= 1)
      await c.ev(() => window.__sdk.host.state.connectionId.set('remote-1'))
      await c.ev(() => window.__calls[0].resolveWith(window.__state(8, [window.__mkItem('old')])))
      await sleep(150)
      assert.equal(await c.ev(() => window.__t.engine.items.length), 0)
      await c.close()
    })

    // ============================================================ B4: Undo belongs to one change
    await step('B4 no actionable Undo before the server has acknowledged the write; then it is bound to that write', async () => {
      const ids = await sessionIds(3)
      await api('POST', '/desktop/items', { id: ids[0] })
      const c = await mk({ hold: '(x) => x.method === "PATCH"' })
      await c.until(() => window.__t.engine.status === 'ready')
      await c.ev(id => window.__t.engine.commit(id, 'waiting', { note: 'hold on' }, 'move'), ids[0])
      await sleep(250)
      assert.equal((await c.notes()).length, 0, 'no toast, so no Undo, while the write is unacknowledged')
      await c.ev(() => window.__calls.find(x => x.held).release())
      await c.until(() => window.__notes.length >= 1)
      assert.equal((await c.notes()).at(-1).action, 'Undo')
      await c.close()
    })

    await step('B4 A moves a card, B moves it again, A presses Undo: B\'s move stands', async () => {
      const [id] = await sessionIds(1)
      await api('POST', '/desktop/items', { id })
      const c = await mk()
      await c.until(() => window.__t.engine.status === 'ready')
      await c.ev(id => window.__t.engine.commit(id, 'waiting', { note: 'A note' }, 'move'), id)
      await c.until(() => window.__notes.length >= 1 && window.__notes.at(-1).action)
      const rev = (await api('GET', '/desktop/state')).body.rev
      assert.equal((await api('PATCH', '/desktop/items/' + id, { status: 'backlog', note: 'B note', rev })).status, 200) // client B
      await c.ev(() => window.__t.engine.refresh()); await sleep(300) // A polls and sees the new revision
      await c.lastNoteAction()
      await c.until(() => /Changed since/.test(window.__notes.at(-1).message))
      const it = readState().items[id]
      assert.equal(it.status, 'backlog'); assert.equal(it.note, 'B note')
      await c.until(id => window.__t.engine.by(id) && window.__t.engine.by(id).status === 'backlog', id)
      await c.close()
    })

    await step('B4 Undo of an add removes the card only if nobody touched it; Undo of a removal restores only that removal', async () => {
      const [id1, id2] = await sessionIds(2)
      const c = await mk()
      await c.until(() => window.__t.engine.status === 'ready')
      await c.ev(id => { const e = window.__t.engine; e.addNow({ id, title: 'T', last_activity: Date.now(), source: 'desktop', exists: true }) }, id1)
      await c.until(() => window.__notes.length >= 1 && window.__notes.at(-1).action)
      const rev = (await api('GET', '/desktop/state')).body.rev
      await api('PATCH', '/desktop/items/' + id1, { status: 'waiting', note: 'B touched it', rev })
      await c.lastNoteAction()
      await c.until(() => /Changed since/.test(window.__notes.at(-1).message))
      assert.equal(readState().items[id1].note, 'B touched it', 'the add was not undone over B\'s change')
      // removal: A removes id2, B adds it back and removes it again; A's Undo must not resurrect an older copy
      await api('POST', '/desktop/items', { id: id2 })
      await c.ev(() => window.__t.engine.refresh()); await c.until(id => window.__t.engine.by(id), id2)
      await c.ev(id => window.__t.engine.markDone(id), id2)
      await c.until(() => window.__notes.at(-1) && window.__notes.at(-1).action && /Removed/.test(window.__notes.at(-1).message))
      await api('POST', '/desktop/items', { id: id2 }); await api('DELETE', '/desktop/items/' + id2, {})
      await c.lastNoteAction()
      await c.until(() => /Changed since/.test(window.__notes.at(-1).message))
      assert.ok(!readState().items[id2])
      await c.close()
    })

    await step('B4 a return marker is cleared only after the chat opens, and only the marker that was seen', async () => {
      const [id] = await sessionIds(1)
      await api('POST', '/desktop/items', { id })
      const st = readState(); st.items[id].returned_at = 1_700_000_000_000; fs.writeFileSync(STATE, JSON.stringify(st))
      const c = await mk()
      await c.until(id => window.__t.engine.by(id), id)
      assert.equal(await c.ev(id => window.__t.engine.by(id).returned_at, id), 1_700_000_000_000)
      await c.ev(() => { window.__openResult = 'fail' })
      await c.ev(id => window.__t.engine.openChat(id), id); await sleep(300)
      assert.equal((await c.calls()).filter(x => /dismiss-return/.test(x.path)).length, 0, 'the chat did not open, so the marker stays')
      assert.equal(readState().items[id].returned_at, 1_700_000_000_000)
      // the marker changes on the server before the user opens the chat: the delayed dismissal must not clear the new one
      const st2 = readState(); st2.items[id].returned_at = 1_700_000_999_000; st2.rev += 1; fs.writeFileSync(STATE, JSON.stringify(st2))
      await c.ev(() => { window.__openResult = 'ok' })
      await c.ev(id => window.__t.engine.openChat(id), id); await sleep(500)
      const d = (await c.calls()).filter(x => /dismiss-return/.test(x.path))
      assert.equal(d.length, 1); assert.equal(d[0].body.returned_at, 1_700_000_000_000)
      assert.equal(readState().items[id].returned_at, 1_700_000_999_000, 'the newer marker survived')
      await c.until(id => window.__t.engine.by(id).returned_at === 1_700_000_999_000, id)
      await c.close()
    })

    // ============================================================ S2: failures retry the same action, conflicts keep input
    await step('S2 a failed add to Now offers Retry for Now (no Backlog form) and retrying adds it to Now', async () => {
      const [id] = await sessionIds(1)
      const c = await mk({ hold: '(x) => x.method === "POST" && x.path === "/desktop/items"' })
      await c.until(() => window.__t.engine.status === 'ready')
      await c.ev(id => window.__t.engine.addNow({ id, title: 'T', last_activity: Date.now(), source: 'desktop', exists: true }), id)
      await c.until(() => window.__calls.some(x => x.held))
      await c.ev(() => { window.__hold = null; window.__calls.find(x => x.held).rejectWith('500: {"error":"internal","detail":"simulated"}') })
      await c.until(() => window.__notes.length >= 1 && window.__notes.at(-1).action)
      assert.equal(await c.ev(() => document.querySelectorAll('.hf-pop').length), 0, 'no dialog (certainly not the Backlog form)')
      assert.equal((await c.notes()).at(-1).action, 'Retry')
      await c.lastNoteAction()
      await c.until(id => window.__t.engine.by(id) && window.__t.engine.by(id).status === 'now', id)
      await c.until(() => window.__calls.some(x => x.method === 'POST' && x.path === '/desktop/items' && !x.held))
      const post = (await c.calls()).filter(x => x.method === 'POST' && x.path === '/desktop/items').at(-1)
      assert.equal(post.body.status, 'now'); assert.equal(post.body.id, id)
      await waitState(st => st.items[id] && st.items[id].status === 'now')
      await c.close()
    })

    await step('S2 a failed move to Now retries Now, not Backlog', async () => {
      const [id] = await sessionIds(1)
      await api('POST', '/desktop/items', { id, status: 'waiting', note: 'w' })
      const c = await mk({ hold: '(x) => x.method === "PATCH"' })
      await c.until(id => window.__t.engine.by(id), id)
      await c.ev(id => window.__t.engine.moveNow(id), id)
      await c.until(() => window.__calls.some(x => x.held))
      await c.ev(() => { window.__hold = null; window.__calls.find(x => x.held).rejectWith('502: {"error":"internal"}') })
      await c.until(() => window.__notes.length >= 1 && window.__notes.at(-1).action)
      assert.equal(await c.ev(() => document.querySelectorAll('.hf-pop').length), 0)
      await c.lastNoteAction()
      await c.until(id => window.__t.engine.by(id).status === 'now', id)
      await waitState(st => st.items[id].status === 'now')
      await c.close()
    })

    await step('S2 a note conflict reloads, keeps the typed draft in a reopened prompt, and saves on the second try', async () => {
      const [id] = await sessionIds(1)
      await api('POST', '/desktop/items', { id, status: 'waiting', note: 'orig' })
      const c = await mk()
      await c.until(id => window.__t.engine.by(id), id)
      await c.ev(id => window.__t.engine.beginEdit(id), id)
      await c.ev(() => { const i = document.querySelector('.hf-pop [data-f=note]'); i.value = 'my draft'; i.dispatchEvent(new Event('input', { bubbles: true })) })
      const rev = (await api('GET', '/desktop/state')).body.rev
      await api('PATCH', '/desktop/items/' + id, { note: 'theirs', rev }) // client B edits first
      await c.ev(() => document.querySelector('.hf-pop [data-pc=ok]').click())
      await c.until(() => { const i = document.querySelector('.hf-pop [data-f=note]'); return i && i.value === 'my draft' && /changed somewhere else/i.test(document.querySelector('.hf-pop [data-hlp]').textContent) })
      assert.equal(await c.ev(id => window.__t.engine.by(id).note, id), 'theirs', 'the board shows the server\'s version meanwhile')
      await c.ev(() => document.querySelector('.hf-pop [data-pc=ok]').click())
      await c.until(id => window.__t.engine.by(id).note === 'my draft', id)
      await waitState(st => st.items[id].note === 'my draft')
      await c.close()
    })

    await step('S2 a delete conflict reloads first, then Retry uses the fresh revision', async () => {
      const [id] = await sessionIds(1)
      await api('POST', '/desktop/items', { id })
      const c = await mk()
      await c.until(id => window.__t.engine.by(id), id)
      const rev = (await api('GET', '/desktop/state')).body.rev
      await api('PATCH', '/desktop/items/' + id, { status: 'waiting', note: 'B', rev })
      await c.ev(id => window.__t.engine.markDone(id), id)
      await c.until(() => window.__notes.length >= 1 && /changed somewhere else/i.test(window.__notes.at(-1).message))
      assert.equal(await c.ev(id => window.__t.engine.by(id).status, id), 'waiting', 'reloaded: the card shows B\'s move')
      assert.equal((await c.notes()).at(-1).action, 'Retry')
      await c.lastNoteAction()
      await c.until(id => !window.__t.engine.by(id), id)
      await waitState(st => !st.items[id])
      const dels = (await c.calls()).filter(x => x.method === 'DELETE'); assert.equal(dels.length, 2)
      assert.notEqual(dels[0].body.rev, dels[1].body.rev, 'the retry carried the refreshed revision')
      await c.close()
    })

    await step('S2 a write that committed but whose reply was lost is reconciled by reloading, not rolled back', async () => {
      const [id] = await sessionIds(1)
      await api('POST', '/desktop/items', { id })
      const c = await mk({ hold: '(x) => x.method === "PATCH"' })
      await c.until(id => window.__t.engine.by(id), id)
      await c.ev(id => window.__t.engine.commit(id, 'waiting', { note: 'did it land' }, 'move'), id)
      await c.until(() => window.__calls.some(x => x.held))
      await c.ev(() => { window.__hold = null; window.__calls.find(x => x.held).commitThenFail('network down') })
      await c.until(id => window.__t.engine.by(id).status === 'waiting' && !window.__t.engine.pop, id)
      await sleep(300)
      assert.equal(await c.ev(() => document.querySelectorAll('.hf-pop').length), 0, 'no retry prompt: the change is already there')
      assert.equal((await c.notes()).filter(n => n.action === 'Retry').length, 0)
      await waitState(st => st.items[id].note === 'did it land')
      await c.close()
    })

    // ============================================================ S3: dates
    await step('S3 parser: DST gaps and folds are refused, invalid meridiem hours rejected, 2/29 waits for the next leap year (New York)', async () => {
      const c = await mk({ tz: 'America/New_York' })
      const r = await c.ev(() => {
        const t = window.__t, now = new Date(2026, 2, 1, 12, 0).getTime(), out = {}
        out.gap = t.parseWhen('mar 8 2026 2:30am', now)
        out.fold = t.parseWhen('nov 1 2026 1:30am', now)
        out.badHour = t.parseWhen('tomorrow 13pm', now)
        out.zero = t.parseWhen('tomorrow 0am', now)
        out.midnight = t.parseWhen('tomorrow 12am', now)
        out.badMinute = t.parseWhen('tomorrow 9:75am', now)
        const now2 = new Date(2028, 2, 2, 12, 0).getTime(), leap = t.parseWhen('2/29', now2); out.leap = leap.ts ? [new Date(leap.ts).getFullYear(), new Date(leap.ts).getMonth(), new Date(leap.ts).getDate()] : leap
        out.feb30 = t.parseWhen('feb 30', now)
        out.badYear = t.parseWhen('2/29/2027', now)
        const sat = new Date(2026, 2, 7, 12, 0).getTime(), tom = t.parseWhen('tomorrow', sat); out.springTomorrow = tom.ts ? [new Date(tom.ts).getDate(), new Date(tom.ts).getHours()] : tom
        const fall = new Date(2026, 9, 31, 12, 0).getTime(), tom2 = t.parseWhen('tomorrow 9am', fall); out.fallTomorrow = tom2.ts ? [new Date(tom2.ts).getDate(), new Date(tom2.ts).getHours()] : tom2
        out.weeks = t.parseWhen('in 2 weeks', new Date(2026, 2, 1, 12, 0).getTime()).day
        out.ok = t.parseWhen('fri 3pm', now); out.past = t.parseWhen('mar 1 2026 8am', now)
        return out
      })
      assert.match(r.gap.err, /doesn.t exist/); assert.match(r.fold.err, /happens twice/); assert.match(r.badHour.err, /doesn.t look right/)
      assert.match(r.zero.err, /doesn.t look right/); assert.ok(r.midnight.ts, '12am is midnight'); assert.match(r.badMinute.err, /doesn.t look right/)
      assert.deepEqual(r.leap, [2032, 1, 29]); assert.match(r.feb30.err, /doesn.t exist/); assert.match(r.badYear.err, /doesn.t exist/)
      assert.deepEqual(r.springTomorrow, [8, 9], 'tomorrow 9 am across the spring-forward night is still 9 am'); assert.deepEqual(r.fallTomorrow, [1, 9])
      assert.equal(r.weeks, '2026-03-15'); assert.ok(r.ok.ts); assert.match(r.past.err, /already passed/)
      await c.close()
    })

    await step('S3 snooze preview names the zone it will store; a nonexistent local time shows an error and cannot be saved', async () => {
      const [id] = await sessionIds(1)
      await api('POST', '/desktop/items', { id })
      const c = await mk({ tz: 'America/New_York' })
      await c.until(id => window.__t.engine.by(id), id)
      await c.ev(id => window.__t.engine.beginMove(id, 'snoozed'), id)
      const type = txt => c.ev(t => { const i = document.querySelector('.hf-pop [data-f=date]'); i.value = t; i.dispatchEvent(new Event('input', { bubbles: true })) }, txt)
      await type('dec 24 2099 3pm')
      const ok = await c.ev(() => document.querySelector('.hf-pop [data-hlp]').textContent)
      assert.match(ok, /^\u2192 .*3\u00a0pm \((EST|EDT|GMT-5|GMT-4)\)$/, ok)
      await type('mar 8 2099 2:30am') // 2099-03-08 is a Sunday; the spring-forward date for 2099 is Mar 8
      const bad = await c.ev(() => ({ t: document.querySelector('.hf-pop [data-hlp]').textContent, dis: document.querySelector('.hf-pop [data-pc=ok]').disabled }))
      assert.ok(bad.dis, 'cannot save: ' + bad.t)
      await c.close()
    })

    await step('S3 editing a backlog note keeps an old review day: the box is pre-filled with a parseable day and the day is sent unchanged', async () => {
      const [id] = await sessionIds(1)
      const t0 = (await api('GET', '/desktop/state')).body.today, soon = new Date(Date.parse(t0 + 'T00:00:00Z') + 3 * 86400000).toISOString().slice(0, 10) // relative to the server's today, so the seed never ages out
      await api('POST', '/desktop/items', { id, status: 'backlog', note: 'old note', review: soon })
      const st = readState(); st.items[id].review -= 14 * 86400000; fs.writeFileSync(STATE, JSON.stringify(st)) // the review day is now in the past
      const server = (await api('GET', '/desktop/state')).body.items[0]
      assert.ok(server.review_day < (await api('GET', '/desktop/state')).body.today)
      const c = await mk({ tz: 'America/New_York' })
      await c.until(id => window.__t.engine.by(id), id); await openAll(c)
      assert.match(await c.ev(id => document.querySelector(`.hf-card[data-id="${id}"] .hf-st`).textContent, id), /Review overdue/)
      await c.ev(id => window.__t.engine.beginEdit(id), id)
      const v = await c.ev(() => document.querySelector('.hf-pop [data-f=review]').value)
      assert.equal(v, await c.ev(d => window.__t.dayText(d), server.review_day))
      assert.ok(!/today|,/i.test(v), 'not a display string like "Sun, Dec 6": ' + v)
      await c.ev(() => { const i = document.querySelector('.hf-pop [data-f=note]'); i.value = 'new note'; i.dispatchEvent(new Event('input', { bubbles: true })) })
      assert.equal(await c.ev(() => document.querySelector('.hf-pop [data-pc=ok]').disabled), false)
      await c.ev(() => document.querySelector('.hf-pop [data-pc=ok]').click())
      await c.until(id => window.__t.engine.by(id).note === 'new note', id)
      const patch = (await c.calls()).filter(x => x.method === 'PATCH').at(-1)
      assert.equal(patch.body.review, server.review_day)
      await waitState(st => st.items[id].note === 'new note')
      const after = readState().items[id]; assert.equal(after.note, 'new note'); assert.equal(after.review, st.items[id].review)
      await c.close()
    })

    await step('S3 two Desktops in different zones agree which day a review falls on and whether it is due', async () => {
      const [id] = await sessionIds(1)
      const today = (await api('GET', '/desktop/state')).body.today
      await api('POST', '/desktop/items', { id, status: 'backlog', note: 'n', review: today })
      const a = await mk({ tz: 'America/Los_Angeles' }), b = await mk({ tz: 'Pacific/Auckland' })
      for (const c of [a, b]) { await c.until(id => window.__t.engine.by(id), id); await openAll(c) }
      const text = c => c.ev(id => document.querySelector(`.hf-card[data-id="${id}"] .hf-st`).textContent.replace(/\s+/g, ' '), id)
      assert.equal(await text(a), await text(b)); assert.match(await text(a), /Review today/)
      assert.equal(await a.ev(() => window.__t.engine.nRev()), 1); assert.equal(await b.ev(() => window.__t.engine.nRev()), 1)
      await a.close(); await b.close()
    })

    // ============================================================ S4: summaries
    await step('S4 an older snapshot with the same revision cannot overwrite a newer local summary', async () => {
      const c = await mk()
      await c.ev(() => {
        const e = window.__t.engine, on = { summarizer: { enabled: true, state: 'on', provider: 'p', model: 'm', reason: null } }
        e.applyState(window.__state(4, [window.__mkItem('x', { summary: { text: 'Newer', msg_count: 2 }, summary_gen: 5 })], on))
        e.applyState(window.__state(4, [window.__mkItem('x', { summary: { text: 'Older', msg_count: 2 }, summary_gen: 3 })], on)) // a read captured earlier, same rev
      })
      assert.equal(await c.ev(() => window.__t.engine.by('x').summary.text), 'Newer')
      assert.equal(await c.ev(() => { const e = window.__t.engine; e.applyState(window.__state(4, [window.__mkItem('x', { summary: { text: 'Newest', msg_count: 2 }, summary_gen: 6 })], { summarizer: e.summ })); return e.by('x').summary.text }), 'Newest')
      await c.close()
    })

    await step('S4 automatic retry follows the server\'s cooldown, not a sticky client flag', async () => {
      const c = await mk({ hold: '(x) => x.method !== "GET"' })
      const on = { summarizer: { enabled: true, state: 'on', provider: 'p', model: 'm', reason: null } }
      await c.ev(o => window.__t.engine.applyState(window.__state(2, [window.__mkItem('x', { summary_failed: true })], o)), on)
      await sleep(150)
      assert.equal(await c.ev(() => window.__calls.filter(x => /summarize/.test(x.path)).length), 0, 'in cooldown: no automatic call')
      await c.ev(o => window.__t.engine.applyState(window.__state(2, [window.__mkItem('x', { summary_failed: false })], o)), on) // the server's cooldown ended
      await c.until(() => window.__calls.filter(x => /summarize/.test(x.path)).length === 1)
      // a transport error: the next snapshot (the server's truth) replaces the local error line; no permanent exclusion
      await c.ev(() => window.__calls.find(x => x.held).rejectWith('network down'))
      await c.until(() => window.__t.engine.by('x') && !window.__t.engine.by('x')._summarizing)
      assert.equal(await c.ev(() => { const e = window.__t.engine; e.applyState(window.__state(3, [window.__mkItem('x')], { summarizer: e.summ })); return !!e.by('x')._sumError }), false)
      await c.close()
    })

    // ============================================================ N2: titles are text
    await step('N2 markup-shaped titles render literally in the card, the toast (host and local) and the edit prompt, creating no elements or requests', async () => {
      const title = 'Compare <draft> & <img src=x onerror="window.__pwn=1"> revisions'
      for (const host of [true, false]) {
        const c = await mk({ noHostNotify: !host })
        await c.ev(t => { window.__pwn = 0; window.__t.engine.applyState(window.__state(2, [window.__mkItem('x', { title: t, note: 'n <b>bold</b>', status: 'waiting', summary: { text: 'S <i>it</i>', msg_count: 2 } })], { summarizer: { enabled: true } })) }, title)
        await openAll(c)
        const n0 = (await c.calls()).length
        await c.ev(t => window.__t.engine.toast('Moved \u00b7 ' + t + ' <u>x</u>', []), title)
        const toast = await c.ev(() => window.__notes.length ? window.__notes.at(-1).message : (document.querySelector('.hf-toast') || {}).textContent)
        await c.ev(() => window.__t.engine.beginEdit('x'))
        await sleep(100)
        const r = await c.ev(t => ({
          card: document.querySelector('.hf-card .hf-ct').textContent, forLine: document.querySelector('.hf-pop .for').textContent,
          imgs: document.querySelectorAll('img').length, u: document.querySelectorAll('u,b,i').length, pwn: window.__pwn
        }), title)
        r.toast = toast
        assert.equal(r.card, title); assert.ok(r.forLine.includes('<draft> & <img'), r.forLine)
        assert.equal(r.toast, 'Moved \u00b7 ' + title + ' <u>x</u>', 'toast text is literal (host=' + host + ')')
        assert.equal(r.imgs, 0); assert.equal(r.u, 0); assert.equal(r.pwn, 0)
        assert.equal((await c.calls()).length, n0, 'no extra requests')
        await c.close()
      }
    })

    // ============================================================ B2: the UI when summaries are off / on
    await step('B2 summaries off: one header note, no summary line on any card, no summary request, no menu entry', async () => {
      const ids = await sessionIds(3)
      for (const id of ids) await api('POST', '/desktop/items', { id })
      const c = await mk()
      await c.until(() => window.__t.engine.status === 'ready' && window.__t.engine.items.length === 3)
      await sleep(400)
      assert.equal(await c.ev(() => document.querySelectorAll('.hf-note[data-note=summaries]').length), 1)
      assert.equal(await c.ev(() => document.querySelector('.hf-note[data-note=summaries]').textContent), 'Summaries off \u00b7 Turn on in settings')
      assert.equal(await c.ev(() => document.querySelectorAll('.hf-sum').length), 0)
      assert.equal((await c.calls()).filter(x => /summarize/.test(x.path)).length, 0)
      await c.ev(id => { window.__t.engine.openMenu(id, { left: 5, right: 9, top: 5, bottom: 9, width: 4, height: 4 }, null) }, ids[0])
      assert.equal(await c.ev(() => /summary/i.test(document.querySelector('.hf-menu').textContent)), false)
      await c.close()
    })

    await step('B2 summaries on: no header note, summaries appear, and the plugin only asks the server', async () => {
      summariesOn()
      const ids = await sessionIds(2)
      for (const id of ids) await api('POST', '/desktop/items', { id })
      const c = await mk()
      await c.until(() => document.querySelectorAll('.hf-sum').length === 2 && !/Summarizing/.test(document.querySelector('.hf-scroll').textContent), null, 20000)
      assert.equal(await c.ev(() => document.querySelectorAll('.hf-note[data-note=summaries]').length), 0)
      assert.ok((await c.calls()).some(x => /summarize/.test(x.path)))
      await c.close()
    })

    await step('B2 a card whose chat history is unavailable says so once, in the header, and is not shown as deleted', async () => {
      const c = await mk()
      await c.ev(() => window.__t.engine.applyState(window.__state(2, [window.__mkItem('x', { title: '(chat history unavailable)', meta_unavailable: true })], { sessions_ok: false })))
      assert.equal(await c.ev(() => document.querySelectorAll('.hf-note[data-note=history]').length), 1)
      assert.equal(await c.ev(() => /no longer exists|Deleted from Sessions/.test(document.querySelector('.hf-scroll').textContent)), false)
      await c.close()
    })


    // ============================================================ R1: scope belongs to the event, the registration and the picker object
    await step('R1 a picker search typed under A never reaches B: type, switch, reopen before the debounce fires', async () => {
      const c = await mk()
      await c.until(() => window.__t.engine.status === 'ready')
      await c.ev(() => { const e = window.__t.engine; e.openPicker(document.querySelector('.hf-head [data-pick]')); const i = document.querySelector('.hf-pick [data-q]'); i.value = 'zz-draft-from-A'; i.dispatchEvent(new Event('input', { bubbles: true })) })
      await c.switchProfile('B')
      await c.ev(() => { const e = window.__t.engine; e.openPicker(document.querySelector('.hf-head [data-pick]')) })
      await sleep(500)
      const sess = (await c.calls()).filter(x => /\/desktop\/sessions/.test(x.path))
      assert.ok(sess.length >= 2 && !sess.some(x => /zz-draft/.test(x.path)), 'A\'s draft was never sent: ' + JSON.stringify(sess.map(x => x.path + ' ' + x.scope)))
      assert.equal(sess.at(-1).scope.split('|')[0], 'B')
      assert.equal(await c.ev(() => document.querySelector('.hf-pick [data-q]').value), '', 'B\'s picker starts empty')
      await c.close()
    })

    await step('R1 a pending picker timer is cancelled when the picker closes (no read, no page error)', async () => {
      const c = await mk()
      await c.until(() => window.__t.engine.status === 'ready')
      await c.ev(() => { const e = window.__t.engine; e.openPicker(document.querySelector('.hf-head [data-pick]')); const i = document.querySelector('.hf-pick [data-q]'); i.value = 'zz-late'; i.dispatchEvent(new Event('input', { bubbles: true })) })
      const n = (await c.calls()).length
      await c.switchProfile('B'); await sleep(450)
      const after = (await c.calls()).slice(n).filter(x => /\/desktop\/sessions/.test(x.path))
      assert.deepEqual(after, [], 'nothing was read for the closed picker: ' + JSON.stringify(after))
      const c2 = await mk()
      await c2.until(() => window.__t.engine.status === 'ready')
      await c2.ev(() => { const e = window.__t.engine; e.openPicker(document.querySelector('.hf-head [data-pick]')); const i = document.querySelector('.hf-pick [data-q]'); i.value = 'zz-esc'; i.dispatchEvent(new Event('input', { bubbles: true })); e.closePicker() })
      const m = (await c2.calls()).length; await sleep(450)
      assert.equal((await c2.calls()).slice(m).filter(x => /zz-esc/.test(x.path)).length, 0, 'closing cancels the pending search')
      assert.deepEqual([...c.errors, ...c2.errors], [], 'the cancelled timers raised no page error')
      await c.close(); await c2.close()
    })

    await step('R1 dispose, then register again with the same scope: a write still held in the old registration\'s queue is never sent through the new one', async () => {
      const ids = await sessionIds(2)
      for (const id of ids) await api('POST', '/desktop/items', { id })
      const c = await mk({ hold: '(x) => x.method !== "GET"' })
      await c.until(() => window.__t.engine.items.length === 2)
      await c.ev(ids => { const e = window.__t.engine; e.commit(ids[0], 'waiting', { note: 'first' }, 'move'); e.commit(ids[1], 'waiting', { note: 'second' }, 'move') }, ids)
      await c.until(() => window.__calls.filter(x => x.method !== 'GET').length === 1)
      await c.ev(() => { window.__disposers.forEach(f => f()); window.__disposers = []; window.__plugin.register(window.__mkCtx('B')) }) // A is disposed, B registers with the very same (connection, profile, epoch)
      await c.until(() => window.__calls.some(x => x.via === 'B'))
      await c.ev(() => window.__calls.find(x => x.held).release())
      await sleep(600)
      const writes = (await c.calls()).filter(x => x.method !== 'GET')
      assert.equal(writes.length, 1, 'only the write that had already been sent: ' + JSON.stringify(writes.map(w => w.via + ' ' + w.method + ' ' + w.path)))
      assert.equal(readState().items[ids[1]].status, 'now', 'the queued draft never reached the server')
      await c.close()
    })

    await step('R1 an epoch change with no nudge: clicking the old card opens nothing, and the board is reset first', async () => {
      const c = await mk()
      await c.until(() => window.__t.engine.status === 'ready')
      await c.ev(() => { window.__t.engine.applyState(window.__state(3, [window.__mkItem('x')])) })
      assert.equal(await c.ev(() => document.querySelectorAll('.hf-card[data-id=x]').length), 1)
      await c.ev(() => { window.__epoch.v++ }) // no subscription fires, no poll yet
      await c.ev(() => { const k = document.querySelector('.hf-card[data-id=x]'); if (k) k.click() }) // a scope watcher that ran in between has already reset the board (seen once in ~30 loaded runs): the card is then simply gone, which is the same outcome
      await sleep(150)
      assert.deepEqual(await c.ev(() => window.__opened), [], 'the stale card was not opened')
      const more = await c.ev(() => { const b = document.querySelector('.hf-card[data-id=x] [data-more]'); if (b) b.click(); return document.querySelectorAll('.hf-menu').length })
      assert.equal(more, 0, 'no menu for a card of the old scope')
      await c.close()
    })

    // ============================================================ B1 (review 3): an interaction started in one activation never finishes in the next
    const dragOver = async (c, id, destSel) => { // pointer down on card `id`, past the drag threshold, hovering the destination section; nothing released
      const card = await c.page.locator(`.hf-card[data-id=${id}]`).boundingBox(), tgt = await c.page.locator(destSel).boundingBox()
      await c.page.mouse.move(card.x + 40, card.y + 10); await c.page.mouse.down(); await c.page.mouse.move(card.x + 50, card.y + 20, { steps: 3 })
      await c.page.mouse.move(tgt.x + 60, tgt.y + 10, { steps: 6 })
    }
    await step('B1 a drag started under one activation is cancelled by an epoch-only change: release writes nothing and opens no prompt', async () => {
      const c = await mk({ hold: '(x) => x.method !== "GET"' })
      await c.until(() => window.__t.engine.status === 'ready')
      await c.ev(() => { window.__t.engine.applyState(window.__state(3, [window.__mkItem('x', { title: 'Only in A' })])); const e = window.__t.engine; for (const k of Object.keys(e.ui.open)) e.ui.open[k] = true; e.render() })
      await dragOver(c, 'x', '.hf-sec[data-sec=waiting] .hf-sech')
      assert.equal(await c.ev(() => !!window.__t.engine.drag && window.__t.engine.drag.over && window.__t.engine.drag.over.dest), 'waiting', 'the drag is over Waiting')
      await c.ev(() => { window.__epoch.v++ }) // only the epoch; no subscription fires and no poll has run
      await c.page.mouse.up(); await sleep(150)
      let s = await c.ev(() => ({ drag: !!window.__t.engine.drag, pd: !!window.__t.engine.pd, pop: !!window.__t.engine.pop, popEls: document.querySelectorAll('.hf-pop').length, clones: document.querySelectorAll('.hf-clone').length, text: document.querySelector('.hf-pop') && document.querySelector('.hf-pop').textContent }))
      assert.deepEqual([s.drag, s.pd, s.pop, s.popEls, s.clones], [false, false, false, 0, 0], 'no drag, pointer or prompt survived: ' + JSON.stringify(s))
      // the new activation now supplies its own card x: nothing may be waiting to write for the old drag
      await c.ev(() => { window.__t.engine.applyState(window.__state(9, [window.__mkItem('x', { title: 'Mine in the new activation' })])) })
      await sleep(200)
      assert.equal(await c.ev(() => document.querySelectorAll('.hf-pop').length), 0)
      assert.deepEqual((await c.calls()).filter(x => x.method !== 'GET'), [], 'no write was issued')
      assert.match(await c.ev(() => document.querySelector('.hf-layer[role=status]').textContent), /Focus switched profile; nothing was changed/)
      await c.close()
    })

    await step('B1 a pointer held down, or a pending long-press timer, under one activation cannot start a drag in the next', async () => {
      const c = await mk({ hold: '(x) => x.method !== "GET"' })
      await c.until(() => window.__t.engine.status === 'ready')
      await c.ev(() => { window.__t.engine.applyState(window.__state(3, [window.__mkItem('x')])); const e = window.__t.engine; for (const k of Object.keys(e.ui.open)) e.ui.open[k] = true; e.render() })
      const card = await c.page.locator('.hf-card[data-id=x]').boundingBox()
      await c.page.mouse.move(card.x + 40, card.y + 10); await c.page.mouse.down() // pointer down, not dragging yet
      await c.ev(() => { window.__epoch.v++ })
      await c.page.mouse.move(card.x + 60, card.y + 30, { steps: 4 }); await sleep(80)
      assert.deepEqual(await c.ev(() => ({ drag: !!window.__t.engine.drag, pd: !!window.__t.engine.pd, clones: document.querySelectorAll('.hf-clone').length })), { drag: false, pd: false, clones: 0 }, 'the held pointer was cleared by the scope change')
      await c.page.mouse.up()
      // a touch long-press whose 200 ms timer is still pending when the epoch changes
      await c.ev(() => { window.__t.engine.applyState(window.__state(4, [window.__mkItem('x')])); const el = document.querySelector('.hf-card[data-id=x]'); const r = el.getBoundingClientRect(); el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 7, pointerType: 'touch', clientX: r.left + 40, clientY: r.top + 10, button: 0 })) })
      assert.equal(await c.ev(() => !!window.__t.engine.pd), true, 'the long-press is pending')
      await c.ev(() => { window.__epoch.v++ })
      await sleep(400)
      assert.deepEqual(await c.ev(() => ({ drag: !!window.__t.engine.drag, pd: !!window.__t.engine.pd, clones: document.querySelectorAll('.hf-clone').length })), { drag: false, pd: false, clones: 0 }, 'the timer started nothing')
      assert.deepEqual(c.errors, [], 'no page error')
      assert.deepEqual((await c.calls()).filter(x => x.method !== 'GET'), [])
      await c.close()
    })

    await step('B1 a scope change closes an open prompt, menu and picker, discards the draft, and says nothing was changed; the old prompt cannot submit', async () => {
      const c = await mk({ hold: '(x) => x.method !== "GET"' })
      await c.until(() => window.__t.engine.status === 'ready')
      await c.ev(() => { window.__t.engine.applyState(window.__state(3, [window.__mkItem('x', { title: 'Only in A' })])); window.__t.engine.beginMove('x', 'waiting') })
      await c.ev(() => { const i = document.querySelector('.hf-pop [data-f=note]'); i.value = 'draft from A'; i.dispatchEvent(new Event('input', { bubbles: true })); window.__oldPrompt = document.querySelector('.hf-pop') })
      await c.ev(() => { window.__epoch.v++ })
      await c.ev(() => { window.__t.engine.syncScope() }); await sleep(100) // the nudge
      assert.equal(await c.ev(() => document.querySelectorAll('.hf-pop,.hf-menu,.hf-pick').length), 0)
      assert.match(await c.ev(() => document.querySelector('.hf-layer[role=status]').textContent), /Focus switched profile; nothing was changed/)
      await c.ev(() => { window.__t.engine.applyState(window.__state(9, [window.__mkItem('x', { title: 'Mine' })])) }) // the new activation has its own card x
      await c.ev(() => { const p = window.__oldPrompt, b = p.querySelector('[data-pc=ok]'); b.disabled = false; b.click(); p.querySelector('input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) }) // submit the dead prompt, by button and by Enter
      await sleep(200)
      assert.deepEqual((await c.calls()).filter(x => x.method !== 'GET'), [], 'the old prompt submitted nothing')
      await c.close()
    })

    await step('B1 palette commands read the SDK\'s live focused chat and scope at run time: a stale pane focus adds nothing; a live same-id focus adds once, under the new scope', async () => {
      const [sid] = await sessionIds(1)
      const c = await mk({ hold: '(x) => x.method !== "GET"' })
      await c.until(() => window.__t.engine.status === 'ready')
      const run = id => c.ev(id => window.__registered.find(r => r.area === 'palette' && r.data.id === id).data.run(), id)
      // the pane cached focus on the chat in A; the SDK then cleared it and the profile switched to B
      await c.ev(sid => { window.__sdk.host.state.focusedStoredSessionId.set(sid); window.__t.engine.setFocused(sid) }, sid)
      await c.ev(() => window.__sdk.host.state.focusedStoredSessionId.set(null))
      await c.switchProfile('B')
      await run('hermes-focus.add'); await run('hermes-focus.move'); await sleep(500)
      assert.deepEqual((await c.calls()).filter(x => x.method !== 'GET'), [], 'no write for the stale chat')
      assert.equal(await c.ev(() => document.querySelectorAll('.hf-menu,.hf-pop').length), 0)
      assert.ok((await c.notes()).some(n => /Open a chat first/.test(n.message)))
      // control: the SDK really is focused on the same id in B
      await c.setFocus(sid, { connectionId: 'local', profile: 'B' })
      await run('hermes-focus.add'); await c.until(() => window.__calls.some(x => x.method === 'POST'))
      const posts = (await c.calls()).filter(x => x.method === 'POST')
      assert.equal(posts.length, 1); assert.equal(posts[0].body.id, sid); assert.equal(posts[0].scope.split('|')[0], 'B')
      await c.close()
    })

    // ============================================================ S1 (review 3): a refresh belongs to the activation that started it
    for (const first of ['A', 'B']) {
      await step(`S1 an old activation's read cannot settle the new activation's queued reload (${first} settles first)`, async () => {
        const c = await mk({ hold: '(x) => x.path === "/desktop/state" || x.method !== "GET"' })
        await c.until(() => window.__calls.length >= 1) // A's read, held
        await c.switchProfile('B'); await c.until(() => window.__calls.length >= 2) // B's read, held
        await c.ev(() => { window.__t.engine.applyState(window.__state(1, [window.__mkItem('x')])); window.__t.engine.commit('x', 'waiting', { note: 'mine' }, 'move') })
        await c.until(() => window.__calls.some(x => x.method === 'PATCH'))
        await c.ev(() => window.__calls.find(x => x.method === 'PATCH').rejectWith('409: {"error":"conflict","detail":"Focus changed somewhere else. Reloaded; try again.","rev":2}'))
        await sleep(200) // B's forced reload is queued behind its own read
        const settleA = () => c.ev(() => window.__calls[0].resolveWith(window.__state(7, [window.__mkItem('a-late')])))
        const settleB = () => c.ev(() => window.__calls[1].resolveWith(window.__state(2, [window.__mkItem('x', { status: 'waiting', note: 'theirs' })])))
        if (first === 'A') { await settleA(); await sleep(250) } else { await settleB(); await sleep(100); await settleA(); await sleep(150) }
        const bad = () => c.notes().then(n => n.filter(x => /Couldn.t reload Focus/.test(x.message)))
        assert.deepEqual(await bad(), [], 'B\'s own read is still in flight (or its follow-up is): no reload failure may be reported yet')
        if (first === 'A') await settleB()
        await c.until(() => window.__calls.filter(x => x.path === '/desktop/state').length >= 3) // the follow-up read B queued
        await c.ev(() => window.__calls.filter(x => x.path === '/desktop/state')[2].resolveWith(window.__state(2, [window.__mkItem('x', { status: 'waiting', note: 'theirs' })])))
        await c.until(() => document.querySelector('.hf-pop [data-f=note]') && document.querySelector('.hf-pop [data-f=note]').value === 'mine')
        assert.deepEqual(await bad(), [])
        assert.equal(await c.ev(() => window.__t.engine.rev), 2); assert.equal(await c.ev(() => window.__t.engine.by('a-late') || null), null)
        await c.close()
      })
    }

    // ============================================================ S2 (review 3): a stale summary route error cannot change the replacement board
    await step('S2 a route error for an old incarnation\'s summary request leaves the re-added card\'s label and the header alone; a current one still turns summaries off', async () => {
      const c = await mk({ hold: '(x) => x.method !== "GET"' })
      await c.until(() => window.__t.engine.status === 'ready')
      const on = { summarizer: { enabled: true, state: 'on', provider: 'p', model: 'm', reason: null } }
      await c.ev(o => { const e = window.__t.engine; e.applyState(window.__state(2, [window.__mkItem('x', { inc: 'inc-1', summary_gen: 1, summary: { text: 'first', msg_count: 2 } })], o)); e.summarize('x', { force: true }) }, on)
      await c.until(() => window.__calls.some(x => /summarize/.test(x.path) && x.held))
      await c.ev(o => window.__t.engine.applyState(window.__state(3, [window.__mkItem('x', { inc: 'inc-2', summary_gen: 1, summary: { text: 'Good label', msg_count: 2 } })], o)), on)
      await c.ev(() => { window.__hold = x => x.path === '/desktop/state' || x.method !== 'GET' }) // the reconciliation read stays held
      await c.ev(() => window.__calls.find(x => /summarize/.test(x.path) && x.held).rejectWith('409: {"error":"summaries_unverifiable","detail":"Summaries are off: the provider can\'t be verified.","status":409}'))
      await sleep(250)
      const s = await c.ev(() => ({ on: window.__t.engine.sumOn(), note: !!document.querySelector('.hf-note[data-note=summaries]'), sum: (document.querySelector('.hf-sum') || {}).textContent || '' }))
      assert.equal(s.on, true, 'summaries are still on for the replacement board'); assert.equal(s.note, false, 'no "provider can\'t be verified" note'); assert.match(s.sum, /Good label/)
      // control: the request that belongs to the current incarnation and snapshot does report the route. The reconciliation read stays
      // HELD, so the header can only have changed because of this error (the fixture's normal "off" note would not match data-state).
      await c.ev(() => { window.__hold = x => x.path === '/desktop/state' || x.method !== 'GET' })
      await c.ev(() => { window.__t.engine.summarize('x', { force: true }) })
      await c.until(() => window.__calls.filter(x => /summarize/.test(x.path) && x.held).length >= 1)
      await c.ev(() => window.__calls.filter(x => /summarize/.test(x.path) && x.held).at(-1).rejectWith('409: {"error":"summaries_unverifiable","detail":"x","status":409}'))
      await c.until(() => document.querySelector('.hf-note[data-note=summaries][data-state=unverifiable]'))
      assert.equal(await c.ev(() => window.__t.engine.sumOn()), false)
      await c.close()
    })

    // ============================================================ R4-B1 (review 4): the focused chat is admitted only if its owner is this board
    const palette = (c, id) => c.ev(id => window.__registered.find(r => r.area === 'palette' && r.data.id === id).data.run(), id)
    const writes = async c => (await c.calls()).filter(x => x.method !== 'GET')
    const FOREIGN = /That chat belongs to another profile\. Open its profile to add it\./
    const menuNow = c => c.ev(() => { const b = Array.from(document.querySelectorAll('.hf-menu button')).find(x => /^Now/.test(x.textContent)); if (b) b.click(); return !!b })
    await step('R4-B1 Add this chat: a live focus owned by profile A while the board is B posts nothing, in B or anywhere', async () => {
      const [sid] = await sessionIds(1)
      const c = await mk({ hold: '(x) => x.method !== "GET"' })
      await c.until(() => window.__t.engine.status === 'ready')
      await c.switchProfile('B'); await c.until(() => window.__t.engine.status === 'ready' || window.__calls.length >= 2)
      await c.setFocus(sid, { connectionId: 'local', profile: 'A' }) // tile focus moved to a chat owned by A; the active board is (local, B)
      await palette(c, 'hermes-focus.add'); await sleep(400)
      assert.deepEqual(await writes(c), [], 'no POST was issued')
      assert.ok((await c.notes()).some(n => FOREIGN.test(n.message)), 'the user is told why')
      await c.close()
    })

    await step('R4-B1 Move focused chat: a focus owned by another connection that shares the profile name opens no menu and writes nothing, even when B has a different chat with that id', async () => {
      const c = await mk({ hold: '(x) => x.method !== "GET"' })
      await c.until(() => window.__t.engine.status === 'ready')
      await c.switchProfile('B')
      await c.ev(() => window.__t.engine.applyState(window.__state(2, [window.__mkItem('x', { status: 'waiting', note: 'B waiting' })])))
      await c.setFocus('x', { connectionId: 'another-machine', profile: 'B' })
      await palette(c, 'hermes-focus.move'); await sleep(400)
      assert.equal(await c.ev(() => document.querySelectorAll('.hf-menu').length), 0, 'no menu for the collision')
      assert.equal(await menuNow(c), false)
      assert.deepEqual(await writes(c), [], 'no PATCH to B\'s x')
      assert.ok((await c.notes()).some(n => FOREIGN.test(n.message)))
      await c.close()
    })

    await step('R4-B1 an unresolved or ambiguous owner (null, or a half-shaped one) fails closed for both commands', async () => {
      const c = await mk({ hold: '(x) => x.method !== "GET"' })
      await c.until(() => window.__t.engine.status === 'ready')
      await c.ev(() => window.__t.engine.applyState(window.__state(2, [window.__mkItem('x', { status: 'waiting', note: 'mine' })])))
      for (const owner of [null, { connectionId: 'local' }, { profile: 'A' }, { connectionId: '', profile: 'A' }, { connectionId: 'local', profile: '' }]) {
        await c.setFocus('x', owner)
        await palette(c, 'hermes-focus.add'); await palette(c, 'hermes-focus.move'); await sleep(150)
        assert.equal(await c.ev(() => document.querySelectorAll('.hf-menu,.hf-pop').length), 0, JSON.stringify(owner))
      }
      assert.deepEqual(await writes(c), [])
      await c.ev(() => { delete window.__sdk.host.state.focusedSessionOwner }) // a Desktop that does not publish the owner at all
      await palette(c, 'hermes-focus.add'); await palette(c, 'hermes-focus.move'); await sleep(150)
      assert.deepEqual(await writes(c), []); assert.equal(await c.ev(() => document.querySelectorAll('.hf-menu,.hf-pop').length), 0)
      await c.close()
    })

    await step('R4-B1 control: a focus whose owner is this board adds (POST once) and moves (menu, PATCH once); the admitted chat is carried through the toast action', async () => {
      const [sid] = await sessionIds(1)
      const c = await mk({ hold: '(x) => x.method !== "GET"' })
      await c.until(() => window.__t.engine.status === 'ready')
      await c.setFocus(sid, { connectionId: 'local', profile: 'A' })
      await palette(c, 'hermes-focus.add'); await c.until(() => window.__calls.some(x => x.method === 'POST'))
      const posts = (await c.calls()).filter(x => x.method === 'POST')
      assert.equal(posts.length, 1); assert.equal(posts[0].body.id, sid); assert.equal(posts[0].scope.split('|')[0], 'A')
      await c.ev(sid => window.__calls.filter(x => x.held).forEach(x => x.resolveWith({ rev: 4, op: 'opAdd', item: window.__mkItem(sid) })), sid) // the add is acknowledged, so the write queue is free
      await sleep(150)
      // move: x is Waiting here and the focus is on x with the right owner
      await c.ev(() => { window.__t.engine.applyState(window.__state(5, [window.__mkItem('x', { status: 'waiting', note: 'mine' })])) })
      await c.setFocus('x', { connectionId: 'local', profile: 'A' })
      await palette(c, 'hermes-focus.move'); await c.until(() => document.querySelector('.hf-menu'))
      assert.equal(await menuNow(c), true)
      await c.until(() => window.__calls.some(x => x.method === 'PATCH'))
      const patches = (await c.calls()).filter(x => x.method === 'PATCH')
      assert.equal(patches.length, 1); assert.equal(patches[0].path, '/desktop/items/x'); assert.equal(patches[0].body.status, 'now')
      // the toast's \"Move\" button keeps the chat that was admitted, even if the live focus has moved on to somebody else's chat since
      await c.ev(() => { window.__t.engine.applyState(window.__state(9, [window.__mkItem('x', { status: 'waiting', note: 'mine' }), window.__mkItem('y')])) })
      await c.setFocus('x', { connectionId: 'local', profile: 'A' })
      await palette(c, 'hermes-focus.add'); await sleep(200)
      await c.setFocus('y', { connectionId: 'another-machine', profile: 'A' })
      assert.equal(await c.ev(() => { const n = window.__notes[window.__notes.length - 1]; if (n && n.action) n.action.onClick(); return !!(n && n.action) }), true)
      await c.until(() => document.querySelector('.hf-menu'))
      assert.equal(await c.ev(() => window.__t.engine.menuFor.id), 'x', 'the menu is for the admitted chat')
      await c.close()
    })

    // ============================================================ R4-S2 (review 4): an obsolete route refusal announces nothing
    await step('R4-S2 a refusal for a request that began under an older route snapshot of the same card is discarded: no error, no backoff, no route announcement', async () => {
      const c = await mk({ hold: '(x) => x.method !== "GET"' })
      await c.until(() => window.__t.engine.status === 'ready')
      const on = { summarizer: { enabled: true, state: 'on', provider: 'p', model: 'm', reason: null } }
      await c.ev(o => { const e = window.__t.engine; e.applyState(window.__state(2, [window.__mkItem('x', { inc: 'inc-1', summary_gen: 1, summary: null })], o)); e.summarize('x', { force: true }) }, on)
      await c.until(() => window.__calls.some(x => /summarize/.test(x.path) && x.held))
      await c.ev(o => window.__t.engine.applyState(window.__state(3, [window.__mkItem('x', { inc: 'inc-1', summary_gen: 1, summary: null })], o)), on) // a newer verified snapshot, SAME incarnation
      await c.ev(() => { window.__hold = x => x.path === '/desktop/state' || x.method !== 'GET' }) // the reconciliation read stays held
      await c.ev(() => window.__calls.find(x => /summarize/.test(x.path) && x.held).rejectWith('409: {"error":"summaries_unverifiable","detail":"Summaries are off: the provider cannot be verified.","status":409}'))
      await sleep(300)
      const s = await c.ev(() => { const it = window.__t.engine.by('x'); return { on: window.__t.engine.sumOn(), err: !!it._sumError, back: it._sumBackoff || 0, busy: !!it._summarizing, said: document.querySelector('.hf-layer[role=status]').textContent, note: !!document.querySelector('.hf-note[data-state=unverifiable]') } })
      assert.deepEqual([s.on, s.err, s.back, s.busy, s.note], [true, false, 0, false, false], JSON.stringify(s))
      assert.doesNotMatch(s.said, /Summaries are off|Couldn.t summarize/, 'nothing was announced')
      await c.close()
    })

    // ============================================================ R4-N1 (review 4): follow-up waiters do not outlive their activation
    for (const how of ['a scope change', 'disposal']) {
      await step(`R4-N1 a queued refresh(true) is settled (false) by ${how} while its follow-up read is still held`, async () => {
        const c = await mk({ hold: '() => true' })
        await c.until(() => window.__calls.length >= 1) // A's first read, held
        await c.ev(() => { window.__res = []; window.__t.engine.refresh(true).then(v => window.__res.push(v)) }) // queued behind it
        await c.ev(() => window.__calls[0].resolveWith(window.__state(1, [window.__mkItem('a1')]))) // the first read settles: A's follow-up starts
        await c.until(() => window.__calls.filter(x => x.path === '/desktop/state').length >= 2) // the follow-up, held
        await sleep(100)
        assert.deepEqual(await c.ev(() => window.__res), [], 'still waiting for the follow-up')
        if (how === 'disposal') await c.ev(() => { window.__disposers.forEach(f => f()) }); else await c.switchProfile('B')
        await sleep(150)
        assert.deepEqual(await c.ev(() => window.__res), [false], 'the waiter was settled without anyone releasing the old follow-up')
        await c.ev(() => window.__calls[1].resolveWith(window.__state(5, [window.__mkItem('late')])))
        await sleep(100)
        assert.deepEqual(await c.ev(() => window.__res), [false], 'and only once')
        await c.close()
      })
    }

    // ============================================================ R4-N2 (review 4): the menu, the picker and a detached same-id prompt, each on their own
    for (const kind of ['menu', 'picker']) {
      await step(`R4-N2 a scope change closes an open ${kind} on its own, announces the discard and writes nothing`, async () => {
        const c = await mk({ hold: '(x) => x.method !== "GET"' })
        await c.until(() => window.__t.engine.status === 'ready')
        await c.ev(() => window.__t.engine.applyState(window.__state(3, [window.__mkItem('x')])))
        if (kind === 'menu') await c.ev(() => window.__t.engine.openMenu('x', { left: 10, right: 20, top: 10, bottom: 20, width: 10, height: 10 }, null))
        else await c.ev(() => window.__t.engine.openPicker(document.querySelector('.hf-head [data-pick]')))
        assert.equal(await c.ev(k => document.querySelectorAll(k === 'menu' ? '.hf-menu' : '.hf-pick').length, kind), 1, 'it is open')
        await c.ev(() => { window.__epoch.v++ }); await c.ev(() => { window.__t.engine.syncScope() }); await sleep(100)
        assert.equal(await c.ev(() => document.querySelectorAll('.hf-pop,.hf-menu,.hf-pick').length), 0)
        assert.match(await c.ev(() => document.querySelector('.hf-layer[role=status]').textContent), /Focus switched profile; nothing was changed/)
        assert.deepEqual(await writes(c), [])
        await c.close()
      })
    }

    await step('R4-N2 Enter on a detached prompt from A is inert while a new prompt for the same chat id is open in B', async () => {
      const c = await mk({ hold: '(x) => x.method !== "GET"' })
      await c.until(() => window.__t.engine.status === 'ready')
      await c.ev(() => { window.__t.engine.applyState(window.__state(3, [window.__mkItem('x')])); window.__t.engine.beginMove('x', 'waiting') })
      await c.ev(() => { const i = document.querySelector('.hf-pop [data-f=note]'); i.value = 'draft from A'; i.dispatchEvent(new Event('input', { bubbles: true })); window.__oldInput = i })
      await c.ev(() => { window.__epoch.v++ }); await c.ev(() => { window.__t.engine.syncScope() })
      await c.ev(() => { window.__t.engine.applyState(window.__state(9, [window.__mkItem('x', { title: 'Mine in B' })])); window.__t.engine.beginMove('x', 'waiting') }) // a NEW prompt for the same id
      assert.equal(await c.ev(() => document.querySelectorAll('.hf-pop').length), 1)
      await c.ev(() => window.__oldInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
      await sleep(250)
      assert.deepEqual(await writes(c), [], 'the detached A prompt wrote nothing to B')
      assert.equal(await c.ev(() => document.querySelectorAll('.hf-pop').length), 1, 'B\'s own prompt is still open and untouched')
      await c.close()
    })

    // ============================================================ F2: opening a chat means it hydrated
    await step('F2 a return marker is cleared only after the chat finished loading: a host that navigates and then fails to hydrate keeps it', async () => {
      const c = await mk({ hold: '(x) => x.method !== "GET"' })
      await c.until(() => window.__t.engine.status === 'ready')
      await c.ev(() => { window.__openResult = 'nohydrate'; window.__t.engine.applyState(window.__state(4, [window.__mkItem('x', { returned_at: 1_700_000_000_000 })])) })
      await c.ev(() => window.__t.engine.openChat('x'))
      await sleep(400)
      assert.deepEqual(await c.ev(() => window.__openOpts), [{ awaitHydration: true }], 'the plugin asked the host to wait for the transcript')
      assert.equal((await c.calls()).filter(x => /dismiss-return/.test(x.path)).length, 0, 'no dismissal after a failed hydration')
      assert.equal(await c.ev(() => window.__t.engine.by('x').returned_at), 1_700_000_000_000)
      assert.ok((await c.notes()).some(n => /Couldn.t open that chat/.test(n.message)))
      await c.close()
    })

    // ============================================================ F3: a conflict waits for a fresh board
    for (const kind of ['move', 'delete']) {
      await step(`F3 a ${kind} that hits a conflict while a poll is in flight offers Retry only after a read that started afterwards was applied`, async () => {
        const c = await mk({ hold: '() => true' })
        await c.until(() => window.__calls.length >= 1)
        await c.ev(() => window.__calls[0].resolveWith(window.__state(1, [window.__mkItem('x')])))
        await c.until(() => window.__t.engine.status === 'ready')
        await c.ev(() => { window.__t.engine.refresh() }) // a poll: held, captured at revision 1
        await c.until(() => window.__calls.filter(x => x.path === '/desktop/state').length >= 2)
        await c.ev(k => { const e = window.__t.engine; if (k === 'move') e.commit('x', 'waiting', { note: 'mine' }, 'move'); else e.markDone('x') }, kind)
        await c.until(() => window.__calls.some(x => x.method !== 'GET'))
        await c.ev(() => window.__calls.find(x => x.method !== 'GET').rejectWith('409: {"error":"conflict","detail":"Focus changed somewhere else. Reloaded; try again.","rev":2}'))
        await sleep(250)
        const offered = () => c.ev(() => ({ pop: document.querySelectorAll('.hf-pop').length, retry: window.__notes.filter(n => n.action && n.action.label === 'Retry' || n.action === 'Retry').length }))
        assert.deepEqual(await offered(), { pop: 0, retry: 0 }, 'nothing offered while the board is stale')
        await c.ev(() => window.__calls.filter(x => x.path === '/desktop/state')[1].resolveWith(window.__state(1, [window.__mkItem('x')]))) // the old poll lands
        await c.until(() => window.__calls.filter(x => x.path === '/desktop/state').length >= 3) // the read that started after the conflict
        await sleep(200)
        assert.deepEqual(await offered(), { pop: 0, retry: 0 }, 'the old poll was not enough')
        await c.ev(() => window.__calls.filter(x => x.path === '/desktop/state')[2].resolveWith(window.__state(2, [window.__mkItem('x', { status: 'waiting', note: 'theirs' })])))
        await c.until(() => window.__t.engine.by('x') && window.__t.engine.by('x').note === 'theirs')
        if (kind === 'move') {
          await c.until(() => document.querySelector('.hf-pop [data-f=note]') && document.querySelector('.hf-pop [data-f=note]').value === 'mine')
        } else {
          await c.until(() => window.__notes.some(n => n.action && n.action.label === 'Retry'))
        }
        await c.close()
      })
    }

    // ============================================================ F5: a late summary reply belongs to the card incarnation that asked
    await step('F5 a late summary reply (success or failure) from an old incarnation never touches the re-added card', async () => {
      for (const outcome of ['reply', 'error']) {
        const c = await mk({ hold: '(x) => x.method !== "GET"' })
        await c.until(() => window.__t.engine.status === 'ready')
        const on = { summarizer: { enabled: true, state: 'on', provider: 'p', model: 'm', reason: null } }
        await c.ev(o => { const e = window.__t.engine; e.applyState(window.__state(2, [window.__mkItem('x', { inc: 'inc-1', summary_gen: 1, summary: { text: 'first', msg_count: 2 } })], o)); e.summarize('x', { force: true }) }, on)
        await c.until(() => window.__calls.some(x => /summarize/.test(x.path) && x.held))
        await c.ev(o => window.__t.engine.applyState(window.__state(3, [window.__mkItem('x', { inc: 'inc-2', summary_gen: 1, summary: null })], o)), on) // the same id, re-added
        await sleep(150)
        await c.ev(out => { const first = window.__calls.find(x => /summarize/.test(x.path) && x.held); if (out === 'reply') first.resolveWith({ summary: { text: 'OLD INCARNATION REPLY', msg_count: 2 }, summary_gen: 2, cached: false }); else first.rejectWith('502: {"error":"summarize_failed","detail":"no"}') }, outcome)
        await sleep(300)
        const s = await c.ev(() => { const it = window.__t.engine.by('x'); return { inc: it.inc, sum: it.summary && it.summary.text, err: !!it._sumError, back: it._sumBackoff || 0 } })
        assert.equal(s.inc, 'inc-2'); assert.notEqual(s.sum, 'OLD INCARNATION REPLY', outcome); assert.equal(s.err, false, outcome + ': no error flag from the old card'); assert.equal(s.back, 0, outcome + ': no backoff from the old card')
        await c.close()
      }
    })

    // ============================================================ F9: a Desktop that cannot fence scopes says so
    await step('F9 without the activation-epoch hook the pane explains it needs a newer Desktop (no crash, no engine)', async () => {
      const c = await mk({ noEpochHook: true })
      const r = await c.ev(() => {
        const pane = window.__registered.find(x => x.id === 'pane'); const el = pane.render(); const out = el.t(el.p)
        const text = JSON.stringify(out)
        return { text, engine: !!window.__t.engine, palette: window.__registered.filter(x => x.area === 'palette').length, row: window.__registered.filter(x => x.area === 'row').length }
      })
      assert.match(r.text, /Needs a newer Hermes Desktop/); assert.equal(r.engine, false); assert.equal(r.palette, 0); assert.equal(r.row, 0)
      await c.close()
    })

    // ============================================================ R2: the header when the provider cannot be verified
    await step('R2 a provider that cannot be verified: one header note "Summaries off: provider can\'t be verified", no summaries, no request', async () => {
      const c = await mk()
      await c.until(() => window.__t.engine.status === 'ready')
      await c.ev(() => window.__t.engine.applyState(window.__state(6, [window.__mkItem('x')], { summarizer: { enabled: false, state: 'unverifiable', provider: 'main', model: 'm', reason: 'x' } })))
      assert.equal(await c.ev(() => document.querySelector('.hf-note[data-note=summaries]').textContent), 'Summaries off: provider can\u2019t be verified')
      assert.equal(await c.ev(() => document.querySelectorAll('.hf-sum').length), 0)
      await sleep(200)
      assert.equal((await c.calls()).filter(x => /summarize/.test(x.path)).length, 0)
      await c.close()
    })

    // ============================================================ M: "Focus >" in the Desktop's session menu (RowMenu)
    // The host menu is imitated from the real Desktop's markup (Radix context menu: body-level popper wrapper, role=menu with the row's
    // "Session actions" label, the row's context-menu trigger carrying data-state=open and the plugin's hidden data-hf-sid marker).
    const mOpen = (c, o) => c.ev(o => { window.__hostMenu(o); return true }, o || null)
    const mTrig = c => c.page.locator('[data-hf-rm-trigger]')
    const mPanel = c => c.page.locator('[data-hf-sub]')
    const mReady = async (c, items) => { await c.until(() => window.__t.engine.status === 'ready'); if (items) await c.ev(it => window.__t.engine.applyState(window.__state(2, it)), items) }
    const mWrites = async c => (await c.calls()).filter(x => x.method !== 'GET')

    await step('M1 Focus > sits right after Appearance, copies its look, and lists Now, Waiting…, Snoozed…, Backlog…', async () => {
      const c = await mk(); await mReady(c)
      await mOpen(c); await mTrig(c).waitFor({ timeout: 3000 })
      const r = await c.ev(() => {
        const t = document.querySelector('[data-hf-rm-trigger]'), prev = t.previousElementSibling, m = t.parentElement
        return { prev: prev.textContent, text: t.textContent, haspopup: t.getAttribute('aria-haspopup'), role: t.getAttribute('role'), expanded: t.getAttribute('aria-expanded'), sameClass: t.className === prev.className, collection: t.hasAttribute('data-radix-collection-item'), id: t.id, svg: !!t.querySelector('svg'), chevron: !!t.querySelector(':scope > i:last-child'), marked: m.hasAttribute('data-hf-rm'), count: document.querySelectorAll('[data-hf-rm-trigger]').length, next: t.nextElementSibling.textContent }
      })
      assert.deepEqual({ prev: r.prev, text: r.text, haspopup: r.haspopup, role: r.role, expanded: r.expanded, sameClass: r.sameClass, collection: r.collection, id: r.id, svg: r.svg, chevron: r.chevron, marked: r.marked, count: r.count, next: r.next },
        { prev: 'Appearance', text: 'Focus', haspopup: 'menu', role: 'menuitem', expanded: 'false', sameClass: true, collection: false, id: '', svg: true, chevron: true, marked: true, count: 1, next: 'Copy ID' })
      await mTrig(c).click(); await mPanel(c).waitFor()
      const p = await c.ev(() => { const m = document.querySelector('[data-hf-rm]'), p = document.querySelector('[data-hf-sub]'); return { items: Array.from(p.querySelectorAll('[data-hf-choice]')).map(x => x.textContent), roles: Array.from(p.querySelectorAll('[data-hf-choice]')).map(x => x.getAttribute('role') + ':' + x.getAttribute('aria-checked')), sameClass: p.className === m.className, sep: p.querySelectorAll('[role=separator]').length, expanded: document.querySelector('[data-hf-rm-trigger]').getAttribute('aria-expanded'), overflow: getComputedStyle(m).overflow, left: p.getBoundingClientRect().left >= m.getBoundingClientRect().right - 4 } })
      assert.deepEqual(p.items, ['Now', 'Waiting\u2026', 'Snoozed\u2026', 'Backlog\u2026'])
      assert.deepEqual(p.roles, ['menuitemradio:false', 'menuitemradio:false', 'menuitemradio:false', 'menuitemradio:false'])
      assert.equal(p.sameClass, true); assert.equal(p.sep, 0, 'not in Focus: no Remove entry'); assert.equal(p.expanded, 'true'); assert.equal(p.overflow, 'visible', 'the host menu stops clipping while the panel is open'); assert.ok(p.left, 'the panel opens beside the host menu')
      assert.equal((await mWrites(c)).length, 0, 'looking sends nothing')
      await c.close()
    })

    await step('M2 only the session menu of a marked row is touched (other menus, label mismatch, no marker, two open rows, not ready, plugin off)', async () => {
      const c = await mk(); await mReady(c)
      const none = () => c.ev(() => document.querySelectorAll('[data-hf-rm-trigger]').length)
      const wipe = () => c.ev(() => { document.querySelectorAll('.host-extra').forEach(e => e.remove()); window.__t.engine.rm.teardown() })
      const tryOne = async (o, pre) => { await wipe(); if (pre) await c.ev(pre); await mOpen(c, o); await sleep(120); return none() }
      assert.equal(await tryOne({ marker: false }), 0, 'the tab strip menu has the same label but no marked row')
      assert.equal(await tryOne({ label: 'Tab actions' }), 0, 'another menu')
      assert.equal(await tryOne({ rowState: 'closed' }), 0, 'no open row')
      assert.equal(await tryOne({}, () => { const r = document.createElement('div'); r.className = 'host-extra'; r.setAttribute('data-hermes-context-menu-trigger', ''); r.setAttribute('data-state', 'open'); r.innerHTML = '<span hidden data-hf-sid="other"></span>'; document.body.appendChild(r) }), 0, 'two open marked rows is ambiguous')
      assert.equal(await tryOne({ group: '[null,"A"]' }), 0, 'a group whose connection is not named')
      assert.equal(await tryOne({ group: '[\"local\",\"[x]\"]' }), 0, 'a nested group id')
      assert.equal(await tryOne({ group: 'not json' }), 0)
      assert.equal(await tryOne({}, () => { const g = document.createElement('div'); g.className = 'host-extra'; g.setAttribute('data-gateway-group', '["local","A"]'); document.body.appendChild(g) }), 0, 'grouped sidebar but this row sits outside every group')
      assert.equal(await tryOne({ kebab: true }), 1, 'the row\u2019s own \u22ef menu is the same session menu')
      await c.ev(() => { window.__t.engine.status = 'loading'; window.__hold = x => x.path === '/desktop/state' })
      assert.equal(await tryOne({}, null), 0, 'board not loaded (its read is still out)')
      await c.ev(() => window.__calls.filter(x => x.held).forEach(x => x.rejectWith('503: down'))); await sleep(120)
      assert.equal(await none(), 0, 'board not loaded and its read failed')
      await c.ev(() => { window.__hold = null; window.__t.engine.status = 'ready' })
      await c.ev(() => { window.__sdk.host.pluginDecisions = { get: () => ({ 'hermes-focus': false }) } })
      assert.equal(await tryOne({}), 0, 'plugin switched off')
      await c.ev(() => { window.__sdk.host.pluginDecisions = { get: () => ({ 'hermes-focus': true }) } })
      assert.equal(await tryOne({}), 1, 'plugin on')
      await c.ev(() => { window.__sdk.host.state.connectionId.set('') })
      assert.equal(await tryOne({}), 0, 'scope not fully known')
      await c.ev(() => { window.__sdk.host.state.connectionId.set('local') })
      await sleep(150)
      assert.equal((await mWrites(c)).length, 0)
      await c.close()
    })

    await step('M3 Waiting…: the host menu closes, the prompt opens and keeps focus, committing adds the chat (one POST, canonical id)', async () => {
      const c = await mk(); await mReady(c)
      const [id, id2] = await sessionIds(2); const title = (await api('GET', '/desktop/sessions?limit=2')).body.sessions[0].title
      await mOpen(c, { id, title: 'row title' }); await mTrig(c).click(); await mPanel(c).waitFor()
      await c.page.locator('[data-hf-choice=waiting]').click()
      await c.until(() => !document.querySelector('[data-hf-rm]'), null, 4000)
      await c.until(() => document.querySelector('.hf-pop[aria-label="Waiting note"]'), null, 4000)
      const f = await c.ev(() => ({ input: document.activeElement && document.activeElement.matches('.hf-pop input[data-f=note]'), refocus: window.__host.refocus, forTitle: document.querySelector('.hf-pop .for').textContent }))
      assert.equal(f.input, true, 'the prompt input has focus'); assert.equal(f.refocus, false, 'the host\u2019s focus hand-back was declined')
      assert.ok(f.forTitle.includes(title), f.forTitle)
      assert.equal((await mWrites(c)).length, 0, 'nothing is written until the prompt is committed')
      await c.page.locator('.hf-pop input[data-f=note]').fill('Sam\u2019s numbers'); await c.page.keyboard.press('Enter')
      await waitState(s => s.items[id] && s.items[id].status === 'waiting' && s.items[id].note === 'Sam\u2019s numbers')
      const w = await mWrites(c); assert.equal(w.length, 1); assert.equal(w[0].method, 'POST'); assert.equal(w[0].path, '/desktop/items'); assert.equal(w[0].body.id, id); assert.equal(w[0].body.status, 'waiting')
      assert.ok(await c.ev(id => !!document.querySelector(`.hf-card[data-id="${id}"]`) || !!window.__t.engine.by(id), id))
      await c.close()
    })

    await step('M4 Now adds directly (one POST, no prompt) and offers Undo; Snoozed… and Backlog… open their own prompts', async () => {
      const c = await mk(); await mReady(c)
      const ids = await sessionIds(3)
      await mOpen(c, { id: ids[0] }); await mTrig(c).click(); await c.page.locator('[data-hf-choice=now]').click()
      await waitState(s => s.items[ids[0]] && s.items[ids[0]].status === 'now')
      let w = await mWrites(c); assert.equal(w.length, 1); assert.deepEqual([w[0].method, w[0].body.id, w[0].body.status], ['POST', ids[0], 'now'])
      assert.equal(await c.ev(() => document.querySelectorAll('.hf-pop').length), 0)
      assert.ok((await c.notes()).some(n => /Added to Now/.test(n.message) && n.action === 'Undo'))
      for (const [k, label] of [['snoozed', 'Snooze'], ['backlog', 'Backlog context']]) {
        await c.ev(() => { document.querySelectorAll('.hf-pop').forEach(e => e.remove()); window.__t.engine.cancelPrompt(true) })
        await mOpen(c, { id: ids[1] }); await mTrig(c).click(); await c.page.locator(`[data-hf-choice=${k}]`).click()
        await c.until(l => document.querySelector(`.hf-pop[aria-label="${l}"]`), label, 4000)
        assert.equal((await mWrites(c)).length, 1, k + ': still nothing written before the prompt is committed')
      }
      await c.close()
    })

    await step('M5 a chat already in Focus: its section is checked, Remove from Focus has Undo, a prompt for another section is a move', async () => {
      const c = await mk(); await mReady(c)
      const [id, id2] = await sessionIds(2)
      assert.equal((await api('POST', '/desktop/items', { id, status: 'waiting', note: 'Alex' })).status, 201)
      await c.ev(() => window.__t.engine.refresh(true)); await c.until(i => window.__t.engine.byId(i), id)
      await mOpen(c, { id }); await mTrig(c).click(); await mPanel(c).waitFor()
      const p = await c.ev(() => ({ checks: Array.from(document.querySelectorAll('[data-hf-choice]')).map(x => x.getAttribute('data-hf-choice') + ':' + x.getAttribute('aria-checked')), mark: document.querySelectorAll('[data-hf-sub] .hf-rm-check').length, sep: document.querySelectorAll('[data-hf-sub] [role=separator]').length, last: Array.from(document.querySelectorAll('[data-hf-sub] [data-hf-choice]')).pop().textContent }))
      assert.deepEqual(p.checks, ['now:false', 'waiting:true', 'snoozed:false', 'backlog:false', 'remove:null']); assert.equal(p.mark, 1); assert.equal(p.sep, 1); assert.equal(p.last, 'Remove from Focus')
      await c.page.locator('[data-hf-choice=snoozed]').click()
      await c.until(() => document.querySelector('.hf-pop[aria-label="Snooze"]'), null, 4000)
      assert.equal(await c.ev(() => window.__t.engine.pop.mode), 'move', 'a chat that is in Focus is moved, not added')
      await c.ev(() => { window.__t.engine.cancelPrompt(true); document.querySelectorAll('.hf-pop').forEach(e => e.remove()) })
      await mOpen(c, { id }); await mTrig(c).click(); await c.page.locator('[data-hf-choice=remove]').click()
      await waitState(s => !s.items[id])
      const w = (await mWrites(c)).filter(x => x.method === 'DELETE'); assert.equal(w.length, 1); assert.equal(w[0].path, '/desktop/items/' + encodeURIComponent(id))
      await c.until(() => window.__notes.some(n => /Removed from Focus/.test(n.message) && n.action && n.action.label === 'Undo'), null, 4000)
      await c.lastNoteAction(); await waitState(s => s.items[id] && s.items[id].status === 'waiting' && s.items[id].note === 'Alex')
      await c.close()
    })

    await step('M6 another profile\u2019s chat: Focus > shows, but choosing anything sends nothing and says so (group owner, and the focused chat\u2019s owner)', async () => {
      const c = await mk(); await mReady(c)
      const [id] = await sessionIds(1)
      const before = (await c.calls()).length
      await mOpen(c, { id, group: JSON.stringify(['local', 'B']) }); await mTrig(c).click(); await c.page.locator('[data-hf-choice=waiting]').click()
      await c.until(() => !document.querySelector('[data-hf-rm]'), null, 4000); await sleep(200)
      assert.ok((await c.notes()).some(n => n.message === 'That chat belongs to another profile. Open its profile to add it.'))
      assert.equal(await c.ev(() => document.querySelectorAll('.hf-pop').length), 0)
      assert.equal((await c.calls()).length, before, 'no request of any kind was made')
      // the same connection under another connection id is foreign too, and the right owner (any letter case) is admitted
            await mOpen(c, { id, group: JSON.stringify(['remote-1', 'A']) }); await mTrig(c).click(); await c.page.locator('[data-hf-choice=now]').click(); await sleep(500)
      assert.equal((await mWrites(c)).length, 0, 'same profile name on another connection')
            await mOpen(c, { id, group: JSON.stringify(['local', 'a']) }); await mTrig(c).waitFor({ timeout: 3000 })
      assert.equal(await c.ev(() => { const t = document.querySelector('[data-hf-rm-trigger]'); t.click(); return document.querySelectorAll('[data-hf-sub] [role=separator]').length }), 0)
      // a focused chat owned by someone else, on a flat list: foreign as well
            await c.setFocus(id, { connectionId: 'local', profile: 'B' })
      await mOpen(c, { id }); await mTrig(c).click(); await c.page.locator('[data-hf-choice=now]').click(); await sleep(500)
      assert.equal((await mWrites(c)).length, 0, 'the focused chat belongs to profile B')
      assert.equal((await c.notes()).filter(n => n.message === 'That chat belongs to another profile. Open its profile to add it.').length, 3, 'said once for each foreign choice')
      await c.close()
    })

    await step('M7 the scope changing under an open menu: the item goes, and a choice made after the change sends nothing', async () => {
      const c = await mk(); await mReady(c)
      const [id] = await sessionIds(1)
      await mOpen(c, { id }); await mTrig(c).click(); await mPanel(c).waitFor()
      await c.switchProfile('B')
      assert.equal(await c.ev(() => document.querySelectorAll('[data-hf-rm-trigger],[data-hf-sub]').length), 0, 'removed on a profile change')
      assert.equal(await c.ev(() => document.querySelector('[data-hf-rm]') === null && window.__t.engine.rm.cur === null), true)
      // an activation change nobody told the engine about: the choice itself notices
      await c.switchProfile('A'); await c.until(() => window.__t.engine.status === 'ready' || window.__t.engine.status === 'loading')
      await c.until(() => window.__t.engine.status === 'ready')
      await mOpen(c, { id }); await mTrig(c).waitFor({ timeout: 3000 })
      const before = (await c.calls()).length
      await c.ev(() => { const rm = window.__t.engine.rm, cur = rm.cur; window.__epoch.v++; rm.pick(cur, 'waiting') })
      await c.until(() => window.__notes.some(n => n.message === 'Focus switched profile; nothing was changed.'), null, 4000)
      await sleep(200)
      assert.equal((await c.calls()).slice(before).filter(x => x.method !== 'GET' || /sessions/.test(x.path)).length, 0, 'nothing was sent')
      assert.equal(await c.ev(() => document.querySelectorAll('.hf-pop').length), 0)
      await c.close()
    })

    await step('M8 disposal removes the observer, the key handler and everything injected', async () => {
      const c = await mk(); await mReady(c)
      await mOpen(c); await mTrig(c).click(); await mPanel(c).waitFor()
      await c.ev(() => window.__disposers.forEach(f => f()))
      assert.equal(await c.ev(() => document.querySelectorAll('[data-hf-rm-trigger],[data-hf-sub],[data-hf-rm]').length), 0)
      await c.ev(() => { window.__hostMenu() })
      await sleep(200)
      assert.equal(await c.ev(() => document.querySelectorAll('[data-hf-rm-trigger]').length), 0, 'a menu opened after disposal is left alone')
      // the key handler is gone: an arrow on the host's own item is not intercepted
      const prevented = await c.ev(() => { const a = document.querySelector('[role=menuitem][aria-haspopup]'); a.focus(); const e = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }); a.dispatchEvent(e); return e.defaultPrevented })
      assert.equal(prevented, false)
      await c.close()
    })

    await step('M9 keyboard: ArrowDown from Appearance reaches Focus, ArrowRight opens, arrows move, Escape and ArrowLeft close only the submenu, Enter chooses', async () => {
      const c = await mk(); await mReady(c)
      const [id] = await sessionIds(1)
      await mOpen(c, { id }); await mTrig(c).waitFor({ timeout: 3000 })
      const act = () => c.ev(() => { const a = document.activeElement; return a ? (a.getAttribute('data-hf-choice') || (a.hasAttribute('data-hf-rm-trigger') ? 'FOCUS' : a.textContent)) : null })
      await c.ev(() => document.querySelector('[role=menuitem][aria-haspopup]:not([data-hf-rm-trigger])').focus())
      await c.page.keyboard.press('ArrowDown'); assert.equal(await act(), 'FOCUS', 'down from Appearance')
      await c.page.keyboard.press('ArrowDown'); assert.equal(await act(), 'Copy ID', 'down from Focus continues to the next host item')
      await c.page.keyboard.press('ArrowUp'); assert.equal(await act(), 'FOCUS', 'up from Copy ID')
      await c.page.keyboard.press('ArrowUp'); assert.equal(await act(), 'Appearance', 'up from Focus')
      await c.page.keyboard.press('ArrowDown'); await c.page.keyboard.press('ArrowRight')
      await mPanel(c).waitFor(); assert.equal(await act(), 'now', 'ArrowRight opens and focuses the first state')
      await c.page.keyboard.press('ArrowDown'); assert.equal(await act(), 'waiting')
      await c.page.keyboard.press('ArrowUp'); await c.page.keyboard.press('ArrowUp'); assert.equal(await act(), 'backlog', 'wraps')
      await c.page.keyboard.press('Home'); assert.equal(await act(), 'now'); await c.page.keyboard.press('End'); assert.equal(await act(), 'backlog')
      await c.page.keyboard.press('ArrowLeft'); assert.equal(await mPanel(c).count(), 0); assert.equal(await act(), 'FOCUS')
      await c.page.keyboard.press('Enter'); await mPanel(c).waitFor(); await c.page.keyboard.press('Escape')
      assert.equal(await mPanel(c).count(), 0, 'Escape closed the submenu'); assert.equal(await c.ev(() => !!document.querySelector('[data-hf-rm]')), true, 'and only the submenu')
      assert.equal(await c.ev(() => window.__host.closed), false)
      await c.page.keyboard.press('Escape'); await c.until(() => !document.querySelector('[data-hf-rm]'), null, 3000)
      assert.equal(await c.ev(() => window.__host.closed), true, 'a second Escape reaches the host menu')
      await mOpen(c, { id }); await mTrig(c).waitFor({ timeout: 3000 })
      await c.ev(() => document.querySelector('[data-hf-rm-trigger]').focus()); await c.page.keyboard.press('ArrowRight'); await c.page.keyboard.press('ArrowDown'); await c.page.keyboard.press('Enter')
      await c.until(() => document.querySelector('.hf-pop[aria-label="Waiting note"]'), null, 4000)
      assert.equal((await mWrites(c)).length, 0)
      await c.close()
    })

    await step('M10 every row carries the hidden id marker; the glyph is added only for chats in Focus', async () => {
      const c = await mk({ descJsx: true }); await mReady(c)
      const r = await c.ev(() => {
        window.__t.engine.applyState(window.__state(3, [window.__mkItem('in-focus')]))
        const row = window.__registered.find(x => x.area === 'row')
        const out = id => { const el = row.data.render({ sessionId: id }); return el.t(el.p) }
        const a = out('plain'), b = out('in-focus')
        return { a: JSON.stringify(a), b: JSON.stringify(b, (k, v) => typeof v === 'function' ? 'fn' : v) }
      })
      const a = JSON.parse(r.a); assert.equal(a.t, 'span'); assert.equal(a.p['data-hf-sid'], 'plain'); assert.equal(a.p.hidden, true)
      const b = JSON.parse(r.b); assert.equal(b.p.children.length, 2); assert.equal(b.p.children[0].p['data-hf-sid'], 'in-focus'); assert.match(b.p.children[1].p.className, /hf-glyph/)
      await c.close()
    })

    // ============================================================ D: the status dot in the card's lead cell (slot adoption) and the icon alignment
    // The SDK's SessionStatusDot and React are STUBBED here (see window.__mkPane in STUBS): these cases test the engine's half of the
    // bridge against a faithful imitation of React's DOM calls. The real SessionStatusDot, real React 19 and the host's real stores are
    // exercised by tests/e2e/dot.cjs.
    const dItems = [['a'], ['b'], ['w', { status: 'waiting', note: 'Sam' }], ['gone', { status: 'waiting', note: 'x', exists: false }]]
    const dEnv = async (items, o) => {
      const c = await mk(Object.assign({ pane: true }, o || {})); await c.until(() => window.__t.engine.status === 'ready')
      await c.ev(it => { const e = window.__t.engine; e.applyState(window.__state(50, it.map(x => window.__mkItem(x[0], x[1])))); for (const k of Object.keys(e.ui.open)) e.ui.open[k] = true; e.render() }, items)
      await sleep(80); return c
    }
    const inv = async (c, what) => { const b = await c.ev(() => window.__inv()); assert.deepEqual(b, [], (what || '') + ' ' + b.join(' ; ')) }
    const spyWipes = c => c.ev(() => { const root = window.__t.engine.root, d = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML'); window.__wipes = []; Object.defineProperty(root, 'innerHTML', { configurable: true, get() { return d.get.call(this) }, set(v) { window.__wipes.push(this.querySelectorAll('[data-hf-dotw]').length); d.set.call(this, v) } }) }) // records how many live dots are still inside the pane at the instant it is rewritten
    const noDotsAtWipe = async c => { const w = await c.ev(() => window.__wipes); assert.ok(w.length >= 3, 'the pane was rewritten ' + w.length + ' times'); assert.ok(w.every(n => n === 0), 'live dots were still inside the pane when it was rewritten: ' + w.join(',')) }
    const dCard = id => `.hf-card[data-id=${id}]:not(.ghost)`

    await step('M11 the Portal shell (1.0.0): menu labelled "Chat actions", <svg> icons, a plain ⋯ button; Focus > still goes in right after Appearance, and a translated label is read from the row\u2019s own button', async () => {
      const c = await mk(); await mReady(c)
      const none = () => c.ev(() => document.querySelectorAll('[data-hf-rm-trigger]').length)
      const wipe = () => c.ev(() => { document.querySelectorAll('.host-extra').forEach(e => e.remove()); window.__t.engine.rm.teardown() })
      await mOpen(c, { portal: true }); await mTrig(c).waitFor({ timeout: 3000 })
      const r = await c.ev(() => { const t = document.querySelector('[data-hf-rm-trigger]'); return { prev: t.previousElementSibling.textContent, text: t.textContent, svgs: t.querySelectorAll(':scope > svg').length, is: t.querySelectorAll(':scope > i').length, popup: t.getAttribute('aria-haspopup'), miss: document.documentElement.getAttribute('data-hf-menu-miss') } })
      assert.deepEqual(r, { prev: 'Appearance', text: 'Focus', svgs: 2, is: 0, popup: 'menu', miss: null })
      await wipe(); await mOpen(c, { portal: true, kebab: true }); await mTrig(c).waitFor({ timeout: 3000 }) // the ⋯ button of the Portal row (no data-session-actions)
      await wipe(); await mOpen(c, { portal: true, label: 'Acciones del chat', kebabLabel: 'Acciones del chat: Chat sid1' }); await mTrig(c).waitFor({ timeout: 3000 })
      await wipe(); await mOpen(c, { portal: true, label: 'Tab actions' }); await sleep(120)
      assert.equal(await none(), 0, 'a label the row\u2019s button does not carry is not ours')
      assert.equal((await mWrites(c)).length, 0)
      await c.close()
    })

    await step('M12 without an Appearance submenu Focus > goes at the end of the identity group (before the second separator); with no anchor at all nothing is added', async () => {
      const c = await mk(); await mReady(c)
      const clear = () => c.ev(() => { document.querySelectorAll('.host-row,[data-radix-popper-content-wrapper]').forEach(e => e.remove()); window.__t.engine.rm.teardown() })
      for (const portal of [false, true]) {
        await clear(); await mOpen(c, { noAppearance: true, portal }); await mTrig(c).waitFor({ timeout: 3000 })
        const r = await c.ev(() => { const t = document.querySelector('[data-hf-rm-trigger]'); return { prev: t.previousElementSibling.textContent, next: t.nextElementSibling.getAttribute('role'), text: t.textContent, popup: t.getAttribute('aria-haspopup'), glyphs: t.querySelectorAll(':scope > i, :scope > svg').length } })
        assert.deepEqual(r, { prev: 'Copy ID', next: 'separator', text: 'Focus', popup: 'menu', glyphs: 2 })
        await mTrig(c).click(); await mPanel(c).waitFor()
        assert.deepEqual(await c.ev(() => Array.from(document.querySelectorAll('[data-hf-choice]')).map(x => x.textContent)), ['Now', 'Waiting\u2026', 'Snoozed\u2026', 'Backlog\u2026'])
      }
      await clear()
      await mOpen(c, { bare: true }); await sleep(200) // a menu with neither a submenu item nor a second separator
      assert.equal(await c.ev(() => document.querySelectorAll('[data-hf-rm-trigger]').length), 0, 'no submenu and no separators: no place for it')
      assert.equal(await c.ev(() => document.documentElement.getAttribute('data-hf-menu-miss')), 'no-anchor')
      await c.close()
    })

    await step('M13 a session menu that is left alone says why: one console.debug line and data-hf-menu-miss on <html>; unrelated menus stay silent; success and dispose clear it', async () => {
      const c = await mk(); await mReady(c)
      await c.ev(() => { window.__dbg = []; window.__dbgOrig = console.debug; console.debug = (...a) => { window.__dbg.push(a.join(' ')) } })
      const miss = () => c.ev(() => ({ attr: document.documentElement.getAttribute('data-hf-menu-miss'), lines: window.__dbg.filter(l => /hermes-focus/.test(l)).length, trig: document.querySelectorAll('[data-hf-rm-trigger]').length }))
      const fresh = async o => { await c.ev(() => { document.querySelectorAll('.host-extra').forEach(e => e.remove()); window.__t.engine.rm.teardown(); window.__t.engine.rm.clearMiss(); window.__dbg.length = 0 }); await mOpen(c, o); await sleep(150); return miss() }
      assert.deepEqual(await fresh({ label: 'Tab actions' }), { attr: 'label-mismatch', lines: 1, trig: 0 })
      assert.deepEqual(await fresh({ group: 'not json' }), { attr: 'owner-unknown', lines: 1, trig: 0 })
      await c.ev(() => { window.__t.engine.status = 'loading'; window.__hold = x => x.path === '/desktop/state' })
      assert.deepEqual(await fresh({}), { attr: null, lines: 0, trig: 0 }, 'board not loaded: silent while its read is out')
      await c.ev(() => window.__calls.filter(x => x.held).forEach(x => x.rejectWith('503: down'))); await sleep(150)
      assert.deepEqual(await miss(), { attr: 'not-ready', lines: 1, trig: 0 }, 'and the read failed')
      await c.ev(() => { window.__hold = null; window.__t.engine.status = 'ready' })
      assert.deepEqual(await fresh({ marker: false, label: 'Elsewhere' }), { attr: null, lines: 0, trig: 0 }, 'a menu that is nobody\u2019s session menu: silent')
      assert.deepEqual(await fresh({}), { attr: null, lines: 0, trig: 1 }, 'a good menu: injected, no miss')
      await c.ev(() => { window.__t.engine.rm.miss('probe') }); assert.equal((await miss()).attr, 'probe')
      await c.ev(() => window.__disposers.forEach(f => f())); assert.equal((await miss()).attr, null, 'disposal clears it')
      await c.ev(() => { console.debug = window.__dbgOrig }); await c.close()
    })

    // Regression (2026-12-16): Focus > vanished from the session menu until the plugin was reloaded. The Desktop bumps the gateway
    // activation epoch on every ensureGatewayForProfile() call (store/gateway.ts, the primary's no-op path included), the engine reset the
    // board to 'loading' on that scope change and read it again ONLY while its pane was visible, and the menu needs a loaded board. The pane
    // usually sits docked behind Sessions, so the board stayed 'loading' for good. Every other M case runs with the pane visible.
    await step('M14 Focus > survives scope changes while the Focus pane is hidden (activation epoch moved, told or not; profile round trip)', async () => {
      const c = await mk(); await mReady(c)
      const [id] = await sessionIds(1)
      assert.equal((await api('POST', '/desktop/items', { id, status: 'now' })).status, 201)
      await c.ev(() => window.__t.engine.refresh(true)); await c.until(i => !!window.__t.engine.byId(i), id)
      await c.ev(() => window.__t.engine.setVisible(false)) // docked behind Sessions: the usual case
      const reopen = async () => { await c.ev(() => { document.querySelectorAll('.host-row,.host-group,[data-radix-popper-content-wrapper]').forEach(e => e.remove()); window.__t.engine.rm.teardown(); window.__t.engine.rm.clearMiss() }); await mOpen(c, { id }); await mTrig(c).waitFor({ timeout: 3000 }); return c.ev(() => ({ miss: document.documentElement.getAttribute('data-hf-menu-miss'), n: document.querySelectorAll('[data-hf-rm-trigger]').length })) }
      // 1. the epoch moves and the engine is told (its subscription / the pane's nudge): the board reloads by itself, the row glyph data with it
      await c.ev(() => { window.__epoch.v++; window.__t.engine.syncScope() })
      await c.until(i => window.__t.engine.status === 'ready' && !!window.__t.engine.byId(i), id, 4000)
      assert.deepEqual(await reopen(), { miss: null, n: 1 }, 'after a told epoch change')
      await mTrig(c).click(); await mPanel(c).waitFor()
      assert.equal(await c.ev(() => document.querySelector('[data-hf-choice=now]').getAttribute('aria-checked')), 'true', 'the submenu knows the chat is in Now')
      // 2. the epoch moves and nobody tells the engine: the menu opening notices, loads the board and adds the item to that same menu
      await c.ev(() => { window.__epoch.v++ })
      assert.deepEqual(await reopen(), { miss: null, n: 1 }, 'after an untold epoch change')
      // 3. a profile round trip while hidden
      await c.switchProfile('B'); await c.switchProfile('A')
      await c.until(() => window.__t.engine.status === 'ready', null, 4000)
      assert.deepEqual(await reopen(), { miss: null, n: 1 }, 'after a profile round trip')
      assert.equal((await mWrites(c)).length, 0)
      await c.close()
    })

    await step('M15 a board whose read failed is read again when the session menu opens: still failing adds nothing (not-ready); back up, Focus > is added', async () => {
      const c = await mk(); await mReady(c)
      await c.ev(() => window.__t.engine.setVisible(false))
      await c.ev(() => { window.__hold = x => x.path === '/desktop/state' })
      const failHeld = () => c.ev(() => window.__calls.filter(x => x.held).forEach(x => x.rejectWith('503: backend restarting')))
      await c.ev(() => { window.__epoch.v++; window.__t.engine.syncScope() })
      await c.until(() => window.__calls.some(x => x.held), null, 4000); await failHeld()
      await c.until(() => window.__t.engine.status === 'error', null, 4000)
      // the server is still down when the menu opens: one read is tried, it fails, nothing is added and the reason is recorded
      const before = await c.ev(() => window.__calls.length)
      await mOpen(c)
      await c.until(() => window.__calls.some(x => x.held), null, 4000); await failHeld(); await sleep(200)
      assert.deepEqual(await c.ev(() => ({ n: document.querySelectorAll('[data-hf-rm-trigger]').length, miss: document.documentElement.getAttribute('data-hf-menu-miss') })), { n: 0, miss: 'not-ready' })
      assert.equal(await c.ev(b => window.__calls.slice(b).filter(x => x.path === '/desktop/state').length, before), 1, 'one read per opening, no retry loop')
      // the server is back: the next opening reads the board and adds Focus >
      await c.ev(() => { window.__hold = null; document.querySelectorAll('.host-row,[data-radix-popper-content-wrapper]').forEach(e => e.remove()); window.__t.engine.rm.teardown() })
      await mOpen(c); await mTrig(c).waitFor({ timeout: 3000 })
      assert.equal(await c.ev(() => document.documentElement.getAttribute('data-hf-menu-miss')), null)
      assert.equal(await c.ev(() => window.__t.engine.status), 'ready')
      // the 30 s tick reads a hidden board only when it is not loaded; a loaded hidden board is left alone
      const reads = () => c.ev(() => window.__calls.filter(x => x.path === '/desktop/state').length)
      let n0 = await reads(); await c.ev(() => window.__t.engine.tick()); await sleep(200)
      assert.equal(await reads(), n0, 'hidden and loaded: no read')
      await c.ev(() => { window.__t.engine.status = 'error' }); n0 = await reads(); await c.ev(() => window.__t.engine.tick())
      await c.until(() => window.__t.engine.status === 'ready', null, 4000)
      assert.equal(await reads(), n0 + 1, 'hidden and not loaded: one read, and it recovers')
      await c.close()
    })

    await step('D1 every visible card with a live chat has exactly one dot in the host\'s 14 px row lead; a deleted chat has none and keeps its lead', async () => {
      const c = await dEnv(dItems)
      const r = await c.ev(() => { const e = window.__t.engine; const o = {}; for (const id of ['a', 'b', 'w', 'gone']) { const card = document.querySelector(`.hf-card[data-id=${id}]`), lead = card.querySelector('.hf-lead'); o[id] = { slot: !!card.querySelector('[data-hf-slot]'), dots: card.querySelectorAll('[data-hf-dotw]').length, cls: lead.className, w: lead.getBoundingClientRect().width } } return { o, boxes: window.__pane.holder.children.length, sdkLead: window.__sdk.SIDEBAR_ROW_LEAD } })
      for (const id of ['a', 'b', 'w']) { assert.deepEqual([r.o[id].slot, r.o[id].dots], [true, 1], id); assert.ok(r.o[id].cls.split(' ').includes('size-3.5') && r.o[id].cls.startsWith(r.sdkLead), 'the lead carries the host\'s SIDEBAR_ROW_LEAD classes: ' + r.o[id].cls); assert.equal(Math.round(r.o[id].w), 14) }
      assert.deepEqual([r.o.gone.slot, r.o.gone.dots], [false, 0], 'deleted chat: no slot, no dot'); assert.ok(r.o.gone.cls.includes('size-3.5'), 'its lead is still there, so the title does not jump')
      assert.equal(r.boxes, 3, 'React was asked for three dots, not four')
      await inv(c); await c.close()
    })

    await step('D2 a state change repaints the dot in place: the card and the dot node are the same objects, the card was not re-rendered, its label and tooltip follow; no visible state word', async () => {
      const c = await dEnv(dItems)
      await c.ev(() => { const e = window.__t.engine, card = document.querySelector('.hf-card[data-id=a]'); card.__x = 1; card.querySelector('[data-hf-dotw]').__x = 1; window.__renders = 0; const r = e.render.bind(e); e.render = () => { window.__renders++; return r() } })
      const look = () => c.ev(() => { const card = document.querySelector('.hf-card[data-id=a]'); return { same: card.__x === 1 && card.querySelector('[data-hf-dotw]').__x === 1, renders: window.__renders, label: card.getAttribute('aria-label'), title: card.getAttribute('title'), text: card.innerText, dot: card.querySelector('[data-hf-dotw]').innerHTML } })
      assert.doesNotMatch((await look()).label, /unread|input/i, 'idle: nothing to say')
      await c.ev(() => window.__setDot('a', 'unread')); await sleep(80)
      let r = await look()
      assert.deepEqual([r.same, r.renders], [true, 0], 'unread: same card, same dot node, no engine render'); assert.match(r.dot, /bg-\(--ui-success\)/)
      assert.match(r.label, /^Chat a\. Finished \u2014 unread\. Now\. Last activity/); assert.equal(r.title.split('\n')[1], 'Finished \u2014 unread')
      await c.ev(() => window.__setDot('a', 'needs-input')); await sleep(80); r = await look()
      assert.deepEqual([r.same, r.renders], [true, 0]); assert.match(r.label, /^Chat a\. Needs your input\. Now\./); assert.match(r.dot, /bg-amber-500/)
      assert.doesNotMatch(r.text, /needs|input|finished|unread/i, 'no visible state word on the card'); assert.doesNotMatch(await c.ev(() => document.querySelector('.hf-card[data-id=a]').innerHTML.replace(/aria-label="[^"]*"|title="[^"]*"/g, '')), /Needs your input/)
      await c.ev(() => window.__setDot('a', 'idle')); await sleep(80); r = await look()
      assert.deepEqual([r.same, r.renders], [true, 0]); assert.doesNotMatch(r.label, /input|unread/i); assert.equal(r.title.split('\n').length, 2, 'no state line again (title + last activity)')
      await inv(c); await c.close()
    })

    await step('D3 collapse and expand: dots leave with their cards and come back for the cards that are shown; React never throws', async () => {
      const c = await dEnv(dItems)
      await c.ev(() => window.__setDot('b', 'unread')); await sleep(60)
      await c.page.locator('.hf-tgl[data-toggle=now]').click(); await sleep(80)
      let r = await c.ev(() => ({ inRoot: document.querySelectorAll('.hf-root [data-hf-dotw]').length, boxes: window.__pane.holder.children.length, throws: window.__pane.throws }))
      assert.deepEqual([r.inRoot, r.boxes, r.throws], [1, 1, []], 'only Waiting is open: one dot'); await inv(c, 'collapsed')
      await c.page.locator('.hf-tgl[data-toggle=now]').click(); await sleep(80)
      r = await c.ev(() => ({ inRoot: document.querySelectorAll('.hf-root [data-hf-dotw]').length, label: document.querySelector('.hf-card[data-id=b]').getAttribute('aria-label') }))
      assert.equal(r.inRoot, 3); assert.match(r.label, /Finished \u2014 unread/, 'the rebuilt dot still reads the host\'s state'); await inv(c, 'expanded')
      for (let i = 0; i < 4; i++) { await c.page.locator('.hf-tgl[data-toggle=waiting]').click(); await c.page.locator('.hf-tgl[data-toggle=now]').click() }
      await sleep(100); await inv(c, 'toggled repeatedly'); await c.close()
    })

    await step('D4 drag: the card shows the grabber and keeps its live dot, the drag copy carries no dot, cancel restores, and a committed move keeps one dot on the moved card', async () => {
      const c = await dEnv(dItems, { hold: '(x) => x.method !== "GET"' })
      await c.ev(() => { window.__setDot('a', 'unread'); document.querySelector('.hf-card[data-id=a] [data-hf-dotw]').__x = 1 }); await sleep(60)
      await dragOver(c, 'a', '.hf-sec[data-sec=waiting] .hf-sech'); await sleep(250)
      let r = await c.ev(() => { const cl = document.querySelector('.hf-clone'), src = document.querySelector('.hf-card[data-id=a]:not(.ghost)'), w = src.querySelector('[data-hf-dotw]'); return { clone: !!cl, cloneDots: cl.querySelectorAll('[data-hf-dotw],[data-hf-slot]').length, cloneGrip: !!cl.querySelector('.hf-gb'), drag: src.classList.contains('is-drag'), live: !!w && w.__x === 1 && src.querySelector('[data-hf-slot]').contains(w), dwOp: getComputedStyle(w).opacity, gbOp: getComputedStyle(src.querySelector('.hf-gb')).opacity, all: document.querySelectorAll('[data-hf-dotw]').length } })
      assert.deepEqual([r.clone, r.cloneDots, r.cloneGrip, r.drag, r.live, r.dwOp, r.gbOp], [true, 0, true, true, true, '0', '0.85'], JSON.stringify(r)); assert.equal(r.all, 3, 'no copy of the live dot exists anywhere')
      await c.page.keyboard.press('Escape'); await c.page.mouse.up(); await sleep(150)
      r = await c.ev(() => { const src = document.querySelector('.hf-card[data-id=a]:not(.ghost)'), w = src.querySelector('[data-hf-dotw]'); return { clones: document.querySelectorAll('.hf-clone').length, drag: src.classList.contains('is-drag'), live: !!w && w.__x === 1 } })
      assert.deepEqual([r.clones, r.drag, r.live], [0, false, true], 'cancel: back to normal, same dot'); await inv(c, 'after cancel')
      await dragOver(c, 'a', '.hf-sec[data-sec=waiting] .hf-sech'); await c.page.mouse.up()
      await c.page.getByRole('dialog', { name: 'Waiting note' }).waitFor({ timeout: 4000 }); await inv(c, 'prompt open (ghost shown, source dimmed)')
      await c.page.keyboard.type('Sam'); await c.page.keyboard.press('Enter'); await sleep(200)
      r = await c.ev(() => { const m = document.querySelector('.hf-sec[data-sec=waiting] .hf-card[data-id=a]'); return { in: !!m, dot: !!m && m.querySelectorAll('[data-hf-dotw]').length, label: m && m.getAttribute('aria-label') } })
      assert.deepEqual([r.in, r.dot], [true, 1]); assert.match(r.label, /Finished \u2014 unread\. Waiting on Sam/); await inv(c, 'after the move'); await c.close()
    })

    await step('D5 removing a card removes its dot, Undo brings the card and a dot back; a full re-render keeps the very same dot nodes and asks React for nothing', async () => {
      const c = await mk({ pane: true }); await mReady(c)
      const [id, id2, id3] = await sessionIds(3); for (const x of [id, id2, id3]) assert.equal((await api('POST', '/desktop/items', { id: x })).status, 201)
      await c.ev(() => window.__t.engine.refresh(true)); await c.until(i => window.__t.engine.byId(i), id3)
      await c.ev(x => { window.__setDot(x, 'unread'); const e = window.__t.engine; for (const k of Object.keys(e.ui.open)) e.ui.open[k] = true; e.render() }, id); await sleep(80); await inv(c, 'seeded')
      await c.ev(x => { document.querySelector(`.hf-card[data-id="${x}"] [data-hf-dotw]`).__x = 7; window.__c0 = window.__pane.commits }, id)
      await spyWipes(c)
      await c.ev(() => { const e = window.__t.engine; for (let i = 0; i < 3; i++) e.render(); e.setFocused('zzz'); e.setFocused(null) }); await sleep(80); await noDotsAtWipe(c)
      const re = await c.ev(x => ({ same: document.querySelector(`.hf-card[data-id="${x}"] [data-hf-dotw]`).__x === 7, commits: window.__pane.commits - window.__c0, cardNew: document.querySelector(`.hf-card[data-id="${x}"]`).__x === undefined }), id)
      assert.deepEqual(re, { same: true, commits: 0, cardNew: true }, 'five re-renders: same dot object, React never asked to do anything'); await inv(c, 'after re-renders')
      await c.ev(x => window.__t.engine.markDone(x), id); await sleep(150)
      assert.equal(await c.ev(x => document.querySelectorAll(`.hf-card[data-id="${x}"], [data-hf-dotw="${x}"]`).length, id), 0, 'card and dot are gone'); await inv(c, 'after removal')
      await c.until(() => window.__notes.some(n => /Removed from Focus/.test(n.message) && n.action && n.action.label === 'Undo'), null, 4000)
      await c.lastNoteAction(); await waitState(st => st.items[id]); await c.until(x => document.querySelector(`.hf-card[data-id="${x}"] [data-hf-dotw]`), id, 4000)
      assert.match(await c.ev(x => document.querySelector(`.hf-card[data-id="${x}"]`).getAttribute('aria-label'), id), /Finished \u2014 unread/, 'the restored card shows the state again')
      await inv(c, 'after Undo'); await c.close()
    })

    await step('D6 a scope change rebuilds every dot for the new scope (new nodes, none left behind in the old cards)', async () => {
      const c = await dEnv(dItems)
      await c.ev(() => { document.querySelectorAll('[data-hf-dotw]').forEach(w => { w.__old = 1 }); window.__oldCards = Array.from(document.querySelectorAll('.hf-card')) })
      await c.switchProfile('B'); await sleep(150); await inv(c, 'after the switch')
      assert.equal(await c.ev(() => document.querySelectorAll('[data-hf-dotw]').length), 0, 'the new scope has no cards, so no dots')
      await c.ev(() => window.__t.engine.applyState(window.__state(60, [window.__mkItem('a'), window.__mkItem('b')]))); await sleep(120)
      const r = await c.ev(() => ({ n: document.querySelectorAll('.hf-root [data-hf-dotw]').length, olds: Array.from(document.querySelectorAll('[data-hf-dotw]')).filter(w => w.__old).length, staleCards: window.__oldCards.filter(cd => cd.isConnected).length, made: window.__pane.made }))
      assert.deepEqual([r.n, r.olds, r.staleCards], [2, 0, 0], JSON.stringify(r)); assert.equal(r.made, 5, '3 dots in A + 2 new ones in B'); await inv(c, 'new scope'); await c.close()
    })

    await step('D7 disposal parks every dot, drops the subscriptions and leaves nothing running; a late repaint is harmless', async () => {
      const c = await dEnv(dItems)
      await c.ev(() => { window.__e0 = window.__t.engine; window.__disposers.forEach(f => f()) }); await sleep(100)
      const r = await c.ev(() => { const e = window.__e0; return { engineNull: window.__t.engine === null, inRoot: document.querySelectorAll('.hf-root [data-hf-dotw]').length, subs: e.dotSubs.size, parked: Array.from(window.__pane.holder.children).filter(b => b.querySelector('[data-hf-dotw]')).length } })
      assert.deepEqual(r, { engineNull: true, inRoot: 0, subs: 0, parked: 3 }, JSON.stringify(r))
      await c.ev(() => { window.__setDot('a', 'unread'); window.__e0.adoptDots(); window.__e0.render() }); await sleep(60)
      assert.equal(await c.ev(() => document.querySelectorAll('.hf-root [data-hf-dotw]').length), 0); assert.deepEqual(await c.ev(() => window.__pane.throws), []); await c.close()
    })

    await step('D8 many random operations (toggle, re-render, state changes, add/remove, deleted chats, prompts): React-side calls never throw and the invariants hold after each', async () => {
      const c = await dEnv([['a'], ['b'], ['c'], ['d'], ['e'], ['f']]); await spyWipes(c)
      const bad = await c.ev(async () => {
        let seed = 12345; const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n }
        const e = window.__t.engine, ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], sts = ['now', 'waiting', 'snoozed', 'backlog'], dots = Object.keys(window.__DOTS); let rev = 100, last = ''
        for (let i = 0; i < 90; i++) {
          const k = rnd(7); last = i + ':' + k
          if (k === 0) { const s = sts[rnd(4)]; e.ui.open[s] = !e.ui.open[s]; e.render() }
          else if (k === 1) { e.render() }
          else if (k === 2) e.applyState(window.__state(++rev, ids.filter(() => rnd(3) > 0).map(id => window.__mkItem(id, { status: sts[rnd(4)], note: 'n', until: Date.now() + 99999, exists: rnd(5) > 0 }))))
          else if (k === 3) window.__setDot(ids[rnd(8)], dots[rnd(dots.length)])
          else if (k === 4) { if (e.items.length) { const it = e.items[rnd(e.items.length)]; e.items = e.items.filter(x => x !== it); e.emit(); e.render() } }
          else if (k === 5) { const id = ids[rnd(8)]; if (!e.by(id)) { e.items.push(window.__mkItem(id)); e.emit(); e.render() } }
          else { const it = e.items.find(x => x.exists); if (it) { e.openPrompt(it.id, sts[1 + rnd(3)], 'move'); e.cancelPrompt() } }
          await new Promise(r => setTimeout(r, 4))
          const b = window.__inv(); if (b.length) return last + ' :: ' + b.join(' ; ')
        }
        return ''
      })
      assert.equal(bad, '', bad); await noDotsAtWipe(c); await c.close()
    })

    await step('D9 pointer hover swaps the dot for the grabber; keyboard focus keeps the dot; touch mode never swaps', async () => {
      const c = await dEnv([['a'], ['b']])
      await c.ev(() => window.__setDot('a', 'needs-input')); await sleep(60)
      const op = () => c.ev(() => { const card = document.querySelector('.hf-card[data-id=a]'); return [getComputedStyle(card.querySelector('.hf-dw')).opacity, getComputedStyle(card.querySelector('.hf-gb')).opacity] })
      await c.page.mouse.move(650, 760); await sleep(250); assert.deepEqual(await op(), ['1', '0'], 'pointer away: dot')
      await c.page.locator(dCard('a') + ' .hf-ct').hover(); await sleep(300); assert.deepEqual(await op(), ['0', '0.85'], 'pointer over the card: grabber')
      await c.page.mouse.move(650, 760); await c.ev(() => document.querySelector('.hf-card[data-id=a]').focus()); await sleep(300)
      assert.deepEqual(await op(), ['1', '0'], 'keyboard focus on the card keeps the dot')
      await c.page.keyboard.press('Tab'); assert.ok(await c.ev(() => document.activeElement.matches('[data-more]')), 'focus moved to the more button'); await sleep(250)
      assert.deepEqual(await op(), ['1', '0'], 'focus inside the card keeps the dot')
      await c.ev(() => { const e = window.__t.engine; e.touchy = true; e.render() }); await c.page.locator(dCard('a') + ' .hf-ct').hover(); await sleep(300)
      assert.deepEqual(await op(), ['1', '0.7'], 'touch mode: dot and a faint grabber together'); await c.close()
    })

    await step('D10 geometry: the status icon\'s left edge equals the title\'s (normal and touch), 4 px before its text, which hangs under itself; the title sits 32 px into the card in both modes', async () => {
      const c = await dEnv([['n1', { returned_at: Date.now() - 600000 }], ['w1', { status: 'waiting', note: 'Feedback from the finance team on the revised forecast and the variance notes' }], ['s1', { status: 'snoozed', until: Date.now() + 99999999 }], ['b1', { status: 'backlog', note: 'After the budget draft is reviewed by the whole team', review_day: '2026-12-08' }], ['b2', { status: 'backlog', note: 'plain' }], ['x1', { status: 'waiting', note: 'x', exists: false }]])
      const measure = () => c.ev(() => Array.from(document.querySelectorAll('.hf-card:not(.ghost)')).map(card => { const q = x => card.querySelector(x), r = el => el && el.getBoundingClientRect(), t = r(q('.hf-ct')), svg = q('.hf-st svg') && getComputedStyle(q('.hf-st svg')).display !== 'none' ? r(q('.hf-st svg')) : null, sp = r(q('.hf-st > span')), cr = card.getBoundingClientRect(); return { id: card.dataset.id, title: t.left - cr.left, lead: r(q('.hf-lead')).width, icon: svg ? svg.left - t.left : null, gap: svg && sp ? sp.left - svg.right : null, spH: sp ? sp.height : 0, spR: sp ? sp.right <= cr.right : true } }))
      for (const touch of [false, true]) {
        if (touch) await c.ev(() => { const e = window.__t.engine; e.touchy = true; e.render() })
        const m = await measure(), tag = touch ? 'touch' : 'normal'
        assert.equal(m.length, 6)
        for (const x of m) {
          assert.ok(Math.abs(x.title - 32) < 0.6, `${tag} ${x.id} title offset ${x.title}`); assert.ok(Math.abs(x.lead - (touch ? 28 : 14)) < 0.6, `${tag} lead ${x.lead}`)
          if (x.id !== 'x1') { assert.ok(Math.abs(x.icon) < 0.6, `${tag} ${x.id} icon left minus title left = ${x.icon}`); assert.ok(Math.abs(x.gap - 4) < 0.6, `${tag} ${x.id} icon-to-text gap ${x.gap}`); assert.ok(x.spR) } else assert.equal(x.icon, null, 'the deleted card has no icon')
        }
        const w = m.find(x => x.id === 'w1'); assert.ok(w.spH > 20, `${tag}: the long note wraps onto a second line inside its own column (${w.spH})`)
      }
      await c.close()
    })

    await step('D11 the pane component hands React exactly one real SessionStatusDot per drawn card, keyed by stored id and scope; a Desktop without the dot gets cards without one', async () => {
      const src = PLUGIN_BYTES.toString('utf8')
      assert.ok(src.includes('SDK.SessionStatusDot'), 'the plugin renders the SDK component')
      assert.doesNotMatch(src.slice(src.indexOf('// ============================================================================ helpers')), /size-1\.5 rounded|bg-amber-500|bg-\(--ui-success\)|border-\(--ui-text/, 'the plugin does not draw a status circle of its own')
      const c = await mk({ descJsx: true }); await c.until(() => window.__t.engine.status === 'ready')
      await c.ev(() => { window.__hooks.useSyncExternalStore = (sub, get) => get(); const e = window.__t.engine; e.applyState(window.__state(50, [window.__mkItem('a'), window.__mkItem('w', { status: 'waiting', note: 'x' }), window.__mkItem('gone', { exists: false })])); for (const k of Object.keys(e.ui.open)) e.ui.open[k] = true; e.render() })
      const r = await c.ev(() => { const pane = window.__registered.find(x => x.id === 'pane').render(), out = pane.t(pane.p), kids = out.p.children, holder = kids[1], boxes = holder.p.children; return { frag: out.t, root: kids[0].p.className, hidden: holder.p.hidden, gen: window.__t.engine.gen, boxes: boxes.map(b => { const dw = b.p.children, dot = dw.p.children; return { id: b.p['data-hf-dotbox'], key: b.k, dwId: dw.p['data-hf-dotw'], sdk: dot.t === window.__sdk.SessionStatusDot, prop: dot.p.storedSessionId, only: Object.keys(dot.p).join() } }) } })
      assert.equal(r.frag, 'FRAGMENT'); assert.equal(r.root, 'hf-root'); assert.equal(r.hidden, true); assert.equal(r.boxes.length, 2, 'the deleted chat gets none')
      assert.deepEqual(r.boxes.map(b => [b.id, b.dwId, b.prop, b.sdk, b.only, b.key]), [['a', 'a', 'a', true, 'storedSessionId', r.gen + ':a'], ['w', 'w', 'w', true, 'storedSessionId', r.gen + ':w']])
      await c.close()
      const n = await mk({ noDot: true }); await n.until(() => window.__t.engine.status === 'ready')
      await n.ev(() => { const e = window.__t.engine; e.applyState(window.__state(50, [window.__mkItem('a')])); e.render() })
      const q = await n.ev(() => ({ slots: document.querySelectorAll('[data-hf-slot]').length, lead: document.querySelectorAll('.hf-card .hf-lead').length, key: window.__t.engine.dotKey.slice(window.__t.engine.dotKey.indexOf('\u0002') + 1) }))
      assert.deepEqual(q, { slots: 0, lead: 1, key: '' }); await n.close()
    })

    await step('D12 the plugin\'s own card markup: no hand-made dot, grabber inside the lead, lead is not aria-hidden (the dot speaks), the clone and the ghost never carry a live dot', async () => {
      const c = await dEnv(dItems)
      await c.ev(() => window.__setDot('a', 'unread')); await sleep(60)
      const r = await c.ev(() => { const card = document.querySelector('.hf-card[data-id=a]'), lead = card.querySelector('.hf-lead'); return { grabInLead: !!lead.querySelector('.hf-gb[aria-hidden=true]'), leadHidden: lead.getAttribute('aria-hidden'), dotInLead: !!lead.querySelector('[data-hf-dotw] [role=status]'), stray: card.querySelectorAll('.hf-lead > span:not(.hf-gb):not(.hf-dw)').length } })
      assert.deepEqual(r, { grabInLead: true, leadHidden: null, dotInLead: true, stray: 0 })
      await c.ev(() => { const e = window.__t.engine; e.openPrompt('b', 'waiting', 'move') }); await c.page.getByRole('dialog', { name: 'Waiting note' }).waitFor()
      const g = await c.ev(() => { const gh = document.querySelector('.hf-card.ghost'); return { dots: gh.querySelectorAll('[data-hf-dotw],[data-hf-slot]').length, lead: !!gh.querySelector('.hf-lead'), all: document.querySelectorAll('[data-hf-dotw]').length } })
      assert.deepEqual(g, { dots: 0, lead: true, all: 3 }, 'the ghost has an empty lead; the three live dots are untouched'); await inv(c, 'with the ghost shown'); await c.close()
    })


    // ============================================================ P: Desktop 1.0.0 Portal rail row
    // Portal (<html data-shell="portal">) draws no tab strip for the zone Sessions sits in, so the Focus tab cannot be picked there: the plugin adds a rail row + route that front the pane.
    const rail = c => c.ev(() => ({ nav: window.__registered.filter(x => x.area === 'sidebar.nav').map(x => ({ id: x.id, ...x.data })), page: window.__registered.filter(x => x.area === 'routes').map(x => ({ id: x.id, path: x.data.path, hasRender: typeof x.render === 'function' })), pane: window.__registered.filter(x => x.area === 'panes').length, palette: window.__registered.filter(x => x.area === 'palette').length }))
    await step('P1 portal: one "Focus" rail row (codicon target, /hermes-focus) and its route are registered; the route fronts the Focus pane and returns to the chat view', async () => {
      const c = await mk({ shell: 'portal', descJsx: true }); await c.until(() => window.__t.engine.status === 'ready')
      assert.deepEqual(await rail(c), { nav: [{ id: 'rail-nav', path: '/hermes-focus', label: 'Focus', codicon: 'target' }], page: [{ id: 'rail-page', path: '/hermes-focus', hasRender: true }], pane: 1, palette: 2 })
      const r = await c.ev(() => {
        window.__hooks.useEffect = f => { f() }
        const page = window.__registered.find(x => x.area === 'routes'), el = page.render()
        const before = [window.__revealed.length, window.__navigated.length]
        const out = el.t(el.p) // the route component, run by hand: the effect fronts the pane
        return { out, before, revealed: window.__revealed.slice(), navigated: window.__navigated.slice() }
      })
      assert.equal(r.out, null); assert.deepEqual(r.before, [0, 0]); assert.deepEqual(r.revealed, ['hermes-focus:pane']); assert.deepEqual(r.navigated, ['/'])
      await c.close()
    })
    await step('P2 classic (and a Desktop without data-shell): no rail row, no route; the Focus tab registration is unchanged', async () => {
      for (const shell of ['classic', null]) {
        const c = await mk(shell ? { shell } : {}); await c.until(() => window.__t.engine.status === 'ready')
        assert.deepEqual(await rail(c), { nav: [], page: [], pane: 1, palette: 2 }, 'shell ' + shell); await c.close()
      }
    })
    await step('P3 flipping shells at runtime adds and removes the rail row and route (MutationObserver on <html data-shell>), never twice; disposal removes them and stops the observer', async () => {
      const c = await mk({ shell: 'classic' }); await c.until(() => window.__t.engine.status === 'ready')
      const flip = async v => { await c.ev(v => { if (v) document.documentElement.dataset.shell = v; else delete document.documentElement.dataset.shell }, v); await sleep(60); const r = await rail(c); return r.nav.length + '/' + r.page.length }
      assert.equal(await flip('portal'), '1/1'); assert.equal(await flip('portal'), '1/1'); assert.equal(await flip('classic'), '0/0')
      assert.equal(await flip('portal'), '1/1'); assert.equal(await flip(null), '0/0'); assert.equal(await flip('portal'), '1/1')
      await c.ev(() => window.__disposers.forEach(f => f())); await sleep(60)
      assert.deepEqual((await rail(c)).nav, [], 'disposal removed the row'); assert.deepEqual((await rail(c)).page, [])
      assert.equal(await flip('classic'), '0/0'); assert.equal(await flip('portal'), '0/0', 'after disposal the observer is gone: a flip does not bring the row back')
      await c.close()
    })
    await step('P4 portal on a Desktop that cannot front a pane (no host.revealPane) gets no dead rail row', async () => {
      const c = await mk({ shell: 'portal', noReveal: true }); await c.until(() => window.__t.engine.status === 'ready')
      assert.deepEqual(await rail(c), { nav: [], page: [], pane: 1, palette: 2 }); await c.close()
    })

    // ============================================================ package guard
    await step('no page error was raised in any test page', async () => { assert.deepEqual(ALL_ERRORS, []) })
  } catch (e) { console.log('FATAL', e && e.stack || e) }
  await browser.close(); be.proc.kill()
  const pass = results.filter(r => r.pass).length
  console.log(`SUMMARY renderer: ${pass}/${results.length} cases passed (expected ${EXPECTED})`)
  process.exitCode = results.length === EXPECTED && pass === EXPECTED ? 0 : 1
})()
