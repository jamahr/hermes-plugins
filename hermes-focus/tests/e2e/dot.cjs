// Status dot + icon alignment in the REAL Desktop renderer (hermes webapp): the SDK's own SessionStatusDot in every card's lead cell,
// moved in by the engine's slot adoption, under real React 19 and the host's real stores.
//   usage: node dot.cjs [--dark] [--touch]
//
// What is REAL here: the host's React, the host's SessionStatusDot, the host's unread store (the SDK's own markSessionUnreadFinished /
// ackStoredSessionId + forgetSessionUnread, called from the page) - so two dot states are driven for real: unread (emerald, "Finished - unread") and idle (read).
// What is NOT reachable from a plugin and so is not driven here: needs-input, working, stalled, background and draft (they need live
// session events; the host exports no writer for them). Those five are covered only by the renderer suite's STUBBED dot and by the design
// study's measurements of the host's class table. The Sessions list is the machine's own (the host lists its real state.db); the cards are
// synthetic chats from the plugin's test API, so the host's stores learn of them only through the SDK calls below.
const L = require('./lib.cjs')
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert')
const arg = n => process.argv.includes('--' + n)
const DARK = arg('dark'), TOUCH = arg('touch'), TAG = TOUCH ? 'touch' : DARK ? 'dark' : 'light', PORT = 9450 + (DARK ? 1 : 0) + (TOUCH ? 2 : 0)
const EXPECTED_STEPS = 11
const results = []
let shotF = null
async function step(name, fn) {
  try { await fn(); results.push({ step: name, pass: true }); console.log('PASS', name) } catch (e) {
    if (shotF) await shotF('fail-' + name.split(' ')[0]).catch(() => {})
    results.push({ step: name, pass: false, error: String(e.message || e).replace(/\s+/g, ' ').slice(0, 700) }); console.log('FAIL', name, '::', String(e.message || e).replace(/\s+/g, ' ').slice(0, 700))
  }
}

// run in the page: is this element's React owner the host's own SessionStatusDot, for this stored id?
const FIBER = `(el, id) => {
  const k = Object.keys(el).find(k => k.startsWith('__reactFiber$')); if (!k) return 'no react fiber on the dot'
  for (let f = el[k], i = 0; f && i < 8; f = f.return, i++) if (f.type === window.__HERMES_PLUGIN_SDK__.SessionStatusDot) return f.memoizedProps.storedSessionId === id ? 'ok' : 'wrong id ' + f.memoizedProps.storedSessionId
  return 'not the SDK component'
}`

;(async () => {
  L.preflight('dot')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-e2e-')), state = path.join(dir, 'state.json')
  const web = await L.startWebapp(state), be = await L.startBackend(state, PORT, 0)
  const { browser, context, page, errors } = await L.openPage(web.url, { backendPort: PORT, dark: DARK, touch: TOUCH, viewport: { width: 1280, height: 800 } })
  const S = n => L.shot(page, `${TAG}-dot-${n}`)
  shotF = S
  const warns = []
  page.on('console', m => { if (m.type() === 'warning' && /react|key|removeChild|NotFound|hydrat/i.test(m.text())) warns.push(m.text().slice(0, 200)) })
  const api = async (m, p, b) => { const r = await fetch(`http://127.0.0.1:${PORT}/api/plugins/hermes-focus${p}`, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); return r.json() }
  const card = id => page.locator(`.hf-card[data-id="${id}"]:not(.ghost)`)
  let ids = [], sessionsX = null, sessionsDots = []
  const GONE = '20990101_000000_gone00'
  const dotInfo = id => page.evaluate(([id, fiber]) => {
    const c = document.querySelector(`.hf-card[data-id="${id}"]:not(.ghost)`); if (!c) return { card: false }
    const lead = c.querySelector('.hf-lead'), w = c.querySelector('[data-hf-dotw]'), dot = w && w.firstElementChild
    return { card: true, slot: !!c.querySelector('[data-hf-slot]'), n: c.querySelectorAll('[data-hf-dotw]').length, inLead: !!w && w.parentElement === lead, html: dot ? dot.outerHTML.replace(/ style="[^"]*"/g, '') : null, sdk: dot ? eval('(' + fiber + ')')(dot, id) : null, label: c.getAttribute('aria-label'), title: c.getAttribute('title'), leadW: lead.getBoundingClientRect().width, leadClass: lead.className, dwOp: w ? getComputedStyle(w).opacity : null, gbOp: getComputedStyle(c.querySelector('.hf-gb')).opacity }
  }, [id, FIBER])
  const drag = async (id, dest, o = {}) => { // start on the lead cell (the handle), end over the destination section header
    const lb = await card(id).locator('.hf-lead').boundingBox(), hb = await page.locator(`.hf-sec[data-sec="${dest}"] .hf-sech`).boundingBox()
    const sx = lb.x + lb.width / 2, sy = lb.y + Math.min(lb.height / 2, 12), tx = hb.x + hb.width / 2, ty = hb.y + hb.height / 2
    if (TOUCH) {
      const cdp = o.cdp || (o.cdp = await context.newCDPSession(page))
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: sx, y: sy }] })
      for (let i = 1; i <= 10; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: sx + (tx - sx) * i / 10, y: sy + (ty - sy) * i / 10 }] }); await page.waitForTimeout(25) }
      return { end: () => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }) }
    }
    await page.mouse.move(sx, sy); await page.mouse.down(); await page.mouse.move(sx + 6, sy + 6, { steps: 3 }); await page.mouse.move(tx, ty, { steps: 12 })
    return { end: () => page.mouse.up() }
  }
  try {
    await page.waitForTimeout(5000); await L.verifyHost(page, web.url)
    // the Desktop's own Sessions list first: where its row titles start, and the dots its rows draw
    await page.getByRole('tab', { name: /^sessions$/i }).first().click(); await page.waitForTimeout(1500)
    const sx = await page.evaluate(() => {
      const rb = document.querySelector('[data-slot=row-button]'); const t = rb && Array.from(rb.querySelectorAll('*')).find(e => e.children.length === 0 && e.textContent.trim())
      const dots = Array.from(document.querySelectorAll('[data-hermes-context-menu-trigger] span.flex.items-center.gap-0\\.5')).filter(e => e.firstElementChild && /rounded-full/.test(e.firstElementChild.className)).map(e => e.outerHTML.replace(/ style="[^"]*"/g, ''))
      return { x: t ? t.getBoundingClientRect().left : null, dots: Array.from(new Set(dots)), rows: document.querySelectorAll('[data-slot=row-button]').length }
    })
    sessionsX = sx.x; sessionsDots = sx.dots; console.log('SESSIONS_TITLE_X', sessionsX, 'rows', sx.rows, 'distinct dot shapes in rows', sessionsDots.length)
    await (await L.focusTab(page)).click(); await page.locator('.hf-root').waitFor({ timeout: 15000 })
    assert.equal(await page.locator('.hf-root').evaluate(e => e.classList.contains('hf-touchy')), TOUCH, 'touch mode matches the run')
    const ss = (await api('GET', '/desktop/sessions?limit=12')).sessions; ids = ss.map(s => s.id)
    const now = Date.now(), H = 3600000, D = 86400000
    const base = (id, o) => Object.assign({ id, status: 'now', note: null, until: null, review: null, returned_at: null, added_at: now, moved_at: now, summary: null, prev: null }, o)
    const sum = t => ({ text: t, generated_at: now, msg_count: 1000000 })
    const items = {}
    const put = (i, o) => { items[ss[i].id] = base(ss[i].id, o) }
    put(0, { status: 'now', summary: sum('Comparing Q3 spend against plan') }); put(1, { status: 'now', returned_at: now - 40 * 60000, summary: sum('Returned from snooze') }); put(2, { status: 'now', summary: sum('Replace the fixed sleep in the login test') })
    put(3, { status: 'waiting', note: 'Feedback from the finance team on the revised forecast and the variance notes', summary: sum('First-week checklist for a new analyst') })
    put(4, { status: 'snoozed', until: now + 3 * H, summary: sum('Meal plan for the week') }); put(5, { status: 'backlog', note: 'After the budget draft is reviewed by the whole team', review: new Date(new Date().setHours(9, 0, 0, 0)).getTime(), summary: sum('Offsite agenda draft') })
    items[GONE] = base(GONE, { status: 'waiting', note: 'A reply' })
    fs.writeFileSync(state, JSON.stringify({ version: 1, rev: 5, items, removed: {} }))
    await page.evaluate(() => window.dispatchEvent(new Event('focus'))); await page.waitForTimeout(1800)
    for (const s of ['now', 'waiting', 'snoozed', 'backlog']) { if (await page.locator(`.hf-sec[data-sec="${s}"]`).evaluate(e => e.classList.contains('closed'))) await page.locator(`.hf-sec[data-sec="${s}"] .hf-tgl`).click() }
    await page.mouse.move(900, 700); await page.waitForTimeout(500)
    const [A, B, C, W, SN, BK] = ids

    await step('1 every visible card has exactly one dot, in the host\'s 14 px row lead, and it is the SDK\'s own SessionStatusDot for the card\'s stored id', async () => {
      const cards = await page.locator('.hf-card:not(.ghost)').evaluateAll(cs => cs.map(c => ({ id: c.dataset.id, gone: c.classList.contains('gone') })))
      assert.equal(cards.length, 7, 'six chats plus the deleted one are drawn')
      const live = cards.filter(c => !c.gone); assert.equal(live.length, 6)
      for (const c of live) {
        const d = await dotInfo(c.id)
        assert.deepEqual([d.slot, d.n, d.inLead], [true, 1, true], `${c.id}: ${JSON.stringify(d)}`); assert.equal(d.sdk, 'ok', `${c.id}: the dot's React owner: ${d.sdk}`)
        assert.ok(d.leadClass.includes('size-3.5') && d.leadClass.startsWith(await page.evaluate(() => window.__HERMES_PLUGIN_SDK__.SIDEBAR_ROW_LEAD)), 'lead has the SDK\'s SIDEBAR_ROW_LEAD classes: ' + d.leadClass)
        assert.ok(Math.abs(d.leadW - (TOUCH ? 28 : 14)) < 0.6, 'lead width ' + d.leadW)
      }
      const total = await page.evaluate(() => ({ dots: document.querySelectorAll('.hf-root [data-hf-dotw]').length, boxes: document.querySelectorAll('[data-hf-dots] > [data-hf-dotbox]').length, handMade: document.querySelectorAll('.hf-root .rounded-full, .hf-root [class*="size-1"]').length - document.querySelectorAll('.hf-root [data-hf-dotw] .rounded-full').length }))
      assert.deepEqual([total.dots, total.boxes, total.handMade], [6, 6, 0], JSON.stringify(total))
      console.log('DOT_COUNT visible cards 7, live 6, dots in cards', total.dots, 'holder boxes', total.boxes)
    })

    await step('2 the card title starts at the same x as a Sessions row title (measured)', async () => {
      const fx = await page.evaluate(() => { const t = document.querySelector('.hf-card:not(.ghost) .hf-ct'), c = t.closest('.hf-card'); return { title: t.getBoundingClientRect().left, card: t.getBoundingClientRect().left - c.getBoundingClientRect().left } })
      // and the dot sits on the title's line, centred in its cell; in touch mode the faint grabber is under the dot
      const g = await page.evaluate(() => Array.from(document.querySelectorAll('.hf-card:not(.ghost):not(.gone)')).map(c => { const t = c.querySelector('.hf-ct').getBoundingClientRect(), l = c.querySelector('.hf-lead').getBoundingClientRect(), d = c.querySelector('[data-hf-dotw] > *').getBoundingClientRect(), gb = c.querySelector('.hf-gb svg').getBoundingClientRect(); return { dy: (d.top + d.height / 2) - (t.top + t.height / 2), dx: (d.left + d.width / 2) - (l.left + l.width / 2), gbBelow: gb.top >= d.bottom - 0.5 } }))
      for (const x of g) { assert.ok(Math.abs(x.dy) < 3.5, 'dot is on the title line: dy ' + x.dy); assert.ok(Math.abs(x.dx) < 1, 'dot is centred in its cell: dx ' + x.dx); if (TOUCH) assert.ok(x.gbBelow, 'touch: the grabber is under the dot') }
      console.log('DOT_POSITION dy from title centre', JSON.stringify(g.map(x => +x.dy.toFixed(1))), TOUCH ? 'grabber below the dot' : '')
      console.log('TITLE_X focus', fx.title, 'sessions', sessionsX, 'offset into card', fx.card)
      assert.ok(sessionsX != null, 'the Sessions list has rows to measure'); assert.ok(Math.abs(fx.title - sessionsX) < 0.6, `Focus title x ${fx.title} vs Sessions ${sessionsX}`)
    })

    await step('3 the status icon\'s left edge equals the title\'s left edge (waiting, snoozed, backlog, returned), with a 4 px gap before its text', async () => {
      const m = await page.evaluate(() => Array.from(document.querySelectorAll('.hf-card:not(.ghost):not(.gone)')).filter(c => c.querySelector('.hf-st svg')).map(c => { const t = c.querySelector('.hf-ct').getBoundingClientRect(), i = c.querySelector('.hf-st svg').getBoundingClientRect(), s = c.querySelector('.hf-st > span').getBoundingClientRect(); return { id: c.dataset.id, d: i.left - t.left, gap: s.left - i.right, lines: Math.round(s.height / 13.5) } }))
      assert.equal(m.length, 4, 'returned, waiting, snoozed and backlog cards carry an icon: ' + JSON.stringify(m))
      console.log('ICON_OFFSET', TOUCH ? 'touch' : 'normal', JSON.stringify(m.map(x => +x.d.toFixed(2))), 'gaps', JSON.stringify(m.map(x => +x.gap.toFixed(2))))
      for (const x of m) { assert.ok(Math.abs(x.d) < 0.6, `icon left minus title left = ${x.d} on ${x.id}`); assert.ok(Math.abs(x.gap - 4) < 0.6, 'gap ' + x.gap) }
      assert.ok(m.find(x => x.id === W).lines >= 2, 'the long waiting note wraps under its own icon (hanging indent)')
    })

    await step('4 the dot repaints in place when the state changes (unread then read, real host stores): same card, same dot node, card label and tooltip follow, no visible state word', async () => {
      await page.evaluate(id => { const c = document.querySelector(`.hf-card[data-id="${id}"]`); c.__keep = 1; c.querySelector('[data-hf-dotw]').__keep = 1; window.__scrollKids = document.querySelector('.hf-scroll').firstElementChild }, A)
      const before = await dotInfo(A); assert.match(before.html || '', /size-1 /, 'idle dot first: ' + JSON.stringify(before)); assert.doesNotMatch(before.label, /Finished/)
      await page.evaluate(id => window.__HERMES_PLUGIN_SDK__.markSessionUnreadFinished(id), A); await page.waitForTimeout(700)
      const mid = await dotInfo(A); const kept = await page.evaluate(id => { const c = document.querySelector(`.hf-card[data-id="${id}"]`); return c.__keep === 1 && c.querySelector('[data-hf-dotw]').__keep === 1 && document.querySelector('.hf-scroll').firstElementChild === window.__scrollKids }, A)
      assert.equal(kept, true, 'the card, its dot and the pane body were not rebuilt')
      assert.match(mid.html, /bg-\(--ui-success\)/); assert.match(mid.html, /aria-label="Finished \u2014 unread"/); assert.match(mid.label, /^.*\. Finished \u2014 unread\. Now\./); assert.equal(mid.title.split('\n')[1], 'Finished \u2014 unread'); assert.equal(mid.sdk, 'ok')
      assert.doesNotMatch(await card(A).innerText(), /finished|unread|needs/i, 'no visible state word on the card')
      await page.mouse.move(900, 700); await S('unread')
      const clip = await page.locator('.hf-root').boundingBox()
      fs.mkdirSync(L.SHOTS, { recursive: true }); await page.screenshot({ path: path.join(L.SHOTS, `status-dot-${TAG}.png`), clip: { x: 0, y: 0, width: Math.min(1280, clip.x + clip.width + 70), height: 800 } })
      await page.evaluate(id => { const S = window.__HERMES_PLUGIN_SDK__; S.ackStoredSessionId(id); S.forgetSessionUnread([id]) }, A); await page.waitForTimeout(700) // 'read': the SDK's own ack, then forget (a chat the Desktop does not list keeps its transient marker after an ack alone)
      const after = await dotInfo(A); const kept2 = await page.evaluate(id => { const c = document.querySelector(`.hf-card[data-id="${id}"]`); return c.__keep === 1 && c.querySelector('[data-hf-dotw]').__keep === 1 }, A)
      assert.equal(kept2, true); assert.match(after.html, /size-1 /); assert.doesNotMatch(after.label, /Finished/); assert.doesNotMatch(after.title, /Finished/, 'tooltip lost the state line')
      await page.evaluate(id => window.__HERMES_PLUGIN_SDK__.markSessionUnreadFinished(id), A); await page.waitForTimeout(500) // leave A unread for the rest
      console.log('DOT_STATES_REAL unread, idle (read), unread again; stubbed elsewhere: needs-input, working, stalled, background, draft')
    })

    await step('5 the dot is the same markup the Sessions list draws (idle dot: identical outerHTML, minus the project tint)', async () => {
      const d = await dotInfo(B)
      if (!sessionsDots.length) { console.log('NOTRUN same-markup check: the Sessions list has no rows with a dot on this machine'); return }
      assert.ok(sessionsDots.includes(d.html), `Focus idle dot ${d.html} is not among the Sessions rows' dots ${JSON.stringify(sessionsDots)}`)
    })

    await step('6 the dots survive collapse and expand of a section and full re-renders of the pane (same dot nodes, state kept)', async () => {
      const count = () => page.evaluate(() => ({ cards: document.querySelectorAll('.hf-card:not(.ghost):not(.gone)').length, dots: document.querySelectorAll('.hf-root [data-hf-dotw]').length, boxes: document.querySelectorAll('[data-hf-dots] > [data-hf-dotbox]').length }))
      await page.locator('.hf-sec[data-sec="now"] .hf-tgl').click(); await page.waitForTimeout(300)
      let n = await count(); assert.deepEqual([n.cards, n.dots, n.boxes], [3, 3, 3], 'Now collapsed: its three dots left with it: ' + JSON.stringify(n))
      await page.locator('.hf-sec[data-sec="now"] .hf-tgl').click(); await page.waitForTimeout(400)
      n = await count(); assert.deepEqual([n.cards, n.dots, n.boxes], [6, 6, 6]); const a = await dotInfo(A); assert.match(a.html, /bg-\(--ui-success\)/, 'A is still unread after the dot was rebuilt'); assert.equal(a.sdk, 'ok')
      // a full re-render that keeps every dot: toggling another section rewrites the whole pane
      await page.evaluate(([a, b]) => { document.querySelector(`.hf-card[data-id="${a}"] [data-hf-dotw]`).__n = 'a'; document.querySelector(`.hf-card[data-id="${b}"] [data-hf-dotw]`).__n = 'b' }, [A, B])
      await page.evaluate(([a]) => { window.__wipes = 0; const root = document.querySelector('.hf-root'), d = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML'); Object.defineProperty(root, 'innerHTML', { configurable: true, get() { return d.get.call(this) }, set(v) { if (this.querySelector('[data-hf-dotw]')) window.__wipes = -1e6; window.__wipes++; d.set.call(this, v) } }) }, [A])
      for (let i = 0; i < 3; i++) { await page.locator('.hf-sec[data-sec="backlog"] .hf-tgl').click(); await page.waitForTimeout(150) }
      const re = await page.evaluate(([a, b]) => ({ wipes: window.__wipes, a: document.querySelector(`.hf-card[data-id="${a}"] [data-hf-dotw]`).__n, b: document.querySelector(`.hf-card[data-id="${b}"] [data-hf-dotw]`).__n }), [A, B])
      assert.deepEqual([re.a, re.b], ['a', 'b'], 'the very same dot nodes are in the new cards'); assert.ok(re.wipes >= 3 && re.wipes < 1000, 'the pane was rewritten ' + re.wipes + ' times and no live dot was inside it at any of them')
      if (!(await page.locator('.hf-sec[data-sec="backlog"]').evaluate(e => !e.classList.contains('closed')))) await page.locator('.hf-sec[data-sec="backlog"] .hf-tgl').click()
      await page.waitForTimeout(300); n = await count(); assert.deepEqual([n.cards, n.dots, n.boxes], [6, 6, 6])
    })

    await step('7 the dot survives a drag: grabber shows and no copy of the dot is made, Escape cancels, a drop-and-confirm move keeps one dot on the moved card', async () => {
      await page.evaluate(id => { document.querySelector(`.hf-card[data-id="${id}"] [data-hf-dotw]`).__n = 'keep' }, A)
      let h = await drag(A, 'waiting'); await page.waitForTimeout(300)
      let r = await page.evaluate(id => { const cl = document.querySelector('.hf-clone'), src = document.querySelector(`.hf-card[data-id="${id}"]:not(.ghost)`), w = src.querySelector('[data-hf-dotw]'); return { clone: !!cl, cloneDots: cl ? cl.querySelectorAll('[data-hf-dotw],[data-hf-slot],[role=status]').length : -1, cloneGrip: !!(cl && cl.querySelector('.hf-gb')), drag: src.classList.contains('is-drag'), live: !!w && w.__n === 'keep', all: document.querySelectorAll('[data-hf-dotw]').length, gb: getComputedStyle(src.querySelector('.hf-gb')).opacity, dw: getComputedStyle(w).opacity } }, A)
      assert.deepEqual([r.clone, r.cloneDots, r.cloneGrip, r.drag, r.live, r.all], [true, 0, true, true, true, 6], JSON.stringify(r)); await S('drag')
      if (!TOUCH) assert.deepEqual([r.dw, r.gb], ['0', '0.85'], 'while dragging the source shows the grabber, not the dot')
      await page.keyboard.press('Escape'); await h.end(); await page.waitForTimeout(400)
      r = await page.evaluate(id => { const src = document.querySelector(`.hf-card[data-id="${id}"]:not(.ghost)`), w = src.querySelector('[data-hf-dotw]'); return { clones: document.querySelectorAll('.hf-clone').length, drag: src.classList.contains('is-drag'), live: !!w && w.__n === 'keep', all: document.querySelectorAll('[data-hf-dotw]').length } }, A)
      assert.deepEqual(r, { clones: 0, drag: false, live: true, all: 6 }, 'cancel left everything as it was')
      h = await drag(A, 'waiting'); await h.end(); await page.getByRole('dialog', { name: 'Waiting note' }).waitFor({ timeout: 5000 })
      const g = await page.evaluate(() => ({ ghostDots: document.querySelectorAll('.hf-card.ghost [data-hf-dotw],.hf-card.ghost [data-hf-slot]').length, all: document.querySelectorAll('[data-hf-dotw]').length })); assert.deepEqual(g, { ghostDots: 0, all: 6 }, 'the ghost carries no dot')
      await page.keyboard.type('Sam\u2019s revised budget'); await page.keyboard.press('Enter')
      await page.locator(`.hf-sec[data-sec="waiting"] .hf-card[data-id="${A}"]`).waitFor({ timeout: 5000 }); await page.waitForTimeout(500)
      const m = await dotInfo(A); assert.deepEqual([m.slot, m.n], [true, 1]); assert.match(m.html, /bg-\(--ui-success\)/, 'the moved card still shows unread'); assert.match(m.label, /Finished \u2014 unread\. Waiting on Sam/); assert.equal(m.sdk, 'ok')
      assert.equal(await page.evaluate(() => document.querySelectorAll('.hf-root [data-hf-dotw]').length), 6)
    })

    await step('8 removing a card removes its dot, and Undo brings the card back with a dot', async () => {
      await card(C).hover(); await card(C).locator('.hf-more').click(); await page.getByRole('menuitem', { name: /Mark done/ }).click()
      await page.getByText(/Removed from Focus/).first().waitFor()
      assert.equal(await card(C).count(), 0); assert.equal(await page.evaluate(id => document.querySelectorAll(`[data-hf-dotw]`).length, C), 5, 'five dots left')
      const undo = page.getByRole('button', { name: 'Undo' })
      for (let i = 0; i < 40 && !(await undo.count()); i++) { const more = page.getByText(/Show \d+ more notification/); if (await more.count()) await more.first().click().catch(() => {}); await page.waitForTimeout(150) }
      await undo.click(); await card(C).waitFor({ timeout: 5000 }); await page.waitForTimeout(500)
      const d = await dotInfo(C); assert.deepEqual([d.slot, d.n, d.inLead, d.sdk], [true, 1, true, 'ok']); assert.equal(await page.evaluate(() => document.querySelectorAll('.hf-root [data-hf-dotw]').length), 6)
    })

    await step('9 pointer hover swaps the dot for the grabber; keyboard focus keeps the dot' + (TOUCH ? ' (touch: no hover, dot and a faint grabber show together)' : ''), async () => {
      const op = async id => { const d = await dotInfo(id); return [d.dwOp, d.gbOp] }
      await page.mouse.move(900, 700); await page.waitForTimeout(300)
      if (TOUCH) { assert.deepEqual(await op(B), ['1', '0.7']); await card(B).focus(); assert.deepEqual(await op(B), ['1', '0.7']); return }
      assert.deepEqual(await op(B), ['1', '0'], 'at rest: the dot')
      await card(B).locator('.hf-ct').hover(); await page.waitForTimeout(350); assert.deepEqual(await op(B), ['0', '0.85'], 'hover: the grabber'); await S('hover')
      await page.mouse.move(900, 700); await card(B).focus(); await page.waitForTimeout(350); assert.deepEqual(await op(B), ['1', '0'], 'keyboard focus on the card: the dot stays')
      await page.keyboard.press('Tab'); assert.ok(await page.evaluate(() => document.activeElement.matches('[data-more]'))); await page.waitForTimeout(300); assert.deepEqual(await op(B), ['1', '0'], 'focus on the card\'s menu button: the dot stays')
      await page.keyboard.press('Shift+Tab')
    })

    await step('10 a deleted session shows no dot (and its title does not jump)', async () => {
      const g = card(GONE); assert.equal(await g.count(), 1)
      const d = await page.evaluate(id => { const c = document.querySelector(`.hf-card[data-id="${id}"]`), t = c.querySelector('.hf-ct').getBoundingClientRect().left - c.getBoundingClientRect().left, o = document.querySelector('.hf-card:not(.gone) .hf-ct'), ot = o.getBoundingClientRect().left - o.closest('.hf-card').getBoundingClientRect().left; return { dots: c.querySelectorAll('[data-hf-dotw],[role=status]').length, slot: !!c.querySelector('[data-hf-slot]'), lead: !!c.querySelector('.hf-lead'), t, ot } }, GONE)
      assert.deepEqual([d.dots, d.slot, d.lead], [0, false, true]); assert.ok(Math.abs(d.t - d.ot) < 0.6, 'same title offset as a live card: ' + d.t + ' vs ' + d.ot)
      assert.match(await g.innerText(), /Deleted from Sessions/)
    })

    await step('11 no React or page error was logged in the console during all of the above', async () => {
      L.dropFixtureLookups(errors)
      assert.deepEqual(errors, [], 'console/page errors: ' + JSON.stringify(errors).slice(0, 600)); assert.deepEqual(warns, [], 'React warnings: ' + JSON.stringify(warns))
    })
  } catch (e) { console.log('FATAL', e.stack || e.message); await S('fatal').catch(() => {}) }
  console.log('PAGE_ERRORS', JSON.stringify(errors)); console.log('REAL_STATE_FILE_EXISTS', fs.existsSync(L.REAL_STATE))
  fs.mkdirSync(L.RESULTS, { recursive: true }); fs.writeFileSync(path.join(L.RESULTS, `e2e-dot-${TAG}.json`), JSON.stringify({ results, errors, warns }, null, 1))
  await browser.close(); web.proc.kill(); be.proc.kill()
  console.log(`EXPECTED_STEPS ${EXPECTED_STEPS} RAN ${results.length}`)
  console.log(`SUMMARY dot ${TAG}: ${results.filter(r => r.pass).length}/${results.length}`)
  process.exitCode = results.length === EXPECTED_STEPS && results.every(r => r.pass) && !errors.length ? 0 : 1
})()
