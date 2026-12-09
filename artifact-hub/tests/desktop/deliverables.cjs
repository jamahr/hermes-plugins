// Artifacts page = one card per deliverable; opening one shows its cover with a page switcher (SDK Tabs); menus call the move/patch routes.
// Runs plugin.js in a vm with a stub SDK (same approach as home.cjs / nav.cjs). Usage: node tests/desktop/deliverables.cjs
const fs = require('fs'), assert = require('assert'), vm = require('vm'), path = require('path')
let code = fs.readFileSync(path.join(__dirname, '../../desktop/plugin.js'), 'utf8')
code = code.replace(/^import .*$/gm, '').replace('export default {', 'globalThis.plugin = {')

const page = (id, title, cover, extra) => ({id, title, is_cover: !!cover, layout: 'page', updated_at: '2026-06-01T00:00:00Z', ...extra})
const WT = {id: 'd-walk', title: 'Board walkthrough', page_count: 4, cover_id: 'p0', pinned: false, archived: false, updated_at: '2026-06-02T00:00:00Z', thumb_url: '/t', project: null,
  pages: [page('p0', 'Moving the sites', true), page('p1', 'The ask'), page('p2', 'Risks and how we handle them'), page('p3', 'The plan')]}
const SOLO = {id: 'd-solo', title: 'Solo deck', page_count: 1, cover_id: 's0', pinned: true, updated_at: '2026-06-01T00:00:00Z', pages: [page('s0', 'Solo deck', true)], share: {}}
const calls = [], opened = [], notices = []
const fixtures = () => ({
  '/desktop/deliverables': {deliverables: [WT, SOLO]},
  '/desktop/deliverables/d-walk': WT,
  '/desktop/deliverables/d-solo': SOLO,
  '/desktop/spaces': {spaces: [], hub_url: 'https://example.test/hub'},
  '/desktop/items/p0/thumb': {data_url: 'data:image/png;base64,AAAA'},
  '/desktop/items/p0': {id: 'p0', title: 'Moving the sites', current_version: 1, viewer_url: 'https://example.test/a/p0', updated_at: '2026-06-01T00:00:00Z', deliverable: {id: 'd-walk', page_count: 4}},
  '/desktop/items/p2': {id: 'p2', title: 'Risks and how we handle them', current_version: 3, viewer_url: 'https://example.test/a/p2', updated_at: '2026-06-01T00:00:00Z', deliverable: {id: 'd-walk', page_count: 4}},
  '/desktop/items/p0/document': {html: '<h1>Cover</h1>', version: 1, csp: "sandbox allow-scripts; default-src 'none'"},
  '/desktop/items/p2/document': {html: '<h1>Risks</h1>', version: 3, csp: "sandbox allow-scripts; default-src 'none'"},
  '/desktop/items/s0': {id: 's0', title: 'Solo deck', current_version: 1, viewer_url: 'https://example.test/a/s0', updated_at: '2026-06-01T00:00:00Z', deliverable: {id: 'd-solo', page_count: 1}},
  '/desktop/items/s0/document': {html: '<h1>Solo</h1>', version: 1, csp: "sandbox allow-scripts; default-src 'none'"}
})
const names = ['Badge', 'Codicon', 'ConfirmDialog', 'Dialog', 'DialogContent', 'DialogDescription', 'DialogFooter', 'DialogHeader', 'DialogTitle', 'DropdownMenu', 'DropdownMenuContent', 'DropdownMenuItem', 'DropdownMenuSeparator', 'DropdownMenuTrigger', 'Input', 'SearchField', 'SegmentedControl', 'Tabs', 'TabsList', 'TabsTrigger']
const ui = Object.fromEntries(names.map(n => [n, Symbol(n)]))
const frame = Symbol('SandboxedFrame'), button = Symbol('Button'), empty = Symbol('EmptyState')
const make = (type, props) => ({type, props: props || {}})
let location = {hash: '#/artifact-hub'}, state = {}
const sdk = {
  ...ui, useQueryClient: () => ({invalidateQueries() { calls.push('invalidate') }}),
  host: {state: {profile: 'default'}, navigate(p) { location.hash = '#' + p }, pluginDecisions: {get: () => ({})}, notify: n => notices.push(n)},
  ROUTES_AREA: 'routes', SIDEBAR_NAV_AREA: 'sidebar.nav', PALETTE_AREA: 'palette', Button: button, EmptyState: empty, SandboxedFrame: frame,
  useQuery({queryFn, enabled = true}) { if (!enabled) return {}; return {data: queryFn()} },
  useGatewayActivationEpoch: () => 0, useValue: x => x,
  useEffect: () => {}, useMemo: f => f(), useRef: v => ({current: v}), useState: init => [typeof init === 'function' ? init() : init, () => {}], jsx: make, jsxs: make,
  window: {location, addEventListener() {}, removeEventListener() {}}, document: {documentElement: {classList: {contains: () => false}}},
  sdk: {SIDEBAR_NAV_PREFS_AREA: 'sidebarNav.prefs'}, URLSearchParams, encodeURIComponent, Date, console
}
Object.defineProperty(sdk.window, 'location', {get: () => location})
vm.runInNewContext(code, sdk)
const contributions = []
sdk.plugin.register({register: x => { contributions.push(x); return () => {} }, rest: (p, o) => { calls.push([p, o && o.method, o && o.body]); const f = fixtures(); if (o && o.method) return o.method === 'POST' && p.endsWith('/move') ? {...SOLO, id: 'd-moved'} : WT; if (!(p in f)) throw Error('unexpected ' + p); return f[p] }, os: {openExternal: u => opened.push(u)}, storage: {get: (k, d) => d, set() {}}})
const render = contributions.find(c => c.area === 'routes').render
function expand(n) { if (n == null || n === false || typeof n !== 'object') return n; if (Array.isArray(n)) return n.map(expand); if (typeof n.type === 'function') return expand(n.type(n.props)); return {...n, props: {...n.props, children: expand(n.props.children)}} }
function all(n) { if (!n || typeof n !== 'object') return []; if (Array.isArray(n)) return n.flatMap(all); return [n, ...all(n.props?.children)] }
function text(n) { if (n == null || n === false) return ''; if (typeof n !== 'object') return String(n); if (Array.isArray(n)) return n.map(text).join(''); return text(n.props?.children) }
const byType = (t, type) => all(t).filter(n => n.type === type)

// ---- Home: one card per deliverable, not per page ----
let tree = expand(render())
const cards = all(tree).filter(n => n.props && n.props['data-deliverable'])
assert.deepStrictEqual(cards.map(c => c.props['data-deliverable']).sort(), ['d-solo', 'd-walk'], 'two cards for five pages')
const walkCard = cards.find(c => c.props['data-deliverable'] === 'd-walk')
assert(text(walkCard).includes('Board walkthrough') && text(walkCard).includes('4 pages'), 'title and page count on the card')
assert(!text(walkCard).includes('The ask'), 'page titles are not listed on the card unless they matched a search')
assert(all(walkCard).some(n => n.type === 'img' && n.props.src.startsWith('data:image/png')), 'the cover thumbnail')
assert(!text(cards.find(c => c.props['data-deliverable'] === 'd-solo')).includes('1 page'), 'a one-page deliverable shows no page count')
assert(all(tree).some(n => n.type === ui.SearchField), 'SDK SearchField, not a hand-made input')
const seg = all(tree).find(n => n.type === ui.SegmentedControl)
assert.deepStrictEqual([...seg.props.options].map(o => o.id), ['All', 'Pages', 'Spaces'], 'filters All / Pages / Spaces keep working')
assert(!all(tree).some(n => n.type === 'input' && n.props.type !== 'checkbox'), 'no hand-rolled text input on the page')
// sections: pinned first
const heads = all(tree).filter(n => n.type === 'h2').map(text)
assert.deepStrictEqual(heads.slice(0, 2), ['Pinned', 'Recent'])
// the card's menu = the deliverable menu: Open, Pin, Rename, Archive
const items = n => byType(n, ui.DropdownMenuItem).map(text)
assert.deepStrictEqual(items(walkCard), ['Open', 'Pin', 'Rename', 'Archive'])
assert.deepStrictEqual(items(cards.find(c => c.props['data-deliverable'] === 'd-solo')), ['Open', 'Unpin', 'Rename', 'Archive'])
byType(walkCard, ui.DropdownMenuItem).find(n => text(n) === 'Pin').props.onSelect()
assert.equal(JSON.stringify(calls.find(c => Array.isArray(c) && c[1] === 'PATCH')), JSON.stringify(['/desktop/deliverables/d-walk', 'PATCH', {pinned: true}]), 'Pin = PATCH pinned')
byType(walkCard, ui.DropdownMenuItem).find(n => text(n) === 'Open').props.onSelect()
assert.equal(location.hash, '#/artifact-hub?d=d-walk')
// the Archive dialog is a ConfirmDialog (SDK), destructive, named after the deliverable
const confirm = byType(walkCard, ui.ConfirmDialog)[0]
assert(confirm && confirm.props.destructive && confirm.props.description.includes('Board walkthrough') && confirm.props.description.includes('4 pages'))
calls.length = 0
confirm.props.onConfirm()  // the PATCH goes out synchronously; its promise is not awaited here
assert.equal(JSON.stringify(calls.find(c => Array.isArray(c) && c[1] === 'PATCH')), JSON.stringify(['/desktop/deliverables/d-walk', 'PATCH', {archived: true}]), 'Archive = PATCH archived')

// ---- Search matches page titles and still shows the deliverable ----
// (useState is a stub, so drive the matching through a fresh render with the query baked in)
{
  location.hash = '#/artifact-hub'
  const src = code.replace("useState(''), [filter", "useState('risks and'), [filter")
  const c2 = {...sdk}; const ctx2 = vm.createContext(c2); vm.runInContext(src, ctx2)
  const regs = []; c2.plugin.register({register: x => { regs.push(x); return () => {} }, rest: (p) => fixtures()[p], os: {}, storage: {get: (k, d) => d, set() {}}})
  const t2 = expand(regs.find(c => c.area === 'routes').render())
  const cs = all(t2).filter(n => n.props && n.props['data-deliverable'])
  assert.deepStrictEqual(cs.map(c => c.props['data-deliverable']), ['d-walk'], 'only the deliverable that has the page')
  assert(text(cs[0]).includes('Page: Risks and how we handle them'), 'and says which page matched')
  assert(text(cs[0]).includes('Board walkthrough'), 'the deliverable is what is listed, not the page')
}

// ---- Opening a deliverable: cover first with the switcher ----
location.hash = '#/artifact-hub?d=d-walk'; calls.length = 0
tree = expand(render())
const tabs = byType(tree, ui.Tabs)[0]
assert(tabs, 'SDK Tabs is the page switcher')
assert.equal(tabs.props.value, 'p0', 'the cover is selected when no page is asked for')
const triggers = byType(tabs, ui.TabsTrigger)
assert.deepStrictEqual([...triggers.map(t => t.props.value)], ['p0', 'p1', 'p2', 'p3'], 'every page, cover first')
assert.deepStrictEqual([...triggers.map(t => t.props.title)], ['1. Moving the sites', '2. The ask', '3. Risks and how we handle them', '4. The plan'], 'tab names are numbered page titles')
assert(text(triggers[0]).includes('Cover') && text(triggers[0]).startsWith('1'), 'the cover is marked, every tab shows its number')
assert(text(triggers[2]).startsWith('3') && text(triggers[2]).endsWith('Risks and how we handle them'), 'tab 3 reads "3 … title"')
assert(text(tree).includes('Board walkthrough'), 'header shows the deliverable title')
let f = all(tree).find(n => n.type === frame)
assert(f && decodeURIComponent(f.props.src).includes('Cover'), 'the cover page is in the frame')
tabs.props.onValueChange('p2')
assert.equal(location.hash, '#/artifact-hub?d=d-walk&p=p2', 'a tab opens that page')
tree = expand(render())
assert.equal(byType(tree, ui.Tabs)[0].props.value, 'p2')
f = all(tree).find(n => n.type === frame)
assert(decodeURIComponent(f.props.src).includes('Risks'))
assert(text(tree).includes('Risks and how we handle them · Edited'), 'the sub line names the page')
// menus: the page menu moves / splits / sets cover, the artifact menu renames / pins / archives
const labels = items(tree)
for (const l of ['Move to…', 'Split out', 'Set as cover', 'Pin', 'Rename', 'Archive']) assert(labels.includes(l), 'menu has ' + l + ' (got ' + labels + ')')
calls.length = 0
byType(tree, ui.DropdownMenuItem).find(n => text(n) === 'Set as cover').props.onSelect()
assert.equal(JSON.stringify(calls.find(c => Array.isArray(c) && c[1] === 'PATCH')), JSON.stringify(['/desktop/deliverables/d-walk', 'PATCH', {cover: 'p2'}]))
calls.length = 0
byType(tree, ui.DropdownMenuItem).find(n => text(n) === 'Split out').props.onSelect()
assert.equal(JSON.stringify(calls.find(c => Array.isArray(c) && c[1] === 'POST')), JSON.stringify(['/desktop/items/p2/move', 'POST', {split: true}]))
// the cover page offers no Set as cover; Split out only with siblings
location.hash = '#/artifact-hub?d=d-walk&p=p0'; tree = expand(render())
assert(!items(tree).includes('Set as cover'), 'the cover is already the cover')
// a one-page deliverable: no switcher, no Split out
location.hash = '#/artifact-hub?d=d-solo'; tree = expand(render())
assert.equal(byType(tree, ui.Tabs).length, 0, 'no switcher for one page')
assert(items(tree).includes('Move to…') && !items(tree).includes('Split out'))
// an old per-page link opens the page inside its deliverable
location.hash = '#/artifact-hub?artifact=p2'; tree = expand(render())
assert.equal(byType(tree, ui.Tabs)[0].props.value, 'p2', '?artifact=<page> still opens that page, with its switcher')
// ---- Many pages: no tab strip (it ran off the edge); previous/next + a numbered page list ----
{
  const titles = ['Board walkthrough: the situation in the sites we run today and what changes', 'Board walkthrough: the situation in the sites we run today and what changes next year']
  const pages = Array.from({length: 14}, (_, i) => page('b' + i, i < 2 ? titles[i] : 'Section ' + (i + 1), i === 0))
  const BIG = {id: 'd-big', title: 'Board walkthrough', page_count: 14, cover_id: 'b0', pinned: false, updated_at: '2026-06-02T00:00:00Z', pages}
  const fx = fixtures()
  fx['/desktop/deliverables/d-big'] = BIG
  for (const i of [0, 7]) { fx['/desktop/items/b' + i] = {id: 'b' + i, title: pages[i].title, current_version: 1, viewer_url: 'https://example.test/a/b' + i, updated_at: '2026-06-01T00:00:00Z', deliverable: {id: 'd-big', page_count: 14}}; fx['/desktop/items/b' + i + '/document'] = {html: '<h1>B' + i + '</h1>', version: 1, csp: "sandbox"} }
  const c3 = {...sdk}; const ctx3 = vm.createContext(c3); vm.runInContext(code, ctx3)
  const regs = []; c3.plugin.register({register: x => { regs.push(x); return () => {} }, rest: p => { if (!(p in fx)) throw Error('unexpected ' + p); return fx[p] }, os: {}, storage: {get: (k, d) => d, set() {}}})
  const r3 = regs.find(c => c.area === 'routes').render
  location.hash = '#/artifact-hub?d=d-big&p=b7'
  const t3 = expand(r3())
  assert.equal(byType(t3, ui.Tabs).length, 0, 'more than 6 pages: no tab strip')
  const nav = all(t3).find(n => n.type === 'nav' && n.props['aria-label'] === 'Pages of Board walkthrough')
  assert(nav, 'a page navigator')
  const opts = byType(nav, ui.DropdownMenuItem)
  assert.equal(opts.length, 14, 'the list holds every page')
  assert.deepStrictEqual(opts.map(o => text(o).replace(/Cover|\s/g, '').slice(0, 2)), ['1G', '2G', '3S', '4S', '5S', '6S', '7S', '8S', '9S', '10', '11', '12', '13', '14'], 'each row starts with its page number')
  assert(text(opts[0]).includes(titles[0]) && text(opts[1]).includes(titles[1]) && text(opts[0]) !== text(opts[1]), 'full titles, near-identical ones stay distinguishable by number')
  assert.equal(opts[7].props['aria-current'], 'page', 'the open page (8) is marked')
  assert(text(nav).includes('8 of 14'), 'counter')
  const bs = all(nav).filter(n => n.type === button)
  const prev = bs.find(b => b.props['aria-label'] === 'Previous page'), next = bs.find(b => b.props['aria-label'] === 'Next page')
  assert(prev && next && !prev.props.disabled && !next.props.disabled, 'previous and next buttons')
  next.props.onClick(); assert.equal(location.hash, '#/artifact-hub?d=d-big&p=b8', 'next opens page 9')
  location.hash = '#/artifact-hub?d=d-big&p=b7'; prev.props.onClick(); assert.equal(location.hash, '#/artifact-hub?d=d-big&p=b6', 'previous opens page 7')
  opts[1].props.onSelect(); assert.equal(location.hash, '#/artifact-hub?d=d-big&p=b1', 'picking a row opens that page')
  location.hash = '#/artifact-hub?d=d-big'; const t4 = expand(r3())
  const nb = all(t4).filter(n => n.type === button)
  assert(nb.find(b => b.props['aria-label'] === 'Previous page').props.disabled, 'no previous on the first page')
  // exactly 6 pages still use tabs
  const six = {...BIG, id: 'd-six', pages: pages.slice(0, 6), page_count: 6}
  fx['/desktop/deliverables/d-six'] = six
  location.hash = '#/artifact-hub?d=d-six'; assert.equal(byType(expand(r3()), ui.Tabs).length, 1, '6 pages keep the tab strip')
}
console.log('PASS deliverables: one card per deliverable, page-title search, cover-first Tabs switcher, page + artifact menus call the move/patch routes, per-page link back-compat, SDK components only')
