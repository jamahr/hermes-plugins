// Makes the README pictures (docs/images/*.png) from the synthetic fixture only: invented chats, invented notes and
// summaries, the loopback test backend, and a crop that leaves out the host app's status bar. Stops everything at the end.
// usage: node tests/e2e/shoot.cjs [OUT_DIR]      (default OUT_DIR: <repo>/docs/images; same environment as the E2E suites)
const L = require('./lib.cjs')
const fs = require('fs'), os = require('os'), path = require('path')

const OUT = path.resolve(process.argv[2] || path.join(__dirname, '..', '..', 'docs', 'images'))
const WIDTH = 320
// crops: the sidebar alone, or the sidebar plus enough of the main pane for a prompt. The host app's status bar (the
// bottom 36 px of the window) stays out of every picture.
const VIEW_H = 940
const NARROW = { x: 0, y: 0, width: 324, height: VIEW_H - 36 }
const WIDE = { x: 0, y: 0, width: 660, height: VIEW_H - 36 }

function seed(sessions, now) {
  const H = 3600000, D = 86400000
  const byTitle = t => sessions.find(s => s.title === t).id
  const base = (id, o) => Object.assign({ id, status: 'now', note: null, until: null, review: null, returned_at: null, added_at: now, moved_at: now, summary: null, prev: null }, o)
  const sum = text => ({ text, generated_at: now, msg_count: 1000000 }) // never stale, so the background pass keeps the seeded text
  const items = {}
  const put = (title, o) => { const id = byTitle(title); items[id] = base(id, o) }
  put('Quarterly budget review', { summary: sum('Comparing Q3 spend against plan, with tooling flagged over ten percent') })
  put('Trip planning: Lisbon', { summary: sum('Four days in Lisbon in March, with Sintra and Belem swapped') })
  put('Debug flaky login test', { status: 'now', returned_at: now - 20 * 60000, summary: sum('Replace the fixed sleep in the login test with a wait on the page') })
  put('Draft the onboarding checklist', { status: 'waiting', note: 'Feedback from the finance team on the revised forecast', summary: sum('First-week checklist for a new analyst, drafted in four parts') })
  put('Refactor the invoice export script', { status: 'snoozed', until: now + 3 * H, summary: sum('Splitting a 400-line export function, starting with the amount formatter') })
  put('Plan the team offsite agenda', { status: 'snoozed', until: now + 2 * D + 5 * H, summary: sum('A day and a half: goals first, decisions and owners on day two') })
  put('Weekly meal plan and shopping list', { status: 'backlog', note: 'When the offsite dates are confirmed', summary: sum('Five dinners that use leftovers well, plus the shopping list') })
  put('Summarise the vendor contract', { status: 'backlog', note: 'Before the renewal notice date', review: new Date(new Date().setHours(9, 0, 0, 0)).getTime(), summary: sum('Renewal terms in five bullets: term, price cap, notice, exit, data return') })
  return { version: 1, rev: 5, items, removed: {} }
}

async function pass(dark, port, jobs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-shoot-')), state = path.join(dir, 'state.json')
  const web = await L.startWebapp(state), be = await L.startBackend(state, port, 0)
  const { browser, page } = await L.openPage(web.url, { backendPort: port, dark, viewport: { width: 1280, height: VIEW_H } })
  const api = async (p) => (await fetch(`http://127.0.0.1:${port}/api/plugins/hermes-focus${p}`)).json()
  const shot = async (name, clip = NARROW) => { await page.waitForTimeout(400); await page.screenshot({ path: path.join(OUT, name), clip }); console.log('wrote', name) }
  try {
    await page.waitForTimeout(5000)
    await (await L.focusTab(page)).click(); await page.locator('.hf-root').waitFor()
    const sessions = (await api('/desktop/sessions?limit=20')).sessions
    fs.writeFileSync(state, JSON.stringify(seed(sessions, Date.now())))
    await page.mouse.move(264, 400); await page.mouse.down(); await page.mouse.move(264 + (WIDTH - 260), 400, { steps: 8 }); await page.mouse.up(); await page.waitForTimeout(400)
    await page.evaluate(() => window.dispatchEvent(new Event('focus'))); await page.waitForTimeout(1500)
    for (const s of ['now', 'waiting', 'snoozed', 'backlog']) { if (await page.locator(`.hf-sec[data-sec="${s}"]`).evaluate(e => e.classList.contains('closed'))) await page.locator(`.hf-sec[data-sec="${s}"] .hf-tgl`).click() }
    // the Desktop's own unread marker on one chat (what a chat that finished in the background looks like), so the picture shows a lit dot
    await page.evaluate(id => window.__HERMES_PLUGIN_SDK__.markSessionUnreadFinished(id), sessions.find(s => s.title === 'Quarterly budget review').id); await page.waitForTimeout(500)
    await page.mouse.move(1000, 600)
    await jobs({ page, shot, sessions })
  } finally { await browser.close(); web.proc.kill(); be.proc.kill() }
}

;(async () => {
  L.preflight('shoot')
  if (L.REAL_SESSIONS) { console.log('refusing to make public pictures from real sessions: unset FOCUS_E2E_REAL_SESSIONS'); process.exit(2) }
  fs.mkdirSync(OUT, { recursive: true })
  await pass(false, 9480, async ({ page, shot, sessions }) => {
    await shot('01-board-light.png')
    const budget = sessions.find(s => s.title === 'Quarterly budget review').id
    const card = page.locator(`.hf-card[data-id="${budget}"]:not(.ghost)`)
    // the prompt that Move to... > Snoozed opens (a drop on the Snoozed header opens the same prompt)
    await card.hover(); await card.locator('.hf-more').click(); await page.getByRole('menuitem', { name: 'Move to\u2026' }).click()
    await page.getByRole('menuitem', { name: /^Snoozed/ }).click()
    await page.getByRole('dialog', { name: 'Snooze' }).waitFor()
    await page.getByLabel('Type a date').fill('fri 3pm')
    await shot('03-snooze-prompt.png', WIDE)
    await page.keyboard.press('Escape'); await page.waitForTimeout(300)
    // the target strip that appears when a section header is scrolled out of view
    await page.setViewportSize({ width: 1280, height: 420 }); await page.waitForTimeout(500)
    const f = await card.boundingBox()
    await page.mouse.move(f.x + f.width * 0.4, f.y + f.height * 0.35); await page.mouse.down(); await page.mouse.move(f.x + 60, f.y + 40, { steps: 6 }); await page.mouse.move(f.x + f.width * 0.4 + 24, f.y + 70, { steps: 4 })
    await page.locator('.hf-strip').waitFor({ timeout: 4000 })
    const dz = await page.locator('.hf-strip .hf-dz[data-drop="snoozed"]').boundingBox() // hover the lower edge of the Snoozed target so the dragged card covers as little of the labels as possible
    await page.mouse.move(dz.x + dz.width * 0.5, dz.y + dz.height - 3, { steps: 6 })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(OUT, '04-drag-strip.png'), clip: { x: 0, y: 0, width: 324, height: 384 } }); console.log('wrote 04-drag-strip.png')
    await page.keyboard.press('Escape'); await page.mouse.up(); await page.setViewportSize({ width: 1280, height: VIEW_H }); await page.waitForTimeout(500)
    // the card menu
    await card.hover(); await card.locator('.hf-more').click(); await page.getByRole('menuitem', { name: 'Move to\u2026' }).click()
    await shot('05-card-menu.png', WIDE)
  })
  await pass(true, 9481, async ({ shot }) => { await shot('02-board-dark.png') })
  console.log('done')
})().catch(e => { console.error(e); process.exit(1) })
