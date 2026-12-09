const fs = require('fs'), assert = require('assert'), vm = require('vm'), path = require('path')
let code = fs.readFileSync(path.join(__dirname, '../../desktop/plugin.js'), 'utf8')
code = code.replace(/^import .*$/gm, '').replace('export default {', 'globalThis.plugin = {')
const fixtures = {
  '/desktop/deliverables': {deliverables:[{id:'d-one',title:'Fixture artifact',share:{},page_count:1,cover_id:'one',pages:[{id:'one',title:'Fixture artifact',is_cover:true}],pinned:false,current_version:1,viewer_url:'https://example.test/a',updated_at:'2026-01-01'}]},
  '/desktop/deliverables/d-one': {id:'d-one',title:'Fixture artifact',page_count:1,cover_id:'one',pages:[{id:'one',title:'Fixture artifact',is_cover:true}],pinned:false,updated_at:'2026-01-01'},
  '/desktop/items/one': {id:'one',title:'Fixture artifact',current_version:1,viewer_url:'https://example.test/a',updated_at:'2026-01-01',deliverable:{id:'d-one',page_count:1}},
  '/desktop/items/one/document': {html:'<h1>Artifact fixture</h1>',version:1,csp:"sandbox allow-scripts; default-src 'none'"},
  '/desktop/spaces': {spaces:[{id:'desk',title:'Fixture space'}],hub_url:'https://example.test/hub'},
  '/desktop/spaces/desk/document?theme=light': {html:'<h1>Space fixture</h1>'}
}
const decisions = {}, contributions = [], opened = [], calls = []
const location = {hash:'#/artifact-hub'}
const frame = Symbol('SandboxedFrame'), button = Symbol('Button'), empty = Symbol('EmptyState')
const ui = Object.fromEntries(['Badge','Codicon','ConfirmDialog','Dialog','DialogContent','DialogDescription','DialogFooter','DialogHeader','DialogTitle','DropdownMenu','DropdownMenuContent','DropdownMenuItem','DropdownMenuSeparator','DropdownMenuTrigger','Input','SearchField','SegmentedControl','Tabs','TabsList','TabsTrigger'].map(n => [n, Symbol(n)]))
const make = (type, props) => ({type,props:props || {}})
const sdk = {
  ...ui, useQueryClient:()=>({invalidateQueries(){}}),
  host:{state:{profile:'default'},navigate(p){location.hash='#'+p},pluginDecisions:{get:()=>decisions}},
  ROUTES_AREA:'routes', SIDEBAR_NAV_AREA:'sidebar.nav', PALETTE_AREA:'palette', Button:button, EmptyState:empty, SandboxedFrame:frame,
  useQuery({queryFn,enabled=true}) { if (!enabled) return {}; const value=queryFn(); return {data:value} },
  useGatewayActivationEpoch:()=>0, useValue:x=>x,
  useEffect:()=>{},useMemo:f=>f(),useRef:v=>({current:v}),useState:init=>[typeof init === 'function'?init():init,()=>{}], jsx:make,jsxs:make,
  window:{location,addEventListener(){},removeEventListener(){}}, document:{documentElement:{classList:{contains:()=>false}}},
  sdk:{SIDEBAR_NAV_PREFS_AREA:'sidebarNav.prefs'}, URLSearchParams,encodeURIComponent,Date,console
}
vm.runInNewContext(code, sdk)
sdk.plugin.register({register:x=>{contributions.push(x);return ()=>{}},rest:p=>{calls.push(p);if(!(p in fixtures)) throw Error('unexpected '+p);return fixtures[p]},os:{openExternal:url=>opened.push(url)}})
assert(!contributions.some(c=>c.area==='panes'), 'no pane: the tab slot is reserved for another plugin')
const render = contributions.find(c=>c.area==='routes').render
function expand(n) { if (n == null || n === false || typeof n !== 'object') return n; if (Array.isArray(n)) return n.map(expand); if (typeof n.type === 'function') return expand(n.type(n.props)); return {...n,props:{...n.props,children:expand(n.props.children)}} }
function all(n) { if (!n || typeof n !== 'object') return []; if (Array.isArray(n)) return n.flatMap(all); return [n,...all(n.props?.children)] }
function text(n) { if (n == null || n === false) return ''; if (typeof n !== 'object') return String(n); if(Array.isArray(n)) return n.map(text).join(''); return text(n.props?.children) }
let tree = expand(render())
assert(text(tree).includes('Artifacts')); assert(!text(tree).includes('Library')); assert(text(tree).includes('Fixture artifact')); assert(text(tree).includes('Fixture space')); assert(text(tree).includes('Public'))
all(tree).find(n=>n.type==='button' && text(n).includes('Fixture artifact')).props.onClick()
tree=expand(render()); let f=all(tree).find(n=>n.type===frame)
assert(f && f.props.src.startsWith('data:text/html')); assert(decodeURIComponent(f.props.src).includes('Artifact fixture'))
all(tree).find(n=>n.type===button && text(n)==='Open in web').props.onClick(); assert.equal(opened[0],'https://example.test/a')
location.hash='#/artifact-hub'; tree=expand(render())
all(tree).find(n=>n.type==='button' && text(n).includes('Fixture space')).props.onClick()
assert.equal(location.hash,'#/spaces?space=desk','a Space opens the hermes-spaces page (native Ask/Approve)')
// hermes-spaces switched off in this window -> read-only fallback view inside the Artifacts route
decisions['hermes-spaces']=false; location.hash='#/artifact-hub'; tree=expand(render())
all(tree).find(n=>n.type==='button' && text(n).includes('Fixture space')).props.onClick()
assert.equal(location.hash,'#/artifact-hub?space=desk')
tree=expand(render()); f=all(tree).find(n=>n.type===frame)
assert(f && decodeURIComponent(f.props.src).includes('Space fixture'))
console.log('PASS Artifacts page, no pane, cards, artifact frame, web link, space -> /spaces (fallback read-only)')
