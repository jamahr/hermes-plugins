// Makes docs/cover.png (1280x640, the repo social-preview card). Text only: no data from any install.
//   CHROME_BIN=/path/to/chrome [PLAYWRIGHT_PATH=/path/to/node_modules/playwright] node scripts/make_cover.cjs
const path = require('path')
let pw
for (const t of process.env.PLAYWRIGHT_PATH ? [process.env.PLAYWRIGHT_PATH, path.join(process.env.PLAYWRIGHT_PATH, 'playwright')] : ['playwright']) { try { pw = require(t); break } catch (_) { /* next */ } }
if (!pw) { console.log('SKIPPED: Playwright not found (npm i playwright, or set PLAYWRIGHT_PATH)'); process.exit(0) }
const html = `<!doctype html><meta charset=utf-8><style>
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:1280px;height:640px;background:#101114;font-family:"Helvetica Neue",Helvetica,Arial,"Liberation Sans",sans-serif;overflow:hidden}
.bar{position:absolute;left:0;top:0;bottom:0;width:16px;background:#e4a62a}
.eyebrow{position:absolute;left:96px;top:176px;font-size:24px;font-weight:700;letter-spacing:.16em;text-transform:uppercase;color:#e4a62a}
h1{position:absolute;left:96px;top:222px;font-size:112px;line-height:1.05;font-weight:800;letter-spacing:-.03em;color:#f5f2ea}
.sub{position:absolute;left:96px;top:372px;width:840px;font-size:38px;line-height:1.3;color:#a9abaa}
.foot{position:absolute;left:96px;top:572px;font-size:24px;color:#8b8d8c}
</style><div class=bar></div><div class=eyebrow>Hermes plugin</div><h1>Hermes Focus</h1>
<div class=sub>Triage your chats into<br>Now, Waiting, Snoozed and Backlog.</div><div class=foot>jamahr/hermes-plugins</div>`
;(async () => {
  const browser = await pw.chromium.launch({ headless: true, executablePath: process.env.CHROME_BIN || undefined, args: ['--no-sandbox'] })
  const page = await browser.newPage({ viewport: { width: 1280, height: 640 } })
  await page.setContent(html)
  const out = path.join(__dirname, '..', 'docs', 'cover.png')
  require('fs').mkdirSync(path.dirname(out), { recursive: true })
  await page.screenshot({ path: out })
  await browser.close()
  console.log(out)
})()
