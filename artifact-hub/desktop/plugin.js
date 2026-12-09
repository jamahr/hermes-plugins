import * as sdk from '@hermes/plugin-sdk'
import { host, ROUTES_AREA, SIDEBAR_NAV_AREA, PALETTE_AREA, Badge, Button, Codicon, ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, EmptyState, Input, SandboxedFrame, SearchField, SegmentedControl, Tabs, TabsList, TabsTrigger, useQuery, useQueryClient, useGatewayActivationEpoch, useValue } from '@hermes/plugin-sdk'
import { useEffect, useMemo, useRef, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

// BASE must not collide with a core route (/artifacts is the built-in Artifacts page): the desktop silently drops
// contributed routes whose path is reserved, so the page would never mount. One segment, plugin-namespaced.
const ID = 'artifact-hub', BASE = '/artifact-hub', enc = encodeURIComponent
let ctx
const rest = (path, opts) => ctx.rest(path, opts)
const go = (kind, id) => host.navigate(kind ? `${BASE}?${kind}=${enc(id)}` : BASE)
// A page inside a deliverable: #/artifact-hub?d=<deliverable id>&p=<page id>
const go2 = (did, pid) => host.navigate(`${BASE}?d=${enc(did)}${pid ? `&p=${enc(pid)}` : ''}`)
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
const PAGE_TABS_MAX = 6   // up to this many pages: a tab strip; more: previous/next + a numbered page list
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
  // d = a deliverable (p = the page to show, default its cover); artifact = one page's own link, opened inside its deliverable
  const d = params.get('d'), p = params.get('p'), a = params.get('artifact'), s = params.get('space')
  return d ? jsx(Deliverable, { did: d, pid: p, key: d }) : a ? jsx(Artifact, { id: a, key: a }) : s ? jsx(Space, { id: s, key: s }) : jsx(Home, {})
}
// ---- Mutations: the page's own REST routes, then every ID query is refetched ----
function useAct() {
  const qc = useQueryClient()
  return async (path, opts) => {
    try { const r = await rest(path, opts); qc.invalidateQueries({ queryKey: [ID] }); return r } catch (e) { host.notify?.({ kind: 'error', message: errorText(e) }); return null }
  }
}
const pagesLabel = n => `${n} ${n === 1 ? 'page' : 'pages'}`
function Home() {
  const epoch = useGatewayActivationEpoch(), profile = useValue(host.state.profile)
  const [query, setQuery] = useState(''), [filter, setFilter] = useState('All')
  const a = useQuery({ queryKey: [ID, epoch, profile, 'deliverables'], queryFn: () => rest('/desktop/deliverables'), refetchInterval: 30000 })
  const s = useQuery({ queryKey: [ID, epoch, profile, 'spaces'], queryFn: () => rest('/desktop/spaces'), refetchInterval: 30000 })
  const page = body => jsxs('main', { className: 'w-full max-w-5xl overflow-auto p-8', children: [jsx('h1', { className: 'text-xl font-semibold', children: 'Artifacts' }), body, jsx(SidebarSettings, {})] })
  if (a.isLoading || s.isLoading) return page(jsx(EmptyState, { title: 'Loading Artifacts…' }))
  if (a.error || s.error) return page(jsx(EmptyState, { title: 'Artifacts unavailable', description: errorText(a.error || s.error) }))
  const q = query.trim().toLowerCase()
  // a deliverable matches by its own title, its project, or the title of any page inside it
  const matchD = d => !q || `${d.title || ''} ${d.project || ''}`.toLowerCase().includes(q) || (d.pages || []).some(p => String(p.title || '').toLowerCase().includes(q))
  const matchS = x => !q || `${x.title || ''} ${x.status_call || ''}`.toLowerCase().includes(q)
  const items = (a.data?.deliverables || []).filter(matchD), spaces = (s.data?.spaces || []).filter(matchS)
  const section = (title, rows) => rows.length ? jsxs('section', { className: 'mt-6', children: [jsx('h2', { className: 'mb-3 text-sm font-semibold', children: title }), jsx('div', { className: 'grid gap-3', style: { gridTemplateColumns: 'repeat(auto-fill,minmax(210px,1fr))' }, children: rows.map(del => jsx(DeliverableCard, { del, q }, del.id)) })] }) : null
  return page(jsxs('div', { children: [
    jsx(SearchField, { containerClassName: 'mt-4 w-full', placeholder: 'Search artifacts, pages and Spaces', value: query, onChange: setQuery, variant: 'box', escapeClears: true, 'aria-label': 'Search artifacts' }),
    jsx(SegmentedControl, { className: 'mt-3', sizing: 'content', value: filter, onChange: setFilter, options: ['All', 'Pages', 'Spaces'].map(id => ({ id, label: id })) }),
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
// One card per deliverable: the cover's thumbnail, the deliverable's title, "N pages", edited time; its ⋯ menu sits on the corner.
function DeliverableCard({ del, q }) {
  const thumb = useQuery({ queryKey: [ID, 'thumb', del.cover_id, del.thumb_url], queryFn: () => rest(`/desktop/items/${enc(del.cover_id)}/thumb`), enabled: !!del.thumb_url, retry: false })
  const multi = del.page_count > 1
  const hits = q && !String(del.title || '').toLowerCase().includes(q) ? (del.pages || []).filter(p => String(p.title || '').toLowerCase().includes(q)) : []
  const stack = multi ? { boxShadow: '4px 4px 0 -1px var(--ui-bg-tertiary), 4px 4px 0 0 var(--ui-stroke-secondary), 8px 8px 0 -1px var(--ui-bg-tertiary), 8px 8px 0 0 var(--ui-stroke-secondary)', marginRight: 8, marginBottom: 8 } : undefined
  return jsxs('div', { className: 'relative', 'data-deliverable': del.id, children: [
    jsxs('button', { type: 'button', style: stack, className: 'w-full overflow-hidden rounded-xl border border-(--ui-stroke-secondary) text-left', onClick: () => go('d', del.id), children: [
      thumb.data?.data_url ? jsx('img', { src: thumb.data.data_url, alt: '', className: 'h-28 w-full object-cover' }) : jsx('div', { className: 'flex h-28 items-center justify-center bg-(--ui-bg-tertiary) text-2xl', children: (del.title || 'A').split(/\s+/).slice(0, 2).map(x => x[0]).join('').toUpperCase() }),
      jsxs('div', { className: 'p-3', children: [
        jsxs('div', { className: 'flex items-start gap-2', children: [jsx('div', { className: 'min-w-0 flex-1 font-medium', children: del.title }), multi && jsx(Badge, { variant: 'default', size: 'xs', children: pagesLabel(del.page_count) })] }),
        del.share && jsx('span', { className: 'text-xs', children: 'Public' }),
        jsx('div', { className: `${muted} mt-1 text-xs`, children: `${multi ? pagesLabel(del.page_count) + ' · ' : ''}Edited ${age(del.updated_at)}` }),
        hits.length > 0 && jsx('div', { className: `${muted} mt-1 truncate text-xs`, 'data-match': 'page', children: `Page: ${hits.slice(0, 2).map(p => p.title).join(', ')}${hits.length > 2 ? ` +${hits.length - 2}` : ''}` })
      ] })
    ] }),
    del.pinned && jsx('span', { className: 'absolute left-2 top-2 rounded bg-(--ui-bg-tertiary) p-1', 'aria-label': 'Pinned', title: 'Pinned', children: jsx(Codicon, { name: 'pinned' }) }),
    jsx('div', { className: 'absolute right-1 top-1', children: jsx(ArtifactMenu, { del }) })
  ] })
}
// The deliverable menu (Rename, Pin, Archive) with its two dialogs. `trigger` replaces the default ⋯ button; `inView` drops Open.
function ArtifactMenu({ del, trigger, inView }) {
  const act = useAct()
  const [dlg, setDlg] = useState(null), [name, setName] = useState(del.title)
  const patch = body => act(`/desktop/deliverables/${enc(del.id)}`, { method: 'PATCH', body })
  const save = async () => { const t = name.trim(); if (t && t !== del.title) await patch({ title: t }); setDlg(null) }
  return jsxs('span', { className: 'contents', children: [
    jsxs(DropdownMenu, { children: [
      jsx(DropdownMenuTrigger, { asChild: true, children: trigger || jsx(Button, { variant: 'ghost', size: 'sm', 'aria-label': `Actions for ${del.title}`, title: 'Actions', children: jsx(Codicon, { name: 'ellipsis' }) }) }),
      jsxs(DropdownMenuContent, { align: 'end', children: [
        !inView && jsx(DropdownMenuItem, { onSelect: () => go('d', del.id), children: 'Open' }),
        jsx(DropdownMenuItem, { onSelect: () => patch({ pinned: !del.pinned }), children: del.pinned ? 'Unpin' : 'Pin' }),
        jsx(DropdownMenuItem, { onSelect: () => { setName(del.title); setDlg('rename') }, children: 'Rename' }),
        jsx(DropdownMenuSeparator, {}),
        jsx(DropdownMenuItem, { onSelect: () => setDlg('archive'), children: 'Archive' })
      ] })
    ] }),
    jsx(Dialog, { open: dlg === 'rename', onOpenChange: o => { if (!o) setDlg(null) }, children: jsxs(DialogContent, { children: [
      jsxs(DialogHeader, { children: [jsx(DialogTitle, { children: 'Rename' }), jsx(DialogDescription, { children: 'The name shown on the Artifacts page. Its pages keep their own titles.' })] }),
      jsx(Input, { value: name, 'aria-label': 'Title', onChange: e => setName(e.target.value), onKeyDown: e => { if (e.key === 'Enter') save() } }),
      jsxs(DialogFooter, { children: [jsx(Button, { variant: 'outline', onClick: () => setDlg(null), children: 'Cancel' }), jsx(Button, { onClick: save, children: 'Save' })] })
    ] }) }),
    jsx(ConfirmDialog, { open: dlg === 'archive', onClose: () => setDlg(null), destructive: true, title: 'Archive this artifact?', confirmLabel: 'Archive',
      description: `“${del.title}” (${pagesLabel(del.page_count)}) leaves the Artifacts page. You can restore it from the web viewer's Archived list.`,
      onConfirm: async () => { await patch({ archived: true }); if (inView) go() } })
  ] })
}
// Pick another deliverable to move a page into.
function MoveDialog({ item, onClose }) {
  const act = useAct()
  const epoch = useGatewayActivationEpoch(), profile = useValue(host.state.profile)
  const [q, setQ] = useState('')
  const list = useQuery({ queryKey: [ID, epoch, profile, 'deliverables'], queryFn: () => rest('/desktop/deliverables') })
  const ql = q.trim().toLowerCase()
  const rows = (list.data?.deliverables || []).filter(d => d.id !== item.deliverable?.id && (!ql || String(d.title).toLowerCase().includes(ql) || (d.pages || []).some(p => String(p.title || '').toLowerCase().includes(ql))))
  const move = async d => {
    const r = await act(`/desktop/items/${enc(item.id)}/move`, { method: 'POST', body: { deliverable: d.id } })
    onClose(); if (r) go2(r.id, item.id)
  }
  return jsx(Dialog, { open: true, onOpenChange: o => { if (!o) onClose() }, children: jsxs(DialogContent, { children: [
    jsxs(DialogHeader, { children: [jsx(DialogTitle, { children: 'Move to…' }), jsx(DialogDescription, { children: `Move “${item.title}” into another artifact. Its link, versions and comments stay with the page.` })] }),
    jsx(SearchField, { placeholder: 'Search artifacts', value: q, onChange: setQ, variant: 'box', escapeClears: true, 'aria-label': 'Search artifacts' }),
    jsx('div', { className: 'flex max-h-72 flex-col gap-1 overflow-auto', children: list.isLoading ? jsx(EmptyState, { title: 'Loading…' }) : rows.length ? rows.map(d => jsxs(Button, { variant: 'ghost', className: 'justify-between', 'data-did': d.id, onClick: () => move(d), children: [jsx('span', { className: 'truncate', children: d.title }), jsx('span', { className: `${muted} text-xs`, children: pagesLabel(d.page_count) })] }, d.id)) : jsx(EmptyState, { title: 'No other artifact', description: 'Nothing to move this page into.' }) }),
    jsx(DialogFooter, { children: jsx(Button, { variant: 'outline', onClick: onClose, children: 'Cancel' }) })
  ] }) })
}
// ArrowLeft / ArrowRight outside text fields step through the pages (the Tabs strip handles them itself when focused).
function PageKeys({ did, pages, cur }) {
  useEffect(() => {
    const f = e => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
      const t = e.target
      if (t?.closest?.('input, textarea, select, [contenteditable], [role="dialog"], [role="tablist"], [role="menu"]')) return
      const i = pages.findIndex(p => p.id === cur), j = i + (e.key === 'ArrowRight' ? 1 : -1)
      if (i >= 0 && j >= 0 && j < pages.length) { e.preventDefault(); go2(did, pages[j].id) }
    }
    window.addEventListener('keydown', f)
    return () => window.removeEventListener('keydown', f)
  }, [did, pages, cur])
  return null
}
// Many pages: previous / next around a menu that lists every page, numbered, with its full title (arrow keys: PageKeys).
function PageList({ d, cur }) {
  const i = Math.max(0, d.pages.findIndex(p => p.id === cur)), p = d.pages[i], n = d.pages.length
  const step = k => { const j = i + k; if (j >= 0 && j < n) go2(d.id, d.pages[j].id) }
  return jsxs('nav', { 'aria-label': `Pages of ${d.title}`, className: 'flex items-center gap-2 border-b border-(--ui-stroke-secondary) px-3 py-2', children: [
    jsx(Button, { variant: 'ghost', size: 'sm', 'aria-label': 'Previous page', title: 'Previous page (←)', disabled: i <= 0, onClick: () => step(-1), children: jsx(Codicon, { name: 'chevron-left' }) }),
    jsxs(DropdownMenu, { children: [
      jsx(DropdownMenuTrigger, { asChild: true, children: jsxs(Button, { variant: 'outline', size: 'sm', className: 'min-w-0 max-w-xl flex-1 justify-start gap-2', title: p.title, 'aria-label': `Page ${i + 1} of ${n}: ${p.title}. Choose a page`, 'data-page-list': '1', children: [jsx('span', { className: `${muted} text-xs tabular-nums`, children: i + 1 }), jsx('span', { className: 'truncate', children: p.title }), jsx(Codicon, { name: 'chevron-down' })] }) }),
      jsx(DropdownMenuContent, { align: 'start', className: 'max-h-96 w-[34rem] max-w-[90vw] overflow-y-auto', children: d.pages.map((q, k) => jsxs(DropdownMenuItem, { 'data-page': q.id, 'aria-current': q.id === cur ? 'page' : undefined, className: q.id === cur ? 'font-semibold' : '', onSelect: () => go2(d.id, q.id), children: [jsx('span', { className: `${muted} w-6 shrink-0 text-xs tabular-nums`, children: k + 1 }), jsx('span', { className: 'min-w-0 flex-1 whitespace-normal break-words', children: q.title }), q.is_cover && jsx(Badge, { variant: 'muted', size: 'xs', children: 'Cover' }), q.id === cur && jsx(Codicon, { name: 'check' })] }, q.id)) })
    ] }),
    jsx(Button, { variant: 'ghost', size: 'sm', 'aria-label': 'Next page', title: 'Next page (→)', disabled: i >= n - 1, onClick: () => step(1), children: jsx(Codicon, { name: 'chevron-right' }) }),
    jsx('span', { className: `${muted} text-xs`, 'aria-live': 'polite', children: `${i + 1} of ${n}` })
  ] })
}
function PageMenu({ del, item, cover }) {
  const act = useAct()
  const [moving, setMoving] = useState(false)
  const multi = del.pages.length > 1
  const done = r => { if (r) go2(r.id, item.id) }
  return jsxs('span', { className: 'contents', children: [
    jsxs(DropdownMenu, { children: [
      jsx(DropdownMenuTrigger, { asChild: true, children: jsxs(Button, { variant: 'ghost', size: 'sm', title: 'Actions for this page', 'aria-label': 'Page actions', children: [jsx(Codicon, { name: 'file' }), jsx('span', { className: 'ml-1 text-xs', children: 'Page' })] }) }),
      jsxs(DropdownMenuContent, { align: 'end', children: [
        jsx(DropdownMenuItem, { onSelect: () => setMoving(true), children: 'Move to…' }),
        multi && jsx(DropdownMenuItem, { onSelect: async () => done(await act(`/desktop/items/${enc(item.id)}/move`, { method: 'POST', body: { split: true } })), children: 'Split out' }),
        multi && item.id !== cover && jsx(DropdownMenuItem, { onSelect: async () => done(await act(`/desktop/deliverables/${enc(del.id)}`, { method: 'PATCH', body: { cover: item.id } })), children: 'Set as cover' })
      ] })
    ] }),
    moving && jsx(MoveDialog, { item: Object.assign({}, item, { deliverable: { id: del.id } }), onClose: () => setMoving(false) })
  ] })
}
// A page link (#…?artifact=<page id>) opens that page inside its deliverable.
function Artifact({ id }) {
  const epoch = useGatewayActivationEpoch(), profile = useValue(host.state.profile)
  const item = useQuery({ queryKey: [ID, epoch, profile, 'item', id], queryFn: () => rest(`/desktop/items/${enc(id)}`) })
  if (item.isLoading) return jsx(EmptyState, { title: 'Loading page…' })
  if (item.error) return jsx(EmptyState, { title: 'Page unavailable', description: errorText(item.error) })
  if (!item.data) return jsx(EmptyState, { title: 'Loading page…' })
  return jsx(Deliverable, { did: item.data.deliverable?.id || `d-${id}`, pid: id })
}
// Opening a deliverable opens its cover (or ?p=<page>) with a page switcher (Tabs: arrow keys move between pages).
function Deliverable({ did, pid }) {
  const epoch = useGatewayActivationEpoch(), profile = useValue(host.state.profile)
  const del = useQuery({ queryKey: [ID, epoch, profile, 'deliverable', did], queryFn: () => rest(`/desktop/deliverables/${enc(did)}`), refetchInterval: 5000 })
  const cur = del.data ? (del.data.pages.some(p => p.id === pid) ? pid : del.data.cover_id) : null
  const item = useQuery({ queryKey: [ID, epoch, profile, 'item', cur], queryFn: () => rest(`/desktop/items/${enc(cur)}`), enabled: !!cur, refetchInterval: 5000 })
  const doc = useQuery({ queryKey: [ID, epoch, profile, 'doc', cur, item.data?.current_version], queryFn: () => rest(`/desktop/items/${enc(cur)}/document`), enabled: !!item.data, refetchInterval: 5000 })
  if (del.isLoading || item.isLoading || doc.isLoading) return jsx(EmptyState, { title: 'Loading page…' })
  if (del.error || item.error || doc.error) return jsx(EmptyState, { title: 'Page unavailable', description: errorText(del.error || item.error || doc.error) })
  if (!del.data || !item.data || !doc.data) return jsx(EmptyState, { title: 'Loading page…' })
  const d = del.data, multi = d.pages.length > 1
  const open = () => ctx.os.openExternal(item.data.viewer_url)
  return jsxs('div', { className: 'flex h-full min-h-0 flex-col', children: [
    jsxs('header', { className: 'flex items-center gap-3 border-b border-(--ui-stroke-secondary) p-3', children: [jsx(Button, { onClick: () => go(), children: 'Back' }), jsx('strong', { children: d.title }),
      jsx('span', { className: `${muted} text-xs`, children: `${multi ? item.data.title + ' · ' : ''}Edited ${age(item.data.updated_at)} · v${doc.data.version}` }),
      jsx('span', { className: 'ml-auto' }),
      jsx(ArtifactMenu, { del: d, inView: true, trigger: jsxs(Button, { variant: 'ghost', size: 'sm', title: 'Actions for this artifact', 'aria-label': 'Artifact actions', children: [jsx(Codicon, { name: 'ellipsis' }), jsx('span', { className: 'ml-1 text-xs', children: 'Artifact' })] }) }),
      jsx(PageMenu, { del: d, item: item.data, cover: d.cover_id }),
      jsx(Button, { title: 'Comments open in the web viewer', onClick: open, children: 'Comment' }), jsx(Button, { onClick: open, children: 'Open in web' })] }),
    multi && (d.pages.length > PAGE_TABS_MAX ? jsx(PageList, { d, cur }) : jsx(Tabs, { value: cur, onValueChange: id => go2(d.id, id), className: 'border-b border-(--ui-stroke-secondary) px-3 py-2', children: jsx(TabsList, { className: 'h-auto max-w-full justify-start overflow-x-auto', 'aria-label': `Pages of ${d.title}`, children: d.pages.map((p, i) => jsxs(TabsTrigger, { value: p.id, title: `${i + 1}. ${p.title}`, className: 'max-w-56 shrink-0 gap-1', ref: el => { if (el && p.id === cur && el.scrollIntoView) el.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, children: [jsx('span', { className: `${muted} text-xs tabular-nums`, children: i + 1 }), p.is_cover && jsx(Badge, { variant: 'muted', size: 'xs', children: 'Cover' }), jsx('span', { className: 'truncate', children: p.title })] }, p.id)) }) })),
    multi && jsx(PageKeys, { did: d.id, pages: d.pages, cur }),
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
