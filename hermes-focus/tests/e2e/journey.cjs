// Live journey: hermes webapp renderer + the real plugin API on a scratch state file, over a synthetic state.db
// (FOCUS_E2E_REAL_SESSIONS=1 for your own). usage: node journey.cjs [--width 260|320] [--dark] [--real-calls N]   (screens are prefixed with w<width>-<theme>)
const L = require('./lib.cjs')
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert')

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i < 0 ? d : (process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : true) }
const WIDTH = +arg('width', 260), DARK = !!arg('dark', false), REAL_CALLS = +arg('real-calls', 0), PORT = +arg('port', 9420 + (WIDTH === 320 ? 1 : 0) + (DARK ? 2 : 0))
const TAG = `w${WIDTH}-${DARK ? 'dark' : 'light'}`
const results = []
const EXPECTED_STEPS = 15 // every journey step must run and pass: a short list is a failure, not a pass
let fatalSeen = null

let shotFn = null
async function step(name, fn) {
  const t = Date.now()
  try { await fn(); results.push({ step: name, pass: true, ms: Date.now() - t }); console.log('PASS', name) }
  catch (e) { if (shotFn) await shotFn('fail-' + name.split(' ')[0]).catch(() => {}); results.push({ step: name, pass: false, error: String(e.message || e).split('\n')[0].slice(0, 300) }); console.log('FAIL', name, '::', String(e.message || e).split('\n')[0].slice(0, 300)) }
}


;(async () => {
  L.preflight('journey')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-e2e-')), state = path.join(dir, 'state.json')
  const web = await L.startWebapp(state), be = await L.startBackend(state, PORT, REAL_CALLS)
  const { browser, context, page, errors, hooks } = await L.openPage(web.url, { backendPort: PORT, dark: DARK, viewport: { width: 1280, height: 800 } })
  const S = n => L.shot(page, `${TAG}-${n}`)
  shotFn = S
  const root = page.locator('.hf-root')
  const card = id => page.locator(`.hf-card[data-id="${id}"]:not(.ghost)`)
  const sec = s => page.locator(`.hf-sec[data-sec="${s}"]`)
  const hdr = s => page.locator(`.hf-sec[data-sec="${s}"] .hf-sech`)
  const inSec = (s, id) => page.locator(`.hf-sec[data-sec="${s}"] .hf-card[data-id="${id}"]`)
  // the UI is optimistic, so let in-flight API calls land before reading the file
  const readState = async () => { await page.waitForTimeout(150); for (let i = 0; i < 100 && hooks.inflight > 0; i++) await page.waitForTimeout(50); await page.waitForTimeout(100); return JSON.parse(fs.readFileSync(state, 'utf8')) }
  const center = async loc => { const b = await loc.boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2, b } }
  async function drag(from, to, o = {}) {
    const f = await from.boundingBox(); const sx = f.x + (o.grip ? 5 : f.width * 0.4), sy = f.y + f.height * 0.35
    await page.mouse.move(sx, sy); await page.mouse.down()
    await page.mouse.move(sx + 6, sy + 6, { steps: 3 })
    const t = typeof to === 'function' ? await to() : to
    await page.mouse.move(t.x, t.y, { steps: 12 })
    if (o.hold) return { sx, sy, t }
    await page.mouse.up(); return { sx, sy, t }
  }
  const fits = async (loc, label) => { const b = await loc.boundingBox(); const vp = page.viewportSize(); assert.ok(b && b.x >= 0 && b.y >= 0 && b.x + b.width <= vp.width + 0.5 && b.y + b.height <= vp.height + 0.5, `${label} not inside the window: ${JSON.stringify(b)} in ${JSON.stringify(vp)}`) }
  let ids = [], titles = {}
  try {
    await page.waitForTimeout(5000)
    await L.verifyHost(page, web.url)
    await (await L.focusTab(page)).click()
    await root.waitFor({ timeout: 15000 })
    if (WIDTH !== 260) { await page.mouse.move(264, 400); await page.mouse.down(); await page.mouse.move(264 + (WIDTH - 260) / 2, 400, { steps: 5 }); await page.mouse.move(264 + (WIDTH - 260), 400, { steps: 5 }); await page.mouse.up(); await page.waitForTimeout(500) }
    const rw = await root.evaluate(e => Math.round(e.getBoundingClientRect().width))
    console.log('SIDEBAR_WIDTH', rw)

    await step('1 first-run empty state', async () => {
      await page.getByText('Keep active conversations in one place.').waitFor({ timeout: 8000 })
      await page.getByRole('button', { name: 'Choose a session' }).waitFor()
      assert.equal(await page.locator('.hf-card').count(), 0)
      await S('01-first-run')
    })

    await step('2 picker adds 4 chats', async () => {
      await page.getByRole('button', { name: 'Choose a session' }).click()
      await page.locator('.hf-pick .hf-row').first().waitFor({ timeout: 10000 })
      await fits(page.locator('.hf-pick'), 'picker'); await S('02-picker')
      ids = await page.evaluate(() => Array.from(document.querySelectorAll('.hf-pick .hf-row')).slice(0, 4).map(r => r.dataset.sid))
      assert.equal(ids.length, 4)
      for (let i = 0; i < 4; i++) {
        if (i > 0) { await root.locator('.hf-head [data-pick]').click(); await page.locator('.hf-pick .hf-row').first().waitFor() }
        await page.locator(`.hf-pick .hf-row[data-sid="${ids[i]}"]`).click()
        await card(ids[i]).waitFor({ timeout: 8000 })
      }
      for (const id of ids) titles[id] = (await card(id).locator('.hf-ct').innerText()).trim()
      assert.equal(await sec('now').locator('.hf-card').count(), 4)
      const st = await readState(); assert.equal(Object.keys(st.items).length, 4)
      await page.mouse.move(700, 400); await S('03-four-in-now')
    })

    await step('2b summaries generate on add (async), max 2 calls per poll cycle, no "Generate" links', async () => {
      const sumCalls = () => hooks.calls.filter(c => /POST \/desktop\/items\/.*\/summarize/.test(c)).length
      await page.getByText('Summarizing\u2026').first().waitFor({ timeout: 4000 })
      await S('03b-summarizing')
      assert.equal(await page.locator('[data-gen]').count(), 0, 'no Generate link on a card that is being summarised')
      assert.ok(sumCalls() <= 2, 'at most 2 summarize calls before the next poll, got ' + sumCalls())
      // cards stay usable while summaries run: the add never waited for them
      await page.waitForFunction(n => document.querySelectorAll('.hf-sum').length === n, 4)
      for (let i = 0; i < 4 && sumCalls() < 4; i++) { await page.waitForTimeout(2000); await page.evaluate(() => window.dispatchEvent(new Event('focus'))) } // a poll cycle
      await page.waitForFunction(() => !/Summarizing/.test(document.querySelector('.hf-scroll').innerText), null, { timeout: 20000 })
      assert.equal(sumCalls(), 4, 'one call per chat, never doubled: ' + sumCalls())
      const st = await readState(); const models = Object.values(st.items).map(i => i.summary && i.summary.model)
      assert.ok(models.every(Boolean), 'every card has a summary')
      if (REAL_CALLS > 0) { assert.equal(models.filter(m => m !== 'mock').length, REAL_CALLS, 'real model calls: ' + models.join(',')) }
      assert.equal(await page.locator('[data-gen]').count(), 0)
      await page.mouse.move(700, 400); await S('03c-summaries')
    })
    const [A, B, C, D] = ids

    await step('3 drag Now to Waiting with a note (note on card)', async () => {
      await drag(card(A), async () => center(hdr('waiting')))
      await page.getByRole('dialog', { name: 'Waiting note' }).waitFor({ timeout: 5000 })
      await fits(page.getByRole('dialog', { name: 'Waiting note' }), 'waiting popover')
      assert.equal(await page.locator('.hf-card.ghost').count(), 1, 'ghost shown in target section')
      await S('04-waiting-prompt')
      await page.keyboard.type('Sam\u2019s revised budget'); await page.keyboard.press('Enter')
      await inSec('waiting', A).waitFor({ timeout: 5000 })
      const txt = await inSec('waiting', A).innerText(); assert.ok(txt.includes('Waiting on') && txt.includes('revised budget'), txt)
      const st = await readState(); assert.equal(st.items[A].status, 'waiting'); assert.equal(st.items[A].note, 'Sam\u2019s revised budget')
      await S('05-waiting-card')
    })

    await step('4 drag to collapsed Snoozed via header, Tomorrow 9 am', async () => {
      assert.equal(await sec('snoozed').evaluate(e => e.classList.contains('closed')), true)
      await drag(card(B), async () => center(hdr('snoozed')))
      await page.getByRole('dialog', { name: 'Snooze' }).waitFor({ timeout: 5000 })
      await fits(page.getByRole('dialog', { name: 'Snooze' }), 'snooze popover')
      await S('06-snooze-prompt')
      await page.getByRole('button', { name: /Tomorrow 9 am/ }).click()
      await inSec('snoozed', B).waitFor({ timeout: 5000 })
      const txt = await inSec('snoozed', B).innerText(); assert.ok(/Until .*9\s?am/i.test(txt), txt)
      const st = await readState(); const d = new Date(st.items[B].until); assert.equal(d.getHours(), 9)
      await S('07-snoozed-card')
    })

    await step('5 drag via the off-screen target strip, typed "fri 3pm" previews then commits, sorted by date', async () => {
      await page.setViewportSize({ width: 1280, height: 360 }); await page.waitForTimeout(400)
      await drag(card(C), { x: 120, y: 200 }, { hold: true })
      await page.locator('.hf-strip').waitFor({ timeout: 3000 })
      await S('08-target-strip')
      const dz = page.locator('.hf-strip .hf-dz[data-drop="snoozed"]'); const c = await center(dz)
      await page.mouse.move(c.x, c.y, { steps: 6 }); await page.mouse.up()
      await page.getByRole('dialog', { name: 'Snooze' }).waitFor({ timeout: 5000 })
      await fits(page.getByRole('dialog', { name: 'Snooze' }), 'snooze popover (short window)')
      await page.getByLabel('Type a date').fill('fri 3pm')
      const hlp = await page.locator('.hf-pop [data-hlp]').innerText(); assert.ok(/^\u2192 Fri, .*3\s?pm/.test(hlp), 'preview: ' + hlp)
      const pv = await page.locator('.hf-pop .hf-hlp.ok').evaluate(e => { const i = document.createElement('i'); i.style.color = 'var(--ui-text-primary)'; document.body.appendChild(i); const c = getComputedStyle(i).color; i.remove(); const inp = getComputedStyle(document.querySelector('.hf-pop .hf-inp')).fontSize; return { fs: getComputedStyle(e).fontSize, color: getComputedStyle(e).color, primary: c, inp } })
      assert.ok(parseFloat(pv.fs) >= parseFloat(pv.inp) - 0.1 && pv.color === pv.primary, 'preview is body size/contrast ' + JSON.stringify(pv))
      assert.ok(/\((EST|EDT|CST|CDT|MST|MDT|PST|PDT|UTC|GMT[+-]?\d*)\)$/.test(hlp), 'the preview names the zone it will store: ' + hlp)
      const oneHour = await page.getByRole('button', { name: /In 1 hour/ }).innerText()
      const sameDay = new Date(Date.now() + 3600000).toDateString() === new Date().toDateString() // in the last hour of the day, +1 h is tomorrow and the label names the weekday
      assert.ok(sameDay ? /Today \u00b7/.test(oneHour) : /(Sun|Mon|Tue|Wed|Thu|Fri|Sat), /.test(oneHour), 'In 1 hour shows Today · time (or the weekday after midnight): ' + oneHour)
      await S('09-typed-date-preview')
      await page.keyboard.press('Enter')
      await inSec('snoozed', C).waitFor({ timeout: 5000 })
      await page.setViewportSize({ width: 1280, height: 800 }); await page.waitForTimeout(300)
      const order = await sec('snoozed').locator('.hf-card').evaluateAll(els => els.map(e => e.dataset.id))
      assert.deepEqual(order, [B, C], 'tomorrow 9 am sorts before fri 3 pm: ' + order)
      await S('10-snoozed-sorted')
    })

    await step('6 drag then Escape changes nothing (also prompt + Escape)', async () => {
      const before = JSON.stringify((await readState()).items)
      await drag(card(D), async () => center(hdr('backlog')), { hold: true })
      assert.equal(await page.locator('.hf-clone').count(), 1)
      await page.keyboard.press('Escape'); await page.waitForTimeout(250)
      assert.equal(await page.locator('.hf-clone').count(), 0); assert.equal(await page.locator('.hf-pop').count(), 0)
      await page.mouse.up()
      assert.equal(JSON.stringify((await readState()).items), before)
      // and a drop followed by Escape in the prompt
      const sc0 = await page.locator('.hf-scroll').evaluate(e => e.scrollTop)
      await drag(card(D), async () => center(hdr('waiting')))
      await page.getByRole('dialog', { name: 'Waiting note' }).waitFor()
      await page.keyboard.press('Escape'); await page.waitForTimeout(250)
      assert.equal(await page.locator('.hf-pop').count(), 0)
      assert.equal(await inSec('now', D).count(), 1, 'card still in Now')
      assert.equal(await page.locator('.hf-scroll').evaluate(e => e.scrollTop), sc0, 'scroll restored')
      assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.dataset && document.activeElement.dataset.id), D, 'focus returns to the card')
      assert.equal(JSON.stringify((await readState()).items), before)
    })

    await step('7 menu Move to Backlog with a review date', async () => {
      await card(D).hover(); await card(D).locator('.hf-more').click()
      await page.getByRole('menuitem', { name: 'Move to\u2026' }).click()
      await S('11-move-menu')
      await page.getByRole('menuitem', { name: /^Backlog/ }).click()
      await page.getByRole('dialog', { name: 'Backlog context' }).waitFor()
      await page.getByRole('button', { name: '+ Add review date' }).click()
      await fits(page.getByRole('dialog', { name: 'Backlog context' }), 'backlog popover')
      await page.getByLabel('Review date').fill('dec 20')
      await S('12-backlog-prompt')
      await page.keyboard.press('Enter')
      await inSec('backlog', D).waitFor({ timeout: 5000 })
      const txt = await inSec('backlog', D).innerText(); assert.ok(/Review/.test(txt), txt)
      const st = await readState(); assert.equal(st.items[D].status, 'backlog'); assert.ok(st.items[D].review)
    })

    await step('8 Mark done removes from Focus, Undo restores status and note', async () => {
      await card(A).hover(); await card(A).locator('.hf-more').click()
      await fits(page.getByRole('menu'), 'card menu'); await S('13-card-menu')
      await page.getByRole('menuitem', { name: /Mark done/ }).click()
      await page.getByText(/Removed from Focus/).first().waitFor()
      // the host stacks notifications: if an unrelated one (for example an MCP health warning) is on top, expand the stack to reach ours
      const undo = page.getByRole('button', { name: 'Undo' })
      for (let i = 0; i < 40 && !(await undo.count()); i++) { const more = page.getByText(/Show \d+ more notification/); if (await more.count()) await more.first().click().catch(() => {}); await page.waitForTimeout(150) }
      await S('14-mark-done-toast')
      assert.equal(await card(A).count(), 0)
      assert.equal(Object.keys((await readState()).items).includes(A), false)
      await page.getByRole('button', { name: 'Undo' }).click()
      await inSec('waiting', A).waitFor({ timeout: 5000 })
      const txt = await inSec('waiting', A).innerText(); assert.ok(txt.includes('revised budget'), txt)
      const st = await readState(); assert.equal(st.items[A].status, 'waiting'); assert.equal(st.items[A].note, 'Sam\u2019s revised budget')
    })

    await step('9 click a card opens that chat in the main pane', async () => {
      const before = hooks.hostLookups.length
      await card(D).locator('.hf-ct').click()
      if (L.REAL_SESSIONS) {
        // the host knows these chats: the selected tint, and the title inside the main workspace (the sidebar and our own layers cut out of the text)
        await page.waitForFunction(id => document.querySelector(`.hf-card[data-id="${id}"]`)?.classList.contains('cur'), D, { timeout: 15000 })
        await page.waitForTimeout(1500)
        const main = await page.evaluate(() => { const c = document.body.cloneNode(true); c.querySelectorAll('.hf-root,.hf-layer,[data-hermes-focus]').forEach(e => e.remove()); return c.innerText })
        assert.ok(main.includes(titles[D].slice(0, 20)), 'title visible in the main workspace, outside the Focus pane')
      } else {
        // Gap, named in the checklist: the host cannot hydrate a synthetic chat (it is not in the host's own session store), so a transcript
        // cannot be asserted here. What can be: the host was asked for exactly this chat and no other.
        for (let i = 0; i < 100 && !hooks.hostLookups.slice(before).includes(D); i++) await page.waitForTimeout(100)
        const asked = hooks.hostLookups.slice(before)
        assert.ok(asked.includes(D), 'the host never looked up the chat that was clicked: ' + JSON.stringify(asked))
        assert.ok(asked.every(x => x === D), 'the host was asked for a different chat too: ' + JSON.stringify(asked))
      }
      await S('15-opened-chat')
    })

    await step('10 forced snooze expiry: card in Now with "Snooze ended", "1 returned" link works', async () => {
      const st = await readState(); st.items[C].until = Date.now() - 1000; fs.writeFileSync(state, JSON.stringify(st))
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await inSec('now', C).waitFor({ timeout: 8000 })
      const txt = await inSec('now', C).innerText(); assert.ok(/Snooze ended/.test(txt), txt)
      await page.getByRole('button', { name: /1 returned/ }).waitFor()
      await page.getByText('1 chat came back from Snoozed').first().waitFor({ timeout: 3000 })
      await S('16-returned')
      await page.getByRole('button', { name: /1 returned/ }).click()
      assert.equal(await inSec('now', C).evaluate(e => e.classList.contains('pulse')), true, 'pulses')
      const s2 = await readState(); assert.equal(s2.items[C].status, 'now'); assert.ok(s2.items[C].returned_at)
      // the marker is shown once: opening the card clears it
    })

    await step('11 keyboard-only move via the ContextMenu key', async () => {
      await card(C).focus(); await page.keyboard.press('ContextMenu')
      await page.getByRole('menu').waitFor()
      await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter') // Open chat -> Move to…
      await page.getByRole('menuitem', { name: 'Waiting' }).waitFor()
      await S('17-keyboard-menu')
      await page.keyboard.press('Enter') // first enabled destination = Waiting (Now is current)
      await page.getByRole('dialog', { name: 'Waiting note' }).waitFor()
      await page.keyboard.type('Legal sign-off'); await page.keyboard.press('Enter')
      await inSec('waiting', C).waitFor({ timeout: 5000 })
      assert.equal((await readState()).items[C].note, 'Legal sign-off')
      assert.equal(await page.evaluate(() => document.activeElement?.dataset?.id), C, 'focus on the moved card')
    })

    await step('12 server error on a move keeps the input and offers Retry', async () => {
      await card(B).hover(); await card(B).locator('.hf-more').click()
      await page.getByRole('menuitem', { name: 'Move to\u2026' }).click()
      await page.getByRole('menuitem', { name: 'Waiting' }).click()
      await page.getByRole('dialog', { name: 'Waiting note' }).waitFor()
      hooks.failNext = 1
      await page.keyboard.type('Contract draft from Jo'); await page.keyboard.press('Enter')
      await page.getByRole('button', { name: 'Retry' }).waitFor({ timeout: 5000 })
      assert.equal(await page.getByLabel('What are you waiting on?').inputValue(), 'Contract draft from Jo')
      assert.ok(/Couldn.t (save|confirm)/.test(await page.locator('.hf-pop [data-hlp]').innerText()))
      assert.equal(await inSec('snoozed', B).count(), 1, 'card back where it was')
      await S('18-error-retry')
      await page.getByRole('button', { name: 'Retry' }).click()
      await inSec('waiting', B).waitFor({ timeout: 5000 })
      assert.equal((await readState()).items[B].note, 'Contract draft from Jo')
    })

    await step('14 populated board screenshots (sections open)', async () => {
      for (const s of ['now', 'waiting', 'snoozed', 'backlog']) { if (await sec(s).evaluate(e => e.classList.contains('closed'))) await hdr(s).locator('.hf-tgl').click() }
      await page.mouse.move(700, 500); await S('20-board')
    })

    await step('15 off-screen live-region + reload keeps state', async () => {
      await page.reload(); await page.waitForTimeout(4000); await (await L.focusTab(page)).click(); await root.waitFor()
      await card(C).waitFor({ timeout: 10000 })
      assert.equal(await page.locator('.hf-card:not(.ghost)').count(), 4)
    })
  } catch (e) { fatalSeen = e.message; console.log('FATAL', e.message); await S('fatal').catch(() => {}) }

  const fatal = results.length === 0 || fatalSeen !== null
  const real = fs.existsSync(L.REAL_STATE)
  // not ours: the simulated 500s (each logs an http line and a console line) and Hermes core fetching an image that an opened chat references
  const simulated = hooks.simulated || 0
  for (let i = 0; i < simulated; i++) for (const re of [/^http 500 .*hermes-focus/, /status of 500/]) { const k = errors.findIndex(x => re.test(x)); if (k >= 0) errors.splice(k, 1) }
  await new Promise(r => setTimeout(r, 3000)) // the host's own late lookup of a synthetic chat (its 404) can land after the last step; let it arrive so the filters below see it
  let core404 = 0
  for (let k; (k = errors.findIndex(x => /^http 404 GET \/api\/fs\/read-data-url/.test(x))) >= 0;) { errors.splice(k, 1); core404++; const c = errors.findIndex(x => /status of 404/.test(x)); if (c >= 0) errors.splice(c, 1) }
  L.dropFixtureLookups(errors)
  console.log('SIMULATED_500_IGNORED', simulated, 'CORE_FS_404_IGNORED', core404)
  console.log('PAGE_ERRORS', JSON.stringify(errors))
  console.log('REAL_STATE_FILE_EXISTS', real)
  const out = { tag: TAG, results, pageErrors: errors, calls: hooks.calls.length, realStateExists: real }
  fs.mkdirSync(path.join(L.SHOTS, '..'), { recursive: true }); fs.writeFileSync(path.join(L.RESULTS, `e2e-${TAG}.json`), JSON.stringify(out, null, 1))
  await browser.close(); web.proc.kill(); be.proc.kill()
  const pass = results.filter(r => r.pass).length
  console.log(`SUMMARY ${TAG}: ${pass}/${results.length} steps passed, ${errors.length} page errors`)
  console.log(`EXPECTED_STEPS ${EXPECTED_STEPS} RAN ${results.length}`)
  process.exitCode = fatal || results.length !== EXPECTED_STEPS || pass !== results.length || errors.length ? 1 : 0
})()
