// Sidebar tab: registration contract (dock into sessions, no nav row, unique route) and the pane's rows/navigation.
const fs = require('fs'), assert = require('assert'), vm = require('vm'), path = require('path')
let code = fs.readFileSync(path.join(__dirname, '../../desktop/plugin.js'), 'utf8')
code = code.replace(/^import .*$/gm, '').replace('export default {', 'globalThis.plugin = {')

const NOW = Date.parse('2026-06-01T12:00:00Z')
const iso = ms => new Date(NOW - ms).toISOString()
const fixtures = () => ({
  '/desktop/items': {items: [
    {id: 'pin-1', title: 'Pinned plan', pinned: true, share: {url: 'https://example.test/s/1'}, open_comments: 3, thumb_url: '/t', updated_at: iso(2 * 3600e3)},
    {id: 'rec-1', title: 'Recent deck about launch', pinned: false, share: null, open_comments: 0, updated_at: iso(5 * 60e3)},
    {id: 'rec-2', title: 'Old notes', pinned: false, share: null, open_comments: 1, updated_at: iso(3 * 86400e3)}]},
  '/desktop/items/pin-1/thumb': {data_url: 'data:image/png;base64,AAAA'},
  '/desktop/spaces': {spaces: [{id: 'ops', title: 'Ops space', status: 'warn', status_call: 'One thing to review'}, {id: 'calm', title: 'Calm space', status: 'good'}], hub_url: 'https://example.test/hub'}
})

function load({paneVisibility = true, fail = false, data = fixtures()} = {}) {
  const contributions = [], navigated = [], queries = []
  const slots = []; let idx = 0
  const vis = {v: true}
  const make = (type, props) => ({type, props: props || {}})
  const sdk = {
    host: {state: {profile: 'default'}, navigate: p => navigated.push(p), ...(paneVisibility ? {paneVisibility: id => { vis.id = id; return vis }} : {})},
    ROUTES_AREA: 'routes', PANES_AREA: 'panes', PALETTE_AREA: 'palette', Button: Symbol('Button'), EmptyState: Symbol('EmptyState'), SandboxedFrame: Symbol('SandboxedFrame'),
    useQuery(o) {
      queries.push(o)
      if (o.enabled === false) return {}
      if (fail) return {error: new Error('boom')}
      return {data: o.queryFn()}
    },
    useGatewayActivationEpoch: () => 0, useValue: x => (x && typeof x === 'object' && 'v' in x ? x.v : x),
    useEffect: () => {},
    useState(init) { const i = idx++; if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init; return [slots[i], v => { slots[i] = v }] },
    jsx: make, jsxs: make, Date: class extends Date { constructor(...a) { super(...(a.length ? a : [NOW])) } static now() { return NOW } },
    window: {location: {hash: ''}, addEventListener() {}, removeEventListener() {}}, document: {documentElement: {classList: {contains: () => false}}},
    URLSearchParams, encodeURIComponent, console
  }
  vm.runInNewContext(code, sdk)
  sdk.plugin.register({register: x => contributions.push(x), rest: p => { if (!(p in data)) throw Error('unexpected ' + p); return data[p] }, os: {openExternal() {}}})
  const pane = contributions.find(c => c.area === 'panes')
  const render = () => { idx = 0; queries.length = 0; return expand(pane.render()) }
  return {contributions, navigated, queries, vis, render, pane, plugin: sdk.plugin}
}
function expand(n) { if (n == null || n === false || typeof n !== 'object') return n; if (Array.isArray(n)) return n.map(expand); if (typeof n.type === 'function') return expand(n.type(n.props)); return {...n, props: {...n.props, children: expand(n.props.children)}} }
function all(n) { if (!n || typeof n !== 'object') return []; if (Array.isArray(n)) return n.flatMap(all); return [n, ...all(n.props?.children)] }
function text(n) { if (n == null || n === false) return ''; if (typeof n !== 'object') return String(n); if (Array.isArray(n)) return n.map(text).join(''); return text(n.props?.children) }
const buttons = t => all(t).filter(n => n.type === 'button')
const row = (t, label) => buttons(t).find(n => text(n).includes(label))

// --- registration contract ---
const h = load()
assert.equal(h.contributions.filter(c => c.area === 'panes').length, 1, 'exactly one pane')
assert(!h.contributions.some(c => c.area === 'sidebar.nav' || c.area === 'sidebar'), 'no SIDEBAR_NAV_AREA row')
assert.deepStrictEqual({...h.pane.data.dock}, {pane: 'sessions', pos: 'center', enforce: true})
assert.equal(h.pane.data.placement, 'left'); assert.equal(h.pane.data.width, '260px')
assert.strictEqual(h.pane.data.collapsible, true); assert.strictEqual(h.pane.data.hideOnly, true)
assert.equal(h.pane.title, 'Artifacts'); assert.equal(h.pane.data.tabTitleText(), 'Artifacts'); assert.equal(h.pane.id, 'pane')
assert.equal(h.vis.id, 'artifact-hub:pane', 'visibility watches the namespaced pane id')
assert(h.contributions.some(c => c.area === 'palette' && c.data.label === 'Open Artifacts'))

// --- route must not collide with any core route ---
const route = h.contributions.find(c => c.area === 'routes').data.path
assert.equal(route, '/artifact-hub'); assert.notEqual(route, '/artifacts')
assert(/^\/[a-z0-9-]+$/.test(route), 'one segment, no params')
const CORE = ['/', '/settings', '/command-center', '/session-import', '/capabilities', '/messaging', '/webhooks', '/artifacts', '/cron', '/inbox', '/profiles', '/agents', '/starmap']
const routesTs = process.env.HERMES_ROUTES_TS || path.join(require('os').homedir(), '.hermes/hermes-agent/apps/desktop/src/app/routes.ts') // a Hermes checkout's apps/desktop/src/app/routes.ts
let live = []
if (fs.existsSync(routesTs)) {
  live = [...fs.readFileSync(routesTs, 'utf8').matchAll(/export const \w+_ROUTE = '([^']*)'/g)].map(m => m[1])
  assert(live.includes('/artifacts'), 'sanity: parsed core routes from ' + routesTs)
} else console.log('note: routes.ts not found, checked the built-in list only')
for (const core of new Set([...CORE, ...live])) assert.notEqual(route, core, `route collides with core route ${core}`)

// --- rows ---
let t = h.render()
const out = text(t)
for (const want of ['Pinned', 'Recent', 'Spaces', 'Pinned plan', 'Recent deck about launch', 'Old notes', 'Ops space', 'Calm space', 'One thing to review', 'Open all', 'Edited 2h ago', 'Edited 5m ago', 'Edited 3d ago']) assert(out.includes(want), 'missing: ' + want)
assert(out.indexOf('Pinned') < out.indexOf('Recent'), 'Pinned before Recent')
assert(all(t).some(n => n.type === 'input' && n.props.placeholder), 'search field')
assert(all(t).some(n => n.type === 'img' && n.props.src.startsWith('data:image/png')), 'thumbnail where one exists')
assert(text(row(t, 'Pinned plan')).includes('3'), 'comment count badge')
assert(all(row(t, 'Pinned plan')).some(n => n.type === 'svg'), 'globe on the shared artifact')
assert(!all(row(t, 'Old notes')).some(n => n.type === 'svg'), 'no globe when not shared')
assert(all(row(t, 'Ops space')).some(n => String(n.props.className || '').includes('bg-amber-500')), 'warn status dot')
assert(text(row(t, 'Recent deck')).includes('RD') || all(row(t, 'Recent deck')).some(n => text(n) === 'RD'), 'initials without a thumbnail')

// --- clicks navigate to the plugin route (never /artifacts) ---
row(t, 'Pinned plan').props.onClick(); row(t, 'Ops space').props.onClick(); row(t, 'Open all').props.onClick()
assert.deepStrictEqual(h.navigated, ['/artifact-hub?artifact=pin-1', '/artifact-hub?space=ops', '/artifact-hub'])
assert(h.navigated.every(p => p.startsWith('/artifact-hub') && !p.startsWith('/artifacts')))
h.contributions.find(c => c.area === 'palette').data.run(); assert.equal(h.navigated.at(-1), '/artifact-hub')

// --- search ---
all(t).find(n => n.type === 'input').props.onChange({target: {value: 'launch'}})
t = h.render()
assert(text(t).includes('Recent deck about launch') && !text(t).includes('Old notes') && !text(t).includes('Ops space'))
all(t).find(n => n.type === 'input').props.onChange({target: {value: 'zzz'}})
assert(text(h.render()).includes('No matches'))

// --- polling follows visibility ---
h.vis.v = true; h.render(); assert(h.queries.length >= 2 && h.queries.filter(q => 'refetchInterval' in q).every(q => q.refetchInterval === 30000), 'polls every 30s while visible')
h.vis.v = false; h.render(); assert(h.queries.filter(q => 'refetchInterval' in q).every(q => q.refetchInterval === false), 'no polling while hidden')
// older desktop: no host.paneVisibility -> still polls
const old = load({paneVisibility: false}); old.render(); assert(old.queries.filter(q => 'refetchInterval' in q).every(q => q.refetchInterval === 30000))

// --- empty / error ---
assert(text(load({data: {'/desktop/items': {items: []}, '/desktop/spaces': {spaces: []}}}).render()).includes('Nothing here yet'))
assert(text(load({fail: true}).render()).includes('Artifacts unavailable'))
console.log('PASS pane: dock/no nav row, route != core, rows, navigate, search, polling, empty/error')
