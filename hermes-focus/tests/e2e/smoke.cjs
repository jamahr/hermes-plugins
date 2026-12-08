// Exploratory smoke: plugin loads, FOCUS tab present, pane renders against the scratch backend.
const L = require('./lib.cjs')
const fs = require('fs'), os = require('os'), path = require('path')
;(async () => {
  L.preflight('smoke')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-e2e-')), state = path.join(dir, 'state.json')
  const web = await L.startWebapp(state), be = await L.startBackend(state, 9411, 0)
  const { browser, page, errors, hooks } = await L.openPage(web.url, { backendPort: 9411, viewport: { width: 1280, height: 800 } })
  try {
    await page.waitForTimeout(5000)
    const tab = await L.focusTab(page); await tab.click(); await page.waitForTimeout(1500)
    console.log('ROOT', await page.evaluate(() => !!document.querySelector('.hf-root')))
    console.log('TEXT', JSON.stringify(await page.evaluate(() => document.querySelector('.hf-root')?.innerText)))
    await L.shot(page, '00-smoke')
    console.log('CALLS', JSON.stringify(hooks.calls))
  } catch (e) { console.log('FAIL', e.message); await L.shot(page, '00-smoke-fail') }
  console.log('ERRORS', JSON.stringify(errors))
  await browser.close(); web.proc.kill(); be.proc.kill()
  console.log('REAL_STATE_EXISTS', fs.existsSync(L.REAL_STATE), 'TEST_STATE_EXISTS', fs.existsSync(state))
})()
