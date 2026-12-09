// Artifacts sidebar row + sidebar preferences: registration contract, prefs arbitration, switches, palette, Space navigation.
const fs = require('fs'), assert = require('assert'), vm = require('vm'), path = require('path')
let code = fs.readFileSync(path.join(__dirname, '../../desktop/plugin.js'), 'utf8')
code = code.replace(/^import .*$/gm, '').replace('export default {', 'globalThis.plugin = {')

const fixtures = () => ({
  '/desktop/deliverables': {deliverables: [{id: 'd-a1', title: 'A page', page_count: 1, cover_id: 'a1', pages: [{id: 'a1', title: 'A page', is_cover: true}], pinned: false, updated_at: '2026-06-01T00:00:00Z'}]},
  '/desktop/spaces': {spaces: [{id: 'ops', title: 'Ops space', status: 'warn', status_call: 'One thing'}], hub_url: 'https://example.test/hub'}
})
// Registry double: ctx.register(c) stores c under its area and returns a disposer, like the real registry (same id replaces).
function load({prefsArea = true, stored, decisions = {}, withSwitch = false, shell} = {}) {
  const live = new Map(), history = [], navigated = [], storage = {}
  // <html>: data-shell + MutationObserver double (setShell mutates the attribute and fires the observer like the browser would).
  const html = {classList: {contains: () => false}, dataset: shell === undefined ? {} : {shell}}, observers = [], disposers = []
  class MutationObserver { constructor(fn) { this.fn = fn; this.opts = null; this.live = true; observers.push(this) } observe(el, opts) { this.el = el; this.opts = opts } disconnect() { this.live = false } }
  if (stored !== undefined) storage.navPrefs = stored
  const slots = []; let idx = 0, hash = ''
  const make = (type, props) => ({type, props: props || {}})
  const Switch = Symbol('Switch')
  const sdkNs = {...(prefsArea ? {SIDEBAR_NAV_PREFS_AREA: 'sidebarNav.prefs'} : {}), ...(withSwitch ? {Switch} : {})}
  const sb = {
    sdk: sdkNs,
    host: {state: {profile: 'default'}, navigate: p => { navigated.push(p); hash = '#' + p }, pluginDecisions: {get: () => decisions}},
    ROUTES_AREA: 'routes', SIDEBAR_NAV_AREA: 'sidebar.nav', PALETTE_AREA: 'palette', Button: Symbol('Button'), EmptyState: Symbol('EmptyState'), SandboxedFrame: Symbol('SandboxedFrame'),
    useQuery: o => (o.enabled === false ? {} : {data: o.queryFn()}), useGatewayActivationEpoch: () => 0, useValue: x => x, useEffect() {},
    useState(init) { const i = idx++; if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init; return [slots[i], v => { slots[i] = v }] },
    ...Object.fromEntries(['Badge','Codicon','ConfirmDialog','Dialog','DialogContent','DialogDescription','DialogFooter','DialogHeader','DialogTitle','DropdownMenu','DropdownMenuContent','DropdownMenuItem','DropdownMenuSeparator','DropdownMenuTrigger','Input','SearchField','SegmentedControl','Tabs','TabsList','TabsTrigger'].map(n => [n, Symbol(n)])), useQueryClient: () => ({invalidateQueries() {}}),
    jsx: make, jsxs: make,
    window: {location: {get hash() { return hash }, set hash(v) { hash = v }}, addEventListener() {}, removeEventListener() {}}, document: {documentElement: html}, MutationObserver,
    URLSearchParams, encodeURIComponent, console
  }
  vm.runInNewContext(code, sb)
  const timers = []
  const ctx = {
    register(c) { live.set(c.area + '/' + c.id, c); history.push(c); return () => { if (live.get(c.area + '/' + c.id) === c) live.delete(c.area + '/' + c.id) } },
    rest: p => { const f = fixtures(); if (!(p in f)) throw Error('unexpected ' + p); return f[p] },
    os: {openExternal() {}}, storage: {get: (k, d) => (k in storage ? storage[k] : d), set: (k, v) => { storage[k] = JSON.parse(JSON.stringify(v)) }},
    setTimeout: (fn, ms) => { timers.push(fn); return () => {} },
    onDispose: fn => { disposers.push(fn) }
  }
  sb.plugin.register(ctx)
  const home = () => { idx = 0; return expand(live.get('routes/page').render()) }
  const setShell = v => { if (v === undefined) delete html.dataset.shell; else html.dataset.shell = v; observers.filter(o => o.live).forEach(o => o.fn([{attributeName: 'data-shell'}])) }
  return {live, history, navigated, storage, home, timers, Switch, setHash: v => { hash = v }, plugin: sb.plugin, setShell, observers, disposers, html}
}
function expand(n) { if (n == null || n === false || typeof n !== 'object') return n; if (Array.isArray(n)) return n.map(expand); if (typeof n.type === 'function') return expand(n.type(n.props)); return {...n, props: {...n.props, children: expand(n.props.children)}} }
function all(n) { if (!n || typeof n !== 'object') return []; if (Array.isArray(n)) return n.flatMap(all); return [n, ...all(n.props?.children)] }
function text(n) { if (n == null || n === false) return ''; if (typeof n !== 'object') return String(n); if (Array.isArray(n)) return n.map(text).join(''); return text(n.props?.children) }
const prefs = h => h.live.get('sidebarNav.prefs/prefs')
const checkboxes = t => all(t).filter(n => n.type === 'input' && n.props.type === 'checkbox')
const box = (t, label) => checkboxes(t).find(n => n.props['aria-label'] === label)

// --- registration contract: one nav row, no pane ---
let h = load()
const all_ = [...h.live.values()]
assert(!all_.some(c => c.area === 'panes'), 'no PANES_AREA registration (no ARTIFACTS tab)')
assert(!h.history.some(c => c.area === 'panes'))
const navs = all_.filter(c => c.area === 'sidebar.nav')
assert.equal(navs.length, 1, 'exactly one sidebar row')
assert.deepStrictEqual({...navs[0].data}, {path: '/artifact-hub', label: 'Artifact Hub', codicon: 'library'}, 'no data-shell (classic / older desktop): Artifact Hub')
assert.equal(navs[0].id, 'nav')
assert.equal(h.plugin.id, 'artifact-hub')

// --- route must not collide with any core route ---
const route = all_.find(c => c.area === 'routes').data.path
assert.equal(route, '/artifact-hub'); assert.equal(navs[0].data.path, route)
assert(/^\/[a-z0-9-]+$/.test(route), 'one segment, no params')
const CORE = ['/', '/settings', '/command-center', '/session-import', '/capabilities', '/messaging', '/webhooks', '/artifacts', '/cron', '/inbox', '/profiles', '/agents', '/starmap']
const routesTs = process.env.HERMES_ROUTES_TS || path.join(require('os').homedir(), '.hermes/hermes-agent/apps/desktop/src/app/routes.ts')
let live = []
if (fs.existsSync(routesTs)) {
  live = [...fs.readFileSync(routesTs, 'utf8').matchAll(/export const \w+_ROUTE = '([^']*)'/g)].map(m => m[1])
  assert(live.includes('/artifacts'), 'sanity: parsed core routes from ' + routesTs)
} else console.log('note: routes.ts not found, checked the built-in list only')
for (const core of new Set([...CORE, ...live])) assert.notEqual(route, core, `route collides with core route ${core}`)

// --- codicon must exist in the app's codicon font ---
const codiconCss = process.env.HERMES_CODICON_CSS || (() => { try { return require('child_process').execSync("find " + path.join(require('os').homedir(), '.hermes/hermes-agent') + " -name codicon.css -path '*codicons*' 2>/dev/null | head -1").toString().trim() } catch { return '' } })()
if (codiconCss && fs.existsSync(codiconCss)) assert(fs.readFileSync(codiconCss, 'utf8').includes('.codicon-library:before'), 'codicon "library" exists')
else console.log('note: codicon.css not found, icon existence not checked')

// --- label per shell: Portal 'Artifacts' (core row is 'Library' there), classic 'Artifact Hub' (core row is 'Artifacts') ---
{
  const nav = x => x.live.get('sidebar.nav/nav'), open = x => x.live.get('palette/open')
  for (const [shell, label] of [['portal', 'Artifacts'], ['classic', 'Artifact Hub'], [undefined, 'Artifact Hub'], ['whatever', 'Artifact Hub']]) {
    const s = load({shell})
    assert.equal(nav(s).data.label, label, `shell ${shell}: nav label`)
    assert.equal(open(s).data.label, 'Open ' + label, `shell ${shell}: palette label follows`)
    assert.equal([...s.live.values()].filter(c => c.area === 'sidebar.nav').length, 1, 'exactly one nav row')
    assert.equal([...s.live.values()].filter(c => c.area === 'palette' && c.id === 'open').length, 1)
    assert(open(s).data.keywords.includes('library') && open(s).data.keywords.includes('artifact hub') && open(s).data.keywords.includes('artifacts'), 'library stays a search keyword')
    assert(![...s.live.values()].some(c => /library/i.test(String(c.data?.label || ''))), 'no user-visible label says Library')
    assert.equal(nav(s).data.path, '/artifact-hub')
    open(s).data.run(); assert.equal(s.navigated.at(-1), '/artifact-hub')
    assert.equal(s.observers.length, 1); assert.equal(JSON.stringify(s.observers[0].opts), JSON.stringify({attributes: true, attributeFilter: ['data-shell']})); assert.equal(s.observers[0].el, s.html)
  }
  // flipping shells re-registers both rows (same ids, never duplicates), in both directions
  const s = load({shell: 'portal'}); const old = nav(s)
  s.setShell('classic')
  assert.notStrictEqual(nav(s), old); assert.equal(nav(s).data.label, 'Artifact Hub'); assert.equal(open(s).data.label, 'Open Artifact Hub')
  assert.equal([...s.live.values()].filter(c => c.area === 'sidebar.nav').length, 1, 'still one row after flip')
  s.setShell('portal'); assert.equal(nav(s).data.label, 'Artifacts'); assert.equal(open(s).data.label, 'Open Artifacts')
  assert.equal([...s.live.values()].filter(c => c.area === 'palette' && c.id === 'open').length, 1)
  const n = s.history.length; s.setShell('portal'); assert.equal(s.history.length, n, 'same label: no churn')
  // prefs contribution is untouched by a flip (nav row id is the same, so hide/order still apply)
  assert.deepStrictEqual([...prefs(s).data.order], ['new-session', 'capabilities', 'messaging', 'artifact-hub:nav'])
  // dispose: observer disconnected, rows removed
  assert.equal(s.disposers.length, 1); s.disposers[0]()
  assert(!s.observers[0].live, 'observer disconnected on dispose'); assert(!nav(s) && !open(s), 'rows removed on dispose')
  s.setShell('classic'); assert(!nav(s), 'no re-registration after dispose')
}

// --- prefs: default hides exactly the two rows; Artifacts right after messaging ---
const p0 = prefs(h)
assert(p0, 'one SIDEBAR_NAV_PREFS_AREA contribution')
assert.equal(h.history.filter(c => c.area === 'sidebarNav.prefs').length, 1)
assert.deepStrictEqual([...p0.data.hide].sort(), ['hermes-spaces:nav', 'mac-checker:nav'])
assert.equal(p0.data.order.indexOf('artifact-hub:nav'), p0.data.order.indexOf('messaging') + 1, 'Artifacts sits right after messaging')
assert.deepStrictEqual([...p0.data.order], ['new-session', 'capabilities', 'messaging', 'artifact-hub:nav'])
assert(!p0.data.hide.includes('capabilities') && !p0.data.hide.includes('artifact-hub:nav'), 'never hides Plugins or Artifacts itself')

// --- palette: Artifacts, plus Mac checker (Spaces already registers its own) ---
const pal = [...h.live.values()].filter(c => c.area === 'palette').map(c => c.data)
const lib = pal.find(d => d.id === 'artifact-hub.open')
assert.equal(lib.label, 'Open Artifact Hub')
assert(![...h.live.values()].some(c => /library/i.test(String(c.data?.label || ''))), 'no user-visible label says Library (only the search keyword remains)')
for (const k of ['library', 'artifacts', 'spaces', 'desk', 'pages', 'decks']) assert(lib.keywords.includes(k), 'keyword ' + k)
lib.run(); assert.equal(h.navigated.at(-1), '/artifact-hub')
const mac = pal.find(d => d.label === 'Open Mac checker'); assert(mac, 'palette entry for the hidden Mac checker row')
mac.run(); assert.equal(h.navigated.at(-1), '/mac-checker')
assert(!pal.some(d => d.label === 'Open Spaces'), 'hermes-spaces owns Open Spaces; no duplicate')
assert.equal(h.live.get('palette/open-mac-checker').when(), true)
assert.equal(load({decisions: {'mac-checker': false}}).live.get('palette/open-mac-checker').when(), false, 'palette entry follows the plugin switch')

// --- Sidebar section: two switches, defaults off, toggling re-contributes without that id ---
let t = h.home()
assert(text(t).includes('Sidebar'))
assert(box(t, 'Show Spaces in sidebar') && box(t, 'Show Mac checker in sidebar'), 'two switches')
assert.equal(checkboxes(t).length, 2)
assert.equal(box(t, 'Show Spaces in sidebar').props.checked, false); assert.equal(box(t, 'Show Mac checker in sidebar').props.checked, false)
const before = prefs(h)
box(t, 'Show Spaces in sidebar').props.onChange({target: {checked: true}})
assert.notStrictEqual(prefs(h), before, 'contribution replaced (dispose + re-contribute)')
assert.equal(h.history.filter(c => c.area === 'sidebarNav.prefs').length, 2)
assert.equal([...h.live.values()].filter(c => c.area === 'sidebarNav.prefs').length, 1, 'old contribution disposed, exactly one live')
assert.deepStrictEqual([...prefs(h).data.hide], ['mac-checker:nav'], 'Spaces no longer hidden')
assert.deepStrictEqual({...h.storage.navPrefs}, {showSpaces: true, showMacChecker: false}, 'persisted in ctx.storage navPrefs')
assert.equal(box(h.home(), 'Show Spaces in sidebar').props.checked, true)
box(h.home(), 'Show Mac checker in sidebar').props.onChange({target: {checked: true}})
assert.deepStrictEqual([...prefs(h).data.hide], [])
assert.deepStrictEqual([...prefs(h).data.order], ['new-session', 'capabilities', 'messaging', 'artifact-hub:nav'])
box(h.home(), 'Show Spaces in sidebar').props.onChange({target: {checked: false}})
assert.deepStrictEqual([...prefs(h).data.hide], ['hermes-spaces:nav'])

// --- saved choice is honoured on the next register; garbage falls back to defaults ---
h = load({stored: {showSpaces: true, showMacChecker: false}})
assert.deepStrictEqual([...prefs(h).data.hide], ['mac-checker:nav'])
for (const bad of ['x', 5, null, {showSpaces: 'yes'}]) assert.deepStrictEqual([...prefs(load({stored: bad})).data.hide].sort(), ['hermes-spaces:nav', 'mac-checker:nav'])

// --- older desktop without SIDEBAR_NAV_PREFS_AREA: no prefs contribution, no crash, Artifacts row still there ---
h = load({prefsArea: false})
assert(!prefs(h) && ![...h.live.values()].some(c => c.area === 'sidebarNav.prefs'))
assert([...h.live.values()].some(c => c.area === 'sidebar.nav' && c.data.label === 'Artifact Hub'))
t = h.home(); assert(text(t).includes('cannot hide sidebar rows'))
box(t, 'Show Spaces in sidebar').props.onChange({target: {checked: true}}) // must not throw
assert(![...h.live.values()].some(c => c.area === 'sidebarNav.prefs'))

// --- Switch from the SDK UI kit is used when present ---
h = load({withSwitch: true})
const sw = all(h.home()).filter(n => n.type === h.Switch)
assert.equal(sw.length, 2); sw[0].props.onCheckedChange(true)
assert.deepStrictEqual([...prefs(h).data.hide], ['mac-checker:nav'])

// --- Space row opens the hermes-spaces page (native Ask/Approve); fallbacks ---
h = load()
let row = all(h.home()).find(n => n.type === 'button' && text(n).includes('Ops space'))
row.props.onClick()
assert.equal(h.navigated.at(-1), '/spaces?space=ops')
h.timers.splice(0).forEach(f => f()); assert.equal(h.navigated.at(-1), '/spaces?space=ops', 'no fallback when the spaces route took the hash')
h = load(); row = all(h.home()).find(n => n.type === 'button' && text(n).includes('Ops space')); row.props.onClick()
h.setHash('#/') // router bounced an unknown route
h.timers.splice(0).forEach(f => f()); assert.equal(h.navigated.at(-1), '/artifact-hub?space=ops', 'read-only fallback when the spaces route is not registered')
h = load({decisions: {'hermes-spaces': false}}); row = all(h.home()).find(n => n.type === 'button' && text(n).includes('Ops space')); row.props.onClick()
assert.deepStrictEqual(h.navigated, ['/artifact-hub?space=ops'], 'spaces plugin off: straight to the fallback')
console.log('PASS nav: per-shell row label (Portal Artifacts / classic Artifact Hub, re-registered on data-shell change), no pane, prefs hide exactly spaces+mac-checker nav ids, order after messaging, switches re-contribute, palette, Space -> /spaces')
