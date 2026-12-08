// Extras: touch hold-drag, command palette entries, Sessions-row glyph, overflow at 240/260/320/360.
// The palette and Sessions-glyph steps need chats the host app itself lists, so they run only with FOCUS_E2E_REAL_SESSIONS=1.
const L = require('./lib.cjs')
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert')
const results = []
let shotF = null
async function step(name, fn) { try { await fn(); results.push({ step: name, pass: true }); console.log('PASS', name) } catch (e) { if (shotF) await shotF('fail-' + name.split(' ')[0].replace(/[^a-z]/gi, '')).catch(() => {}); console.log((e.stack || '').split('\n').slice(0, 4).join(' | ').slice(0, 400)); results.push({ step: name, pass: false, error: String(e.message).split('\n')[0] }); console.log('FAIL', name, '::', String(e.message).split('\n')[0].slice(0, 300)) } }
const arg = n => process.argv.includes('--' + n)
;(async () => {
  L.preflight('extras')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-e2e-')), state = path.join(dir, 'state.json')
  const port = 9440 + (arg('touch') ? 1 : 0)
  const web = await L.startWebapp(state), be = await L.startBackend(state, port, 0)
  const { browser, context, page, errors } = await L.openPage(web.url, { backendPort: port, touch: arg('touch'), viewport: { width: 1280, height: 800 } })
  const S = n => L.shot(page, 'x-' + n)
  shotF = S
  const be_ = p => `http://127.0.0.1:${port}/api/plugins/hermes-focus${p}`
  const api = async (m, p, b) => { const r = await fetch(be_(p), { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); return r.json() }
  try {
    await page.waitForTimeout(5000); await L.verifyHost(page, web.url); await (await L.focusTab(page)).click(); await page.locator('.hf-root').waitFor()
    const ids = (await api('GET', '/desktop/sessions?limit=6')).sessions.map(s => s.id)
    for (const id of ids.slice(0, 3)) await api('POST', '/desktop/items', { id })
    await page.evaluate(() => window.dispatchEvent(new Event('focus'))); await page.waitForTimeout(800)
    const [A, B, C] = ids
    const card = id => page.locator(`.hf-card[data-id="${id}"]:not(.ghost)`)

    if (arg('touch')) {
      await step('touch: 200 ms hold then drag commits one move', async () => {
        const cdp = await context.newCDPSession(page)
        const b = await card(A).boundingBox(); const x = b.x + b.width * 0.4, y = b.y + 14
        const w = await page.locator('.hf-sec[data-sec="waiting"] .hf-sech').boundingBox()
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
        await page.waitForTimeout(350)
        assert.equal(await page.locator('.hf-clone').count(), 1, 'drag started after the hold')
        for (let i = 1; i <= 10; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (w.x + 80 - x) * i / 10, y: y + (w.y + 14 - y) * i / 10 }] }); await page.waitForTimeout(25) }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await page.getByRole('dialog', { name: 'Waiting note' }).waitFor({ timeout: 4000 })
        await page.getByLabel('What are you waiting on?').fill('Touch test'); await page.keyboard.press('Enter')
        await page.locator(`.hf-sec[data-sec="waiting"] .hf-card[data-id="${A}"]`).waitFor({ timeout: 4000 })
        // the card moves at once (optimistic); the write lands a moment later, so wait for the file rather than racing it
        let note = null
        for (let i = 0; i < 80 && note !== 'Touch test'; i++) { note = (JSON.parse(fs.readFileSync(state, 'utf8')).items[A] || {}).note; if (note !== 'Touch test') await page.waitForTimeout(100) }
        assert.equal(note, 'Touch test')
        await S('touch-after')
      })
      await step('touch: a quick swipe scrolls and does not start a drag', async () => {
        const cdp = await context.newCDPSession(page)
        const b = await card(B).boundingBox(); const x = b.x + b.width / 2, y = b.y + 20
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + 30 }] })
        await page.waitForTimeout(350)
        assert.equal(await page.locator('.hf-clone').count(), 0)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      })
    } else {
      if (L.REAL_SESSIONS) await step('sessionRow glyph shows only on rows already in Focus', async () => {
        await page.getByRole('tab', { name: /^sessions$/i }).first().click(); await page.waitForTimeout(1200)
        const n = await page.locator('.hf-glyph').count(); assert.ok(n >= 1 && n <= 3, 'glyph count ' + n)
        const tip = await page.locator('.hf-glyph').first().getAttribute('title'); assert.ok(/^In Focus/.test(tip), tip)
        await S('sessions-glyph')
        await (await L.focusTab(page)).click()
      })
      if (L.REAL_SESSIONS) await step('palette: Add this chat to Focus / Move this chat in Focus', async () => {
        const D = ids[3]; await card(C).locator('.hf-ct').click(); await page.waitForFunction(id => document.querySelector(`.hf-card[data-id="${id}"]`)?.classList.contains('cur'), C, { timeout: 20000 }); await page.waitForTimeout(800) // C is the open chat
        await page.keyboard.press('Control+k'); await page.waitForTimeout(500)
        await page.keyboard.type('Move this chat in Focus'); await page.waitForTimeout(500); await S('palette')
        await page.keyboard.press('Enter'); await page.getByRole('menu').waitFor({ timeout: 4000 })
        await page.getByRole('menuitem', { name: 'Waiting' }).click()
        await page.getByLabel('What are you waiting on?').fill('From the palette'); await page.keyboard.press('Enter')
        await page.locator(`.hf-sec[data-sec="waiting"] .hf-card[data-id="${C}"]`).waitFor({ timeout: 4000 })
        // add: open a chat that is not in Focus (via Sessions), then the add command
        const rows = (await api('GET', '/desktop/sessions?limit=8')).sessions.filter(s => !s.in_focus)
        await page.getByRole('tab', { name: /^sessions$/i }).first().click(); await page.waitForTimeout(700)
        await page.getByText(rows[0].title, { exact: false }).first().click(); await page.waitForTimeout(3500)
        await page.keyboard.press('Control+k'); await page.waitForTimeout(400)
        await page.keyboard.type('Add this chat to Focus'); await page.waitForTimeout(400); await page.keyboard.press('Enter')
        await page.waitForTimeout(1200)
        await (await L.focusTab(page)).click()
        await page.locator(`.hf-sec[data-sec="now"] .hf-card[data-id="${rows[0].id}"]`).waitFor({ timeout: 5000 })
        const st = JSON.parse(fs.readFileSync(state, 'utf8')); assert.equal(st.items[C].note, 'From the palette')
      })
      if (!L.REAL_SESSIONS) console.log('NOTRUN steps (palette, Sessions glyph): they need the host app to list the same chats; set FOCUS_E2E_REAL_SESSIONS=1')
      for (const w of [240, 260, 320, 360]) await step(`no horizontal overflow at sidebar ${w}px`, async () => {
        const cur = await page.locator('.hf-root').evaluate(e => Math.round(e.getBoundingClientRect().width))
        await page.mouse.move(cur + 4, 400); await page.mouse.down(); await page.mouse.move(4 + w, 400, { steps: 8 }); await page.mouse.up(); await page.waitForTimeout(500)
        const m = await page.evaluate(() => { const r = document.querySelector('.hf-root'), s = r.querySelector('.hf-scroll'); const bad = []; const rr = r.getBoundingClientRect(); r.querySelectorAll('*').forEach(e => { const b = e.getBoundingClientRect(); if (b.width && b.right > rr.right + 1) bad.push(e.className) }); return { w: Math.round(rr.width), sw: s.scrollWidth, cw: s.clientWidth, bad: bad.slice(0, 3) } })
        assert.ok(Math.abs(m.w - w) < 12, 'width ' + m.w + ' wanted ' + w)
        assert.ok(m.sw <= m.cw + 1 && m.bad.length === 0, JSON.stringify(m))
        await S('width-' + w)
      })
    }
  } catch (e) { console.log('FATAL', e.message); await S('fatal').catch(() => {}) }
  L.dropFixtureLookups(errors); console.log('PAGE_ERRORS', JSON.stringify(errors)); console.log('REAL_STATE_FILE_EXISTS', fs.existsSync(L.REAL_STATE))
  fs.writeFileSync(path.join(L.RESULTS, `e2e-extras${arg('touch') ? '-touch' : ''}.json`), JSON.stringify({ results, errors }, null, 1))
  await browser.close(); web.proc.kill(); be.proc.kill()
  // explicit counts: touch 2; otherwise the four overflow widths, plus the palette and Sessions-glyph steps only with real sessions
  const EXPECTED_STEPS = arg('touch') ? 2 : (L.REAL_SESSIONS ? 6 : 4)
  console.log(`EXPECTED_STEPS ${EXPECTED_STEPS} RAN ${results.length}`)
  console.log(`SUMMARY extras${arg('touch') ? ' touch' : ''}: ${results.filter(r => r.pass).length}/${results.length}`)
  process.exitCode = results.length === EXPECTED_STEPS && results.every(r => r.pass) && !errors.length ? 0 : 1
})()
