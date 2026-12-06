import { host, ROUTES_AREA, SIDEBAR_NAV_AREA, PALETTE_AREA, Button, EmptyState, SandboxedFrame, useQuery, useGatewayActivationEpoch, useValue } from '@hermes/plugin-sdk'
import { useEffect, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const ID = 'artifact-hub', BASE = '/artifacts', enc = encodeURIComponent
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
    ctx.register({ id: 'nav', area: SIDEBAR_NAV_AREA, data: { path: BASE, label: 'Artifacts', codicon: 'layout' } })
    ctx.register({ id: 'open', area: PALETTE_AREA, data: { id: 'artifact-hub.open', label: 'Open Artifacts', keywords: ['artifacts', 'spaces', 'desk'], run: () => go() } })
  }
}
