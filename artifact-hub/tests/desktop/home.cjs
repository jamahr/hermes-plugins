const fs = require('fs'), assert = require('assert'), vm = require('vm'), path = require('path')
let code = fs.readFileSync(path.join(__dirname, '../../desktop/plugin.js'), 'utf8')
code = code.replace(/^import .*$/gm, '').replace('export default {', 'globalThis.plugin = {')
const fixtures = {
  '/desktop/items': {items:[{id:'one',title:'Fixture artifact',share:{},current_version:1,viewer_url:'https://example.test/a',updated_at:'2026-01-01'}]},
  '/desktop/items/one': {id:'one',title:'Fixture artifact',current_version:1,viewer_url:'https://example.test/a',updated_at:'2026-01-01'},
  '/desktop/items/one/document': {html:'<h1>Artifact fixture</h1>',version:1,csp:"sandbox allow-scripts; default-src 'none'"},
  '/desktop/spaces': {spaces:[{id:'desk',title:'Fixture space'}],hub_url:'https://example.test/hub'},
  '/desktop/spaces/desk/document?theme=light': {html:'<h1>Space fixture</h1>'}
}
const contributions = [], opened = [], calls = []
const location = {hash:'#/artifact-hub'}
const frame = Symbol('SandboxedFrame'), button = Symbol('Button'), empty = Symbol('EmptyState')
const make = (type, props) => ({type,props:props || {}})
const sdk = {
  host:{state:{profile:'default'},navigate(p){location.hash='#'+p}},
  ROUTES_AREA:'routes', PANES_AREA:'panes', PALETTE_AREA:'palette', Button:button, EmptyState:empty, SandboxedFrame:frame,
  useQuery({queryFn,enabled=true}) { if (!enabled) return {}; const value=queryFn(); return {data:value} },
  useGatewayActivationEpoch:()=>0, useValue:x=>x,
  useEffect:()=>{},useState:init=>[typeof init === 'function'?init():init,()=>{}], jsx:make,jsxs:make,
  window:{location,addEventListener(){},removeEventListener(){}}, document:{documentElement:{classList:{contains:()=>false}}},
  URLSearchParams,encodeURIComponent,Date,console
}
vm.runInNewContext(code, sdk)
sdk.plugin.register({register:x=>contributions.push(x),rest:p=>{calls.push(p);if(!(p in fixtures)) throw Error('unexpected '+p);return fixtures[p]},os:{openExternal:url=>opened.push(url)}})
assert(!contributions.some(c=>c.area==='sidebar.nav'||c.area==='sidebar'), 'no sidebar nav row: the Artifacts entry is the sessions-zone tab')
assert.equal(contributions.filter(c=>c.area==='panes').length,1)
const render = contributions.find(c=>c.area==='routes').render
function expand(n) { if (n == null || n === false || typeof n !== 'object') return n; if (Array.isArray(n)) return n.map(expand); if (typeof n.type === 'function') return expand(n.type(n.props)); return {...n,props:{...n.props,children:expand(n.props.children)}} }
function all(n) { if (!n || typeof n !== 'object') return []; if (Array.isArray(n)) return n.flatMap(all); return [n,...all(n.props?.children)] }
function text(n) { if (n == null || n === false) return ''; if (typeof n !== 'object') return String(n); if(Array.isArray(n)) return n.map(text).join(''); return text(n.props?.children) }
let tree = expand(render())
assert(text(tree).includes('Fixture artifact')); assert(text(tree).includes('Fixture space')); assert(text(tree).includes('Public'))
all(tree).find(n=>n.type==='button' && text(n).includes('Fixture artifact')).props.onClick()
tree=expand(render()); let f=all(tree).find(n=>n.type===frame)
assert(f && f.props.src.startsWith('data:text/html')); assert(decodeURIComponent(f.props.src).includes('Artifact fixture'))
all(tree).find(n=>n.type===button && text(n)==='Open in web').props.onClick(); assert.equal(opened[0],'https://example.test/a')
location.hash='#/artifact-hub'; tree=expand(render())
all(tree).find(n=>n.type==='button' && text(n).includes('Fixture space')).props.onClick()
tree=expand(render()); f=all(tree).find(n=>n.type===frame)
assert(f && decodeURIComponent(f.props.src).includes('Space fixture'))
console.log('PASS no nav row, cards, artifact frame, web link, space frame')
