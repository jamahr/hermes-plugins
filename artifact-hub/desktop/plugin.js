import { host, ROUTES_AREA, PANES_AREA, PALETTE_AREA, Button, EmptyState, SandboxedFrame, useQuery, useGatewayActivationEpoch, useValue } from '@hermes/plugin-sdk'
import { useEffect, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

// BASE must not collide with a core route (/artifacts is the built-in Artifacts page): the desktop silently drops
// contributed routes whose path is reserved, so the page would never mount. One segment, plugin-namespaced.
const ID = 'artifact-hub', BASE = '/artifact-hub', enc = encodeURIComponent
let ctx
const rest = path => ctx.rest(path)
const go = (kind, id) => host.navigate(kind ? `${BASE}?${kind}=${enc(id)}` : BASE)
const muted = 'text-(--ui-text-tertiary)'
const errorText = e => e?.message || String(e)
const dataUrl = html => `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
function docUrl(doc) {
  // CSP's sandbox directive is enforced by SandboxedFrame; network restrictions
  // must be repeated as a meta policy because data: documents have no headers.
  const policy = (doc.csp || '').split(';').filter(x => !/^\s*sandbox\b/i.test(x)).join(';').trim()
  if (!policy) return dataUrl(doc.html)
  const safe = policy.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
  return dataUrl(`<meta http-equiv="Content-Security-Policy" content="${safe}">${doc.html}`)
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
  if (a.isLoading || s.isLoading) return jsx(EmptyState, { title: 'Loading artifacts…' })
  if (a.error || s.error) return jsx(EmptyState, { title: 'Artifacts unavailable', description: errorText(a.error || s.error) })
  const match = x => `${x.title || ''} ${x.status_call || ''}`.toLowerCase().includes(query.toLowerCase())
  const items = (a.data?.items || []).filter(match), spaces = (s.data?.spaces || []).filter(match)
  const section = (title, rows) => rows.length ? jsxs('section', { className: 'mt-6', children: [jsx('h2', { className: 'mb-3 text-sm font-semibold', children: title }), jsx('div', { className: 'grid gap-3', style: { gridTemplateColumns: 'repeat(auto-fill,minmax(210px,1fr))' }, children: rows.map(item => jsx(Card, { item }, item.id)) })] }) : null
  return jsxs('main', { className: 'w-full max-w-5xl overflow-auto p-8', children: [
    jsx('h1', { className: 'text-xl font-semibold', children: 'Artifacts' }),
    jsx('input', { className: 'mt-4 w-full rounded-lg border border-(--ui-stroke-secondary) bg-transparent p-2 text-sm', placeholder: 'Search artifacts and spaces', value: query, onChange: e => setQuery(e.target.value) }),
    jsx('div', { className: 'mt-3 flex gap-2', children: ['All', 'Artifacts', 'Spaces'].map(v => jsx('button', { type: 'button', 'aria-pressed': filter === v, className: 'rounded-full border border-(--ui-stroke-secondary) px-3 py-1 text-sm', onClick: () => setFilter(v), children: v }, v)) }),
    filter !== 'Spaces' && section('Pinned', items.filter(x => x.pinned)),
    filter !== 'Spaces' && section('Recent', items.filter(x => !x.pinned)),
    filter !== 'Artifacts' && spaces.length > 0 && jsxs('section', { className: 'mt-6', children: [jsx('h2', { className: 'mb-3 text-sm font-semibold', children: 'Spaces' }), jsx('div', { className: 'grid gap-2', children: spaces.map(x => jsxs('button', { className: 'rounded-lg border border-(--ui-stroke-secondary) p-3 text-left', onClick: () => go('space', x.id), children: [jsx('strong', { children: x.title }), jsx('span', { className: `${muted} ml-3 text-xs`, children: x.status_call || x.status || '' })] }, x.id)) })] }),
    !((filter !== 'Spaces' && items.length) || (filter !== 'Artifacts' && spaces.length)) && jsx(EmptyState, { title: query ? 'No matches' : 'Nothing here yet', description: 'Ask Hermes for a page or deck; it shows up here.' })
  ] })
}
function Card({ item }) {
  const q = useQuery({ queryKey: [ID, 'thumb', item.id, item.thumb_url], queryFn: () => rest(`/desktop/items/${enc(item.id)}/thumb`), enabled: !!item.thumb_url, retry: false })
  return jsxs('button', { type: 'button', className: 'overflow-hidden rounded-xl border border-(--ui-stroke-secondary) text-left', onClick: () => go('artifact', item.id), children: [
    q.data?.data_url ? jsx('img', { src: q.data.data_url, alt: '', className: 'h-28 w-full object-cover' }) : jsx('div', { className: 'flex h-28 items-center justify-center bg-(--ui-bg-tertiary) text-2xl', children: (item.title || 'A').split(/\s+/).slice(0, 2).map(x => x[0]).join('').toUpperCase() }),
    jsxs('div', { className: 'p-3', children: [jsx('div', { className: 'font-medium', children: item.title }), item.share && jsx('span', { className: 'text-xs', children: 'Public' }), jsx('div', { className: `${muted} mt-1 text-xs`, children: `Edited ${age(item.updated_at)}` })] })
  ] })
}
// ---- Sidebar tab (SESSIONS | BOTS | ARTIFACTS): compact list; every click opens the main-area route above ----
let paneVisible = null // host.paneVisibility atom (feature-detected in register); constant for the plugin's lifetime
function ago(t) {
  const ms = Date.now() - +new Date(t); if (!t || isNaN(ms)) return 'unknown'
  const m = Math.floor(ms / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  if (m < 1440) return `${Math.floor(m / 60)}h ago`
  if (m < 43200) return `${Math.floor(m / 1440)}d ago`
  return age(t)
}
const initials = t => (t || 'A').split(/\s+/).filter(Boolean).slice(0, 2).map(x => x[0]).join('').toUpperCase() || 'A'
const TONE = { good: 'bg-primary', ok: 'bg-primary', green: 'bg-primary', warn: 'bg-amber-500', amber: 'bg-amber-500', watch: 'bg-amber-500', bad: 'bg-destructive', red: 'bg-destructive', blocked: 'bg-destructive' }
const toneOf = x => TONE[String(x.status || '').toLowerCase()] || 'bg-muted-foreground/40'
const PANE_ROW = 'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-(--ui-bg-tertiary)'
const PANE_CAP = 30
function Globe() {
  return jsxs('svg', { viewBox: '0 0 16 16', width: 11, height: 11, fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, 'aria-label': 'Shared', className: muted, children: [jsx('circle', { cx: 8, cy: 8, r: 6.2 }), jsx('path', { d: 'M1.8 8h12.4M8 1.8c2 2 2 10.4 0 12.4M8 1.8c-2 2-2 10.4 0 12.4' })] })
}
function PaneItemRow({ item }) {
  const q = useQuery({ queryKey: [ID, 'thumb', item.id, item.thumb_url], queryFn: () => rest(`/desktop/items/${enc(item.id)}/thumb`), enabled: !!item.thumb_url, retry: false })
  const n = Number(item.open_comments) || 0
  return jsxs('button', { type: 'button', title: item.title, className: PANE_ROW, onClick: () => go('artifact', item.id), children: [
    q.data?.data_url ? jsx('img', { src: q.data.data_url, alt: '', className: 'h-[25px] w-10 shrink-0 rounded-[3px] border border-(--ui-stroke-secondary) object-cover' }) : jsx('div', { className: `${muted} flex h-[25px] w-10 shrink-0 items-center justify-center rounded-[3px] bg-(--ui-bg-tertiary) text-[0.62rem] font-medium`, children: initials(item.title) }),
    jsxs('div', { className: 'min-w-0 flex-1', children: [
      jsx('div', { className: 'truncate text-[0.8rem] leading-tight', children: item.title }),
      jsx('div', { className: `${muted} truncate text-[0.68rem] leading-tight`, children: `Edited ${ago(item.updated_at)}` })
    ] }),
    item.share && jsx(Globe, {}),
    n > 0 && jsx('span', { className: 'shrink-0 rounded-full bg-(--ui-bg-tertiary) px-1.5 text-[0.62rem] leading-4', title: `${n} open comment${n === 1 ? '' : 's'}`, children: n })
  ] })
}
function PaneSpaceRow({ space }) {
  const label = space.status_call || space.status || ''
  return jsxs('button', { type: 'button', title: label ? `${space.title} · ${label}` : space.title, className: PANE_ROW, onClick: () => go('space', space.id), children: [
    jsx('div', { className: `${muted} flex h-[25px] w-10 shrink-0 items-center justify-center rounded-[3px] bg-(--ui-bg-tertiary) text-[0.8rem]`, children: space.icon && String(space.icon).length <= 4 ? space.icon : initials(space.title) }),
    jsxs('div', { className: 'min-w-0 flex-1', children: [
      jsx('div', { className: 'truncate text-[0.8rem] leading-tight', children: space.title }),
      label && jsx('div', { className: `${muted} truncate text-[0.68rem] leading-tight`, children: label })
    ] }),
    jsx('span', { className: `inline-block size-1.5 shrink-0 rounded-full ${toneOf(space)}`, 'aria-label': space.status || 'status' })
  ] })
}
function ArtifactsPane() {
  const epoch = useGatewayActivationEpoch(), profile = useValue(host.state.profile)
  const visible = paneVisible ? useValue(paneVisible) : true // paneVisible is fixed at register(), so hook order is stable
  const refetchInterval = visible === false ? false : 30000
  const [query, setQuery] = useState('')
  const a = useQuery({ queryKey: [ID, epoch, profile, 'items'], queryFn: () => rest('/desktop/items'), refetchInterval })
  const s = useQuery({ queryKey: [ID, epoch, profile, 'spaces'], queryFn: () => rest('/desktop/spaces'), refetchInterval })
  const label = t => jsx('div', { className: `${muted} px-2 pb-0.5 pt-3 text-[0.64rem] font-semibold uppercase tracking-[0.12em]`, children: t })
  const note = (t, d) => jsxs('div', { className: 'px-3 py-6 text-center text-xs', children: [jsx('div', { children: t }), d && jsx('div', { className: `${muted} mt-1`, children: d })] })
  let body
  if (a.isLoading || s.isLoading) body = note('Loading artifacts…')
  else if (a.error && s.error) body = note('Artifacts unavailable', errorText(a.error))
  else {
    const q = query.trim().toLowerCase()
    const match = x => !q || `${x.title || ''} ${x.status_call || ''}`.toLowerCase().includes(q)
    const items = (a.data?.items || []).filter(match), spaces = (s.data?.spaces || []).filter(match)
    const pinned = items.filter(x => x.pinned), recent = items.filter(x => !x.pinned)
    const shown = q ? recent : recent.slice(0, PANE_CAP)
    const itemSection = (title, rows) => rows.length ? jsxs('section', { children: [label(title), rows.map(item => jsx(PaneItemRow, { item }, item.id))] }) : null
    body = jsxs('div', { children: [
      (a.error || s.error) && jsx('div', { className: `${muted} px-2 pt-2 text-[0.68rem]`, children: `Some data unavailable: ${errorText(a.error || s.error)}` }),
      itemSection('Pinned', pinned), itemSection('Recent', shown),
      !q && recent.length > shown.length && jsx('div', { className: `${muted} px-2 py-1 text-[0.68rem]`, children: `${recent.length - shown.length} more in Open all` }),
      spaces.length > 0 && jsxs('section', { children: [label('Spaces'), spaces.map(x => jsx(PaneSpaceRow, { space: x }, x.id))] }),
      !items.length && !spaces.length && note(q ? 'No matches' : 'Nothing here yet', q ? '' : 'Ask Hermes for a page or deck; it shows up here.')
    ] })
  }
  return jsxs('div', { className: 'flex h-full min-h-0 flex-col text-(--ui-text-primary)', children: [
    jsx('input', { type: 'search', 'aria-label': 'Search artifacts and spaces', className: 'mx-2 mt-2 shrink-0 rounded-md border border-(--ui-stroke-secondary) bg-transparent px-2 py-1 text-xs', placeholder: 'Search artifacts', value: query, onChange: e => setQuery(e.target.value) }),
    jsx('div', { className: 'min-h-0 flex-1 overflow-y-auto px-1 pb-2', children: body }),
    jsx('button', { type: 'button', className: `${muted} shrink-0 border-t border-(--ui-stroke-secondary) px-3 py-2 text-left text-xs hover:text-(--ui-text-primary)`, onClick: () => go(), children: 'Open all' })
  ] })
}
function Artifact({ id }) {
  const epoch = useGatewayActivationEpoch(), profile = useValue(host.state.profile)
  const item = useQuery({ queryKey: [ID, epoch, profile, 'item', id], queryFn: () => rest(`/desktop/items/${enc(id)}`), refetchInterval: 5000 })
  const doc = useQuery({ queryKey: [ID, epoch, profile, 'doc', id, item.data?.current_version], queryFn: () => rest(`/desktop/items/${enc(id)}/document`), enabled: !!item.data, refetchInterval: 5000 })
  if (item.isLoading || doc.isLoading) return jsx(EmptyState, { title: 'Loading artifact…' })
  if (item.error || doc.error) return jsx(EmptyState, { title: 'Artifact unavailable', description: errorText(item.error || doc.error) })
  if (!item.data || !doc.data) return jsx(EmptyState, { title: 'Loading artifact…' })
  const open = () => ctx.os.openExternal(item.data.viewer_url)
  return jsxs('div', { className: 'flex h-full min-h-0 flex-col', children: [
    jsxs('header', { className: 'flex items-center gap-3 border-b border-(--ui-stroke-secondary) p-3', children: [jsx(Button, { onClick: () => go(), children: 'Back' }), jsx('strong', { children: item.data.title }), jsx('span', { className: `${muted} text-xs`, children: `Edited ${age(item.data.updated_at)} · v${doc.data.version}` }), jsx('span', { className: 'ml-auto' }), jsx(Button, { title: 'Comments open in the web viewer', onClick: open, children: 'Comment' }), jsx(Button, { onClick: open, children: 'Open in web' })] }),
    jsx(SandboxedFrame, { src: docUrl(doc.data), title: item.data.title, sandbox: 'allow-scripts', className: 'min-h-0 w-full flex-1 border-0' })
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
    doc.data && jsx(SandboxedFrame, { src: docUrl(doc.data), title, sandbox: 'allow-scripts', className: 'min-h-0 w-full flex-1 border-0' })
  ] })
}
export default {
  id: ID, name: 'Artifacts',
  register(context) {
    ctx = context
    ctx.register({ id: 'page', area: ROUTES_AREA, data: { path: BASE }, render: () => jsx(App, {}) })
    // A tab in the sessions zone (SESSIONS | BOTS | ARTIFACTS), the same contract the Bots pane uses. hideOnly: no
    // Close (closing a plugin's only pane would disable the plugin); hide/show lives in the zone menu and ⌘K.
    paneVisible = typeof host.paneVisibility === 'function' ? host.paneVisibility(`${ID}:pane`) : null
    ctx.register({
      id: 'pane', area: PANES_AREA, title: 'Artifacts',
      data: {
        placement: 'left', width: '260px', collapsible: true, hideOnly: true,
        tabTitle: () => 'Artifacts', tabTitleText: () => 'Artifacts',
        dock: { pane: 'sessions', pos: 'center', enforce: true }
      },
      render: () => jsx(ArtifactsPane, {})
    })
    ctx.register({ id: 'open', area: PALETTE_AREA, data: { id: 'artifact-hub.open', label: 'Open Artifacts', keywords: ['artifacts', 'spaces', 'desk'], run: () => go() } })
  }
}
