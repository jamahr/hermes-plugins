// Visual states seeded straight into the TEST state file: long titles/notes/summaries, returned, due review,
// deleted chat, selected card, loading skeleton and failed read. usage: node visual.cjs --width 260|320 [--dark]
const L = require('./lib.cjs')
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert')
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i < 0 ? d : (process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : true) }
const WIDTH = +arg('width', 260), DARK = !!arg('dark', false), TAG = `v-w${WIDTH}-${DARK ? 'dark' : 'light'}`
;(async () => {
  L.preflight('visual')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-e2e-')), state = path.join(dir, 'state.json')
  const port = 9460 + (WIDTH === 320 ? 1 : 0) + (DARK ? 2 : 0)
  const web = await L.startWebapp(state), be = await L.startBackend(state, port, 0)
  const { browser, page, errors, hooks } = await L.openPage(web.url, { backendPort: port, dark: DARK, viewport: { width: 1280, height: 860 } })
  const S = n => L.shot(page, `${TAG}-${n}`)
  const api = async (m, p, b) => { const r = await fetch(`http://127.0.0.1:${port}/api/plugins/hermes-focus${p}`, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); return r.json() }
  const out = []
  try {
    // first load before anything exists: a slow server shows the skeleton, a failed one the retry panel
    hooks.failIf = req => req.method() === 'GET' && /desktop\/state/.test(req.url())
    await page.waitForTimeout(5000); await L.verifyHost(page, web.url); await (await L.focusTab(page)).click(); await page.locator('.hf-root').waitFor()
    await page.getByText('Couldn\u2019t load Focus').waitFor({ timeout: 8000 }); await S('failed-read'); out.push('failed-read ok')
    hooks.failIf = null
    await page.getByRole('button', { name: 'Retry' }).click(); await page.getByText('Keep active conversations').waitFor({ timeout: 8000 }); out.push('retry ok')
    if (WIDTH !== 260) { await page.mouse.move(264, 400); await page.mouse.down(); await page.mouse.move(264 + (WIDTH - 260), 400, { steps: 8 }); await page.mouse.up(); await page.waitForTimeout(400) }
    const ss = (await api('GET', '/desktop/sessions?limit=12')).sessions
    const now = Date.now(), H = 3600000, D = 86400000
    const base = (s, o) => Object.assign({ id: s.id, status: 'now', note: null, until: null, review: null, returned_at: null, added_at: now, moved_at: now, summary: null, prev: null }, o)
    const sum = t => ({ text: t, generated_at: now, msg_count: 1000000 }) // never stale, so the seeded text survives the background pass
    const items = {}
    const put = (i, o) => { items[ss[i].id] = base(ss[i], o) }
    put(0, { status: 'now', summary: sum('Comparing Q3 spend against plan, with tooling flagged over ten percent') })
    put(1, { status: 'now', status0: 1, returned_at: now - 40 * 60000 })
    put(2, { status: 'now' })
    put(3, { status: 'waiting', note: 'Feedback from the finance team on the revised forecast and the variance notes', summary: sum('First-week checklist for a new analyst, drafted in four parts') })
    put(4, { status: 'snoozed', until: now + 3 * H, summary: sum('Replace the fixed sleep in the login test with a wait on the page') })
    put(5, { status: 'snoozed', until: now + 2 * D + 5 * H })
    put(6, { status: 'backlog', note: 'After the budget draft is reviewed by the whole team', review: new Date(new Date().setHours(9, 0, 0, 0)).getTime() })
    put(7, { status: 'backlog', note: 'When the offsite dates are confirmed' })
    put(8, { status: 'now', summary_fail: { at: now, msg_count: 1 } })
    items['20990101_000000_gone00'] = { id: '20990101_000000_gone00', status: 'waiting', note: 'A reply', until: null, review: null, returned_at: null, added_at: now, moved_at: now, summary: null, prev: null }
    fs.writeFileSync(state, JSON.stringify({ version: 1, rev: 5, items, removed: {} }))
    await page.evaluate(() => window.dispatchEvent(new Event('focus'))); await page.waitForTimeout(1500)
    for (const s of ['now', 'waiting', 'snoozed', 'backlog']) { if (await page.locator(`.hf-sec[data-sec="${s}"]`).evaluate(e => e.classList.contains('closed'))) await page.locator(`.hf-sec[data-sec="${s}"] .hf-tgl`).click() }
    await page.mouse.move(900, 600); await S('board'); out.push('board shot')
    // open the chat of the first card so the selected state shows
    await page.locator(`.hf-card[data-id="${ss[0].id}"] .hf-ct`).click(); await page.waitForTimeout(2500); await page.mouse.move(900, 600); await S('selected')
    // geometry checks: nothing escapes the pane, titles stay on one line
    const geo = await page.evaluate(() => { const r = document.querySelector('.hf-root').getBoundingClientRect(); const bad = []; document.querySelectorAll('.hf-root .hf-card *').forEach(e => { const b = e.getBoundingClientRect(); if (b.width && (b.right > r.right + 0.5 || b.left < r.left - 0.5)) bad.push(e.className || e.tagName) }); const titles = Array.from(document.querySelectorAll('.hf-ct')).map(e => e.getBoundingClientRect().height); const sums = Array.from(document.querySelectorAll('.hf-sum')).map(e => Math.round(e.getBoundingClientRect().height)); return { bad: bad.slice(0, 4), maxTitleH: Math.max(...titles), sumHeights: sums, wide: document.querySelector('.hf-root').classList.contains('wide') } })
    console.log('GEOMETRY', JSON.stringify(geo)); assert.deepEqual(geo.bad, []); assert.ok(geo.maxTitleH < 22, 'titles are one line')
    // ---- measured polish checks (the vision model is not trusted for geometry) ----
    const wid = ss[3].id, cardSel = `.hf-card[data-id="${wid}"]`
    const m0 = await page.evaluate(sel => { const c = document.querySelector(sel), q = x => c.querySelector(x).getBoundingClientRect(); return { title: q('.hf-ct'), age: q('.hf-age'), more: q('.hf-more'), sumL: q('.hf-sum').left, stL: q('.hf-st > span').left, ico: q('.hf-st svg'), card: c.getBoundingClientRect(), moreOp: getComputedStyle(c.querySelector('.hf-more')).opacity } }, cardSel)
    await page.locator(cardSel).hover(); await page.waitForTimeout(250)
    const m1 = await page.evaluate(sel => { const c = document.querySelector(sel), q = x => c.querySelector(x).getBoundingClientRect(); return { title: q('.hf-ct'), age: q('.hf-age'), more: q('.hf-more'), moreOp: getComputedStyle(c.querySelector('.hf-more')).opacity } }, cardSel)
    await S('hover-slot')
    assert.equal(m0.moreOp, '0'); assert.equal(m1.moreOp, '1', 'more button appears on hover')
    assert.ok(Math.abs(m0.title.width - m1.title.width) < 0.5, 'title width does not jump on hover')
    assert.ok(Math.abs(m0.age.left - m1.age.left) < 0.5 && m1.age.width > 0, 'time stays where it was and stays visible')
    assert.ok(m1.more.left >= m1.age.right - 0.5 && m1.more.right <= m0.card.right, 'the more button sits beside the time, inside the card')
    assert.ok(Math.abs(m0.sumL - m0.title.left) < 1.5, `summary aligns with the title (${m0.sumL} vs ${m0.title.left})`)
    assert.ok(Math.abs(m0.ico.left - m0.title.left) < 0.6, `status icon sits on the title's left edge (icon ${m0.ico.left} vs title ${m0.title.left})`)
    assert.ok(Math.abs(m0.stL - (m0.ico.right + 4)) < 0.6, `status text follows the icon at a 4 px gap (${m0.stL} vs ${m0.ico.right})`)
    assert.ok(Math.abs((m0.title.left - m0.card.left) - 32) < 0.6, `title starts 32 px into the card, where Sessions row titles start (${m0.title.left - m0.card.left})`)
    const sty = await page.evaluate(() => { const h = document.querySelector('.hf-sech'), cnt = document.querySelector('.hf-sech .hf-cnt'), sum = document.querySelector('.hf-sum'), cur = document.querySelector('.hf-card.cur'); const g = getComputedStyle; const tok = v => { const i = document.createElement('i'); i.style.color = `var(${v})`; document.body.appendChild(i); const c = g(i).color; i.remove(); return c }; return { hdrBg: g(h).backgroundColor, rootBg: getComputedStyle(document.querySelector('.hf-root')).getPropertyValue('--hf-bg'), hdrFs: g(h).fontSize, hdrLs: g(h).letterSpacing, hdrTt: g(h).textTransform, hdrColor: g(h).color, accent: tok('--ui-accent'), cntColor: g(cnt).color, secondary: tok('--ui-text-secondary'), tertiary: tok('--ui-text-tertiary'), sumColor: g(sum).color, curBgImage: cur ? g(cur).backgroundImage : 'none', curShadow: cur ? g(cur).boxShadow : '', age: g(document.querySelector('.hf-age')).color } })
    console.log('STYLE', JSON.stringify(sty))
    assert.equal(sty.hdrTt, 'uppercase'); assert.ok(parseFloat(sty.hdrFs) < 11); assert.equal(sty.hdrColor, sty.accent)
    assert.equal(sty.hdrBg.replace(/\s/g, ''), sty.rootBg.replace(/\s/g, ''), 'header is not a filled bar: same colour as the pane')
    assert.equal(sty.sumColor, sty.secondary); assert.equal(sty.cntColor, sty.secondary); assert.equal(sty.age, sty.secondary)
    if (sty.curBgImage === 'none' && !L.REAL_SESSIONS) console.log('NOTRUN selected-card tint check: the host app drops a chat it does not know, so no card stays selected (FOCUS_E2E_REAL_SESSIONS=1 runs it)'); else { assert.ok(/gradient/.test(sty.curBgImage), 'open chat uses the row-active tint'); assert.ok(!/1\.5px|2px/.test(sty.curShadow), 'no heavy ring on the selected card: ' + sty.curShadow) }
    out.push('geometry + style checks ok')
    // deleted chat card
    const gone = page.locator('.hf-card[data-id="20990101_000000_gone00"]'); assert.ok(/Chat no longer exists/.test(await gone.innerText())); out.push('deleted card ok')
    await gone.locator('[data-rm]').click(); await page.waitForTimeout(500); assert.equal(await gone.count(), 0); out.push('deleted card removable')
    // persisted failure shows Retry (no automatic retry); a manual Retry works
    await S('summary-failed-state')
    const failCard = page.locator(`.hf-card[data-id="${ss[8].id}"]`); assert.ok(/Couldn.t summarize/.test(await failCard.innerText())); await failCard.locator('[data-gen]').click()
    await page.waitForFunction(id => !/Couldn.t summarize/.test(document.querySelector(`.hf-card[data-id="${id}"]`).innerText), ss[8].id, { timeout: 8000 }); out.push('retry works')
    // the due-review chip and returned chip are present
    assert.ok(await page.getByRole('button', { name: /1 to review/ }).count()); assert.ok(await page.getByRole('button', { name: /1 returned/ }).count()); out.push('chips ok')
    // tooltips
    const tip = await page.locator(`.hf-card[data-id="${ss[3].id}"]`).getAttribute('title'); assert.ok(/Waiting on: Feedback from the finance team/.test(tip)); out.push('tooltip has full note')
    // popover for edit
    await page.locator(`.hf-card[data-id="${ss[3].id}"]`).hover(); await page.locator(`.hf-card[data-id="${ss[3].id}"] .hf-more`).click()
    await page.getByRole('menuitem', { name: 'Edit waiting note' }).click(); await page.getByRole('dialog', { name: 'Waiting note' }).waitFor(); await S('edit-popover'); await page.keyboard.press('Escape')
    await page.locator(`.hf-card[data-id="${ss[4].id}"]`).hover(); await page.locator(`.hf-card[data-id="${ss[4].id}"] .hf-more`).click()
    await page.getByRole('menuitem', { name: 'Reschedule' }).click(); await page.getByRole('dialog', { name: 'Snooze' }).waitFor(); await S('reschedule-popover'); await page.keyboard.press('Escape')
  } catch (e) { console.log('FAIL', e.message.split('\n')[0]); await S('fatal').catch(() => {}); out.push('FAIL ' + e.message.split('\n')[0]); process.exitCode = 1 }
  console.log(JSON.stringify(out)); L.dropFixtureLookups(errors)
  // the failed-read check forces the state GET to fail on purpose (hooks.failIf); those 500s are ours, not the plugin's
  const forced = errors.filter(e => /^http 500 GET .*hermes-focus\/desktop\/state/.test(e) || /status of 500/.test(e)); const real = errors.filter(e => !forced.includes(e))
  console.log('FORCED_500_IGNORED', forced.length); console.log('PAGE_ERRORS', JSON.stringify(real)); console.log('REAL_STATE_FILE_EXISTS', fs.existsSync(L.REAL_STATE))
  const failed = out.some(x => /^FAIL/.test(x)); if (real.length) process.exitCode = 1
  const EXPECTED_CHECKS = 9 // every check must run: a run that stopped early (or skipped one) is a failure, not a pass
  console.log(`EXPECTED_CHECKS ${EXPECTED_CHECKS} RAN ${out.length - (failed ? 1 : 0)}`); if (out.length - (failed ? 1 : 0) !== EXPECTED_CHECKS) process.exitCode = 1
  console.log(`SUMMARY visual ${TAG}: ${out.length - (failed ? 1 : 0)} checks passed${failed ? ', 1 FAILED' : ''}, ${real.length} page errors`)
  await browser.close(); web.proc.kill(); be.proc.kill()
})()
