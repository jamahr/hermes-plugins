import * as sdk from '@hermes/plugin-sdk'
import { host, ROUTES_AREA, SIDEBAR_NAV_AREA, PALETTE_AREA, Button, EmptyState, SandboxedFrame, useQuery, useGatewayActivationEpoch, useValue } from '@hermes/plugin-sdk'
import { useEffect, useMemo, useRef, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

// BASE must not collide with a core route (/artifacts is the built-in Artifacts page): the desktop silently drops
// contributed routes whose path is reserved, so the page would never mount. One segment, plugin-namespaced.
const ID = 'artifact-hub', BASE = '/artifact-hub', enc = encodeURIComponent
let ctx
const rest = path => ctx.rest(path)
const go = (kind, id) => host.navigate(kind ? `${BASE}?${kind}=${enc(id)}` : BASE)
// Other plugins' routes and sidebar rows (ids are the REGISTERED ids: ctx.register namespaces them `${pluginId}:${id}`).
const SPACES_ROUTE = '/spaces', MAC_CHECKER_ROUTE = '/mac-checker'
const NAV_ID = `${ID}:nav`, SPACES_NAV = 'hermes-spaces:nav', MAC_CHECKER_NAV = 'mac-checker:nav'
// Core rows first so a preference `order` never reshuffles them; the Artifacts row goes right after Messaging.
const NAV_ORDER = ['new-session', 'capabilities', 'messaging', NAV_ID]
const NAV_DEFAULTS = { showSpaces: false, showMacChecker: false }
const pluginOn = id => { try { return host.pluginDecisions?.get?.()?.[id] !== false } catch { return true } }
// A Space opens in the hermes-spaces page (its Ask/Approve UI). Only when that plugin is switched off in this window,
// or the navigation throws, or the router bounces the route, do we fall back to this plugin's read-only Space view.
function openSpace(id) {
  if (!pluginOn('hermes-spaces')) return go('space', id)
  try {
    host.navigate(`${SPACES_ROUTE}?space=${enc(id)}`)
    ctx.setTimeout?.(() => { if (!String(window.location.hash).startsWith(`#${SPACES_ROUTE}`)) go('space', id) }, 600)
  } catch { go('space', id) }
}
// ---- Sidebar preferences (SIDEBAR_NAV_PREFS_AREA): hide the Spaces and Mac checker rows, put Artifacts after Messaging ----
let navPrefs = { ...NAV_DEFAULTS }, disposePrefs = () => {}
const navListeners = new Set()
const prefsArea = () => sdk?.SIDEBAR_NAV_PREFS_AREA // missing on older desktops: feature-detected, never a named import
const navPrefsData = p => ({ hide: [!p.showSpaces && SPACES_NAV, !p.showMacChecker && MAC_CHECKER_NAV].filter(Boolean), order: NAV_ORDER })
function applyNavPrefs() {
  disposePrefs(); disposePrefs = () => {}
  const area = prefsArea()
  if (area) disposePrefs = ctx.register({ id: 'prefs', area, data: navPrefsData(navPrefs) }) || (() => {})
  navListeners.forEach(f => f())
}
function loadNavPrefs() {
  const saved = ctx.storage?.get?.('navPrefs', null)
  navPrefs = { ...NAV_DEFAULTS, ...(saved && typeof saved === 'object' ? { showSpaces: saved.showSpaces === true, showMacChecker: saved.showMacChecker === true } : {}) }
}
function setNavPref(key, value) {
  navPrefs = { ...navPrefs, [key]: !!value }
  ctx.storage?.set?.('navPrefs', navPrefs)
  applyNavPrefs()
}
const muted = 'text-(--ui-text-tertiary)'
const errorText = e => e?.message || String(e)
const dataUrl = html => `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
// SandboxedFrame takes only a data:/http(s): src (no srcdoc, no blob:), and Chromium refuses to navigate to a URL
// over 2 MiB, which leaves the frame blank: a page with a few inlined images got there. Percent-encoding makes the URL
// longer than the HTML. Past DATA_URL_MAX the frame loads a small shell and the host sends it the document over
// postMessage; the shell writes it into itself. Same opaque-origin sandbox, same meta CSP.
const DATA_URL_MAX = 1500000 // chars; Chromium's limit is 2097152
const SHELL = `<!doctype html><meta charset="utf-8"><body><script>(()=>{let done=false,tries=0;
function hello(){if(done)return;if(tries++>40){document.body.textContent='This page could not be loaded. Go back and open it again.';return}parent.postMessage({type:'hermes-doc-ready'},'*');setTimeout(hello,500)}
addEventListener('message',e=>{const d=e.data;if(done||e.source!==parent||!d||d.type!=='hermes-doc'||typeof d.html!=='string')return;done=true;document.open();document.write(d.html);document.close()});
hello()})()<\/script>`
let shellSeq = 0
function docHtml(doc) {
  // CSP's sandbox directive is enforced by SandboxedFrame; network restrictions
  // must be repeated as a meta policy because data: documents have no headers.
  const policy = (doc.csp || '').split(';').filter(x => !/^\s*sandbox\b/i.test(x)).join(';').trim()
  if (!policy) return doc.html
  const safe = policy.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
  return `<meta http-equiv="Content-Security-Policy" content="${safe}">${doc.html}`
}
// -> { src, html }: html is null when the document fits in src, else src is the shell and html is what to send it.
function frameDoc(doc) {
  const html = docHtml(doc), url = dataUrl(html)
  return url.length <= DATA_URL_MAX ? { src: url, html: null } : { src: dataUrl(`${SHELL}<!--${++shellSeq}-->`), html }
}
function DocFrame({ doc, title, className }) {
  const frame = useRef(null)
  const built = useMemo(() => frameDoc(doc), [doc.html, doc.csp])
  useEffect(() => {
    if (!built.html) return undefined
    const onMsg = e => {
      if (!frame.current || e.source !== frame.current.contentWindow || !e.data || e.data.type !== 'hermes-doc-ready') return
      e.source.postMessage({ type: 'hermes-doc', html: built.html }, '*')
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [built])
  return jsx(SandboxedFrame, { ref: frame, src: built.src, title, sandbox: 'allow-scripts', className })
}
function age(t) {
  const d = new Date(t); if (!t || isNaN(+d)) return 'unknown'
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}
function App() {
  const [route, setRoute] = useState(() => window.location.hash)
  useEffect(() => { const f = () => setRoute(window.location.hash); window.addEventListener('hashchange', f); return () => window.removeEventListener('hashchange', f) }, [])
  const params = new URLSearchParams(route.split('?')[1] || '')
  const a = params.get('artifact'), s = params.get('space')
  return a ? jsx(Artifact, { id: a, key: a }) : s ? jsx(Space, { id: s, key: s }) : jsx(Home, {})
}
function Home() {
  const epoch = useGatewayActivationEpoch(), profile = useValue(host.state.profile)
  const [query, setQuery] = useState(''), [filter, setFilter] = useState('All')
  const a = useQuery({ queryKey: [ID, epoch, profile, 'items'], queryFn: () => rest('/desktop/items'), refetchInterval: 30000 })
  const s = useQuery({ queryKey: [ID, epoch, profile, 'spaces'], queryFn: () => rest('/desktop/spaces'), refetchInterval: 30000 })
  const page = body => jsxs('main', { className: 'w-full max-w-5xl overflow-auto p-8', children: [jsx('h1', { className: 'text-xl font-semibold', children: 'Artifacts' }), body, jsx(SidebarSettings, {})] })
  if (a.isLoading || s.isLoading) return page(jsx(EmptyState, { title: 'Loading Artifacts…' }))
  if (a.error || s.error) return page(jsx(EmptyState, { title: 'Artifacts unavailable', description: errorText(a.error || s.error) }))
  const match = x => `${x.title || ''} ${x.status_call || ''}`.toLowerCase().includes(query.toLowerCase())
  const items = (a.data?.items || []).filter(match), spaces = (s.data?.spaces || []).filter(match)
  const section = (title, rows) => rows.length ? jsxs('section', { className: 'mt-6', children: [jsx('h2', { className: 'mb-3 text-sm font-semibold', children: title }), jsx('div', { className: 'grid gap-3', style: { gridTemplateColumns: 'repeat(auto-fill,minmax(210px,1fr))' }, children: rows.map(item => jsx(Card, { item }, item.id)) })] }) : null
  return page(jsxs('div', { children: [
    jsx('input', { className: 'mt-4 w-full rounded-lg border border-(--ui-stroke-secondary) bg-transparent p-2 text-sm', placeholder: 'Search pages, decks and Spaces', value: query, onChange: e => setQuery(e.target.value) }),
    jsx('div', { className: 'mt-3 flex gap-2', children: ['All', 'Pages', 'Spaces'].map(v => jsx('button', { type: 'button', 'aria-pressed': filter === v, className: 'rounded-full border border-(--ui-stroke-secondary) px-3 py-1 text-sm', onClick: () => setFilter(v), children: v }, v)) }),
    filter !== 'Spaces' && section('Pinned', items.filter(x => x.pinned)),
    filter !== 'Spaces' && section('Recent', items.filter(x => !x.pinned)),
    filter !== 'Pages' && spaces.length > 0 && jsxs('section', { className: 'mt-6', children: [jsx('h2', { className: 'mb-3 text-sm font-semibold', children: 'Spaces' }), jsx('div', { className: 'grid gap-2', children: spaces.map(x => jsxs('button', { type: 'button', className: 'rounded-lg border border-(--ui-stroke-secondary) p-3 text-left', onClick: () => openSpace(x.id), children: [jsx('strong', { children: x.title }), jsx('span', { className: `${muted} ml-3 text-xs`, children: x.status_call || x.status || '' })] }, x.id)) })] }),
    !((filter !== 'Spaces' && items.length) || (filter !== 'Pages' && spaces.length)) && jsx(EmptyState, { title: query ? 'No matches' : 'Nothing here yet', description: 'Ask Hermes for a page or deck; it shows up here.' })
  ] }))
}
function NavSwitch({ label, checked, onChange }) {
  const Switch = sdk?.Switch
  return jsxs('label', { className: 'flex items-center justify-between gap-4 py-2 text-sm', children: [jsx('span', { children: label }),
    Switch ? jsx(Switch, { checked, onCheckedChange: onChange, 'aria-label': label }) : jsx('input', { type: 'checkbox', checked, 'aria-label': label, onChange: e => onChange(!!e.target.checked) })] })
}
function SidebarSettings() {
  const [, bump] = useState(0)
  useEffect(() => { const f = () => bump(n => n + 1); navListeners.add(f); return () => navListeners.delete(f) }, [])
  const supported = !!prefsArea()
  return jsxs('section', { className: 'mt-10 max-w-md border-t border-(--ui-stroke-secondary) pt-4', children: [
    jsx('h2', { className: 'mb-1 text-sm font-semibold', children: 'Sidebar' }),
    jsx('p', { className: `${muted} mb-2 text-xs`, children: supported ? 'Hidden rows stay reachable from ⌘K.' : 'This version of Hermes cannot hide sidebar rows.' }),
    jsx(NavSwitch, { label: 'Show Spaces in sidebar', checked: navPrefs.showSpaces, onChange: v => setNavPref('showSpaces', v) }),
    jsx(NavSwitch, { label: 'Show Mac checker in sidebar', checked: navPrefs.showMacChecker, onChange: v => setNavPref('showMacChecker', v) })
  ] })
}
function Card({ item }) {
  const q = useQuery({ queryKey: [ID, 'thumb', item.id, item.thumb_url], queryFn: () => rest(`/desktop/items/${enc(item.id)}/thumb`), enabled: !!item.thumb_url, retry: false })
  return jsxs('button', { type: 'button', className: 'overflow-hidden rounded-xl border border-(--ui-stroke-secondary) text-left', onClick: () => go('artifact', item.id), children: [
    q.data?.data_url ? jsx('img', { src: q.data.data_url, alt: '', className: 'h-28 w-full object-cover' }) : jsx('div', { className: 'flex h-28 items-center justify-center bg-(--ui-bg-tertiary) text-2xl', children: (item.title || 'A').split(/\s+/).slice(0, 2).map(x => x[0]).join('').toUpperCase() }),
    jsxs('div', { className: 'p-3', children: [jsx('div', { className: 'font-medium', children: item.title }), item.share && jsx('span', { className: 'text-xs', children: 'Public' }), jsx('div', { className: `${muted} mt-1 text-xs`, children: `Edited ${age(item.updated_at)}` })] })
  ] })
}
function Artifact({ id }) {
  const epoch = useGatewayActivationEpoch(), profile = useValue(host.state.profile)
  const item = useQuery({ queryKey: [ID, epoch, profile, 'item', id], queryFn: () => rest(`/desktop/items/${enc(id)}`), refetchInterval: 5000 })
  const doc = useQuery({ queryKey: [ID, epoch, profile, 'doc', id, item.data?.current_version], queryFn: () => rest(`/desktop/items/${enc(id)}/document`), enabled: !!item.data, refetchInterval: 5000 })
  if (item.isLoading || doc.isLoading) return jsx(EmptyState, { title: 'Loading page…' })
  if (item.error || doc.error) return jsx(EmptyState, { title: 'Page unavailable', description: errorText(item.error || doc.error) })
  if (!item.data || !doc.data) return jsx(EmptyState, { title: 'Loading page…' })
  const open = () => ctx.os.openExternal(item.data.viewer_url)
  return jsxs('div', { className: 'flex h-full min-h-0 flex-col', children: [
    jsxs('header', { className: 'flex items-center gap-3 border-b border-(--ui-stroke-secondary) p-3', children: [jsx(Button, { onClick: () => go(), children: 'Back' }), jsx('strong', { children: item.data.title }), jsx('span', { className: `${muted} text-xs`, children: `Edited ${age(item.data.updated_at)} · v${doc.data.version}` }), jsx('span', { className: 'ml-auto' }), jsx(Button, { title: 'Comments open in the web viewer', onClick: open, children: 'Comment' }), jsx(Button, { onClick: open, children: 'Open in web' })] }),
    jsx(DocFrame, { doc: doc.data, title: item.data.title, className: 'min-h-0 w-full flex-1 border-0' })
  ] })
}
function Space({ id }) {
  const epoch = useGatewayActivationEpoch(), profile = useValue(host.state.profile)
  const theme = document.documentElement.classList.contains('dark') ? 'dark' : 'light'
  const spaces = useQuery({ queryKey: [ID, epoch, profile, 'spaces'], queryFn: () => rest('/desktop/spaces') })
  const doc = useQuery({ queryKey: [ID, epoch, profile, 'space', id, theme], queryFn: () => rest(`/desktop/spaces/${enc(id)}/document?theme=${theme}`) })
  if (doc.isLoading || spaces.isLoading) return jsx(EmptyState, { title: 'Loading space…' })
  if (doc.error || spaces.error) return jsx(EmptyState, { title: 'Space unavailable', description: errorText(doc.error || spaces.error) })
  const title = spaces.data?.spaces?.find(s => s.id === id)?.title || id
  return jsxs('div', { className: 'flex h-full min-h-0 flex-col', children: [
    jsxs('header', { className: 'flex items-center gap-3 border-b border-(--ui-stroke-secondary) p-3', children: [jsx(Button, { onClick: () => go(), children: 'Back' }), jsx('strong', { children: title }), jsx('span', { className: 'ml-auto' }), jsx(Button, { onClick: () => ctx.os.openExternal(`${spaces.data.hub_url}#/s/${enc(id)}`), children: 'Open in web' })] }),
    jsx('p', { className: `${muted} px-3 py-1 text-xs`, children: 'Ask and Approve are available in the web viewer and the Spaces plugin.' }),
    doc.data && jsx(DocFrame, { doc: doc.data, title, className: 'min-h-0 w-full flex-1 border-0' })
  ] })
}
export default {
  id: ID, name: 'Artifacts',
  register(context) {
    ctx = context
    ctx.register({ id: 'page', area: ROUTES_AREA, data: { path: BASE }, render: () => jsx(App, {}) })
    // One ordinary sidebar row (the SESSIONS | BOTS | ARTIFACTS tab slot is reserved for another plugin). Desktop v1.0.0 names its
    // own page 'Library' in the redesign (Portal) shell and 'Artifacts' in classic, so the label follows the shell
    // (<html data-shell>): Portal 'Artifacts' (the built-in row there is 'Library'), classic 'Artifact Hub' (core already has an
    // 'Artifacts' row). Re-registered when the user flips shells. The codicon stays 'library' (core's own row uses 'files').
    let navOff = [], navKey = null
    const syncNav = () => {
      const label = document.documentElement?.dataset?.shell === 'portal' ? 'Artifacts' : 'Artifact Hub'
      if (label === navKey) return
      navKey = label; navOff.forEach(f => { try { f() } catch { /* gone */ } })
      navOff = [
        ctx.register({ id: 'nav', area: SIDEBAR_NAV_AREA, data: { path: BASE, label, codicon: 'library' } }),
        ctx.register({ id: 'open', area: PALETTE_AREA, data: { id: 'artifact-hub.open', label: 'Open ' + label, keywords: ['library', 'artifacts', 'artifact hub', 'spaces', 'desk', 'pages', 'decks'], run: () => go() } })
      ].filter(f => typeof f === 'function')
    }
    syncNav()
    const shellWatch = typeof MutationObserver === 'function' && document.documentElement ? new MutationObserver(syncNav) : null
    shellWatch?.observe(document.documentElement, { attributes: true, attributeFilter: ['data-shell'] })
    ctx.onDispose?.(() => { shellWatch?.disconnect(); navOff.forEach(f => { try { f() } catch { /* gone */ } }); navOff = [] })
    loadNavPrefs(); applyNavPrefs()
    // Hidden sidebar rows stay reachable here. Spaces already registers its own 'Open Spaces' entry; Mac checker has none.
    ctx.register({ id: 'open-mac-checker', area: PALETTE_AREA, when: () => pluginOn('mac-checker'), data: { id: 'artifact-hub.open-mac-checker', label: 'Open Mac checker', keywords: ['mac', 'checker', 'mac checker', 'evidence'], run: () => host.navigate(MAC_CHECKER_ROUTE) } })
  }
}
