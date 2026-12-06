const { chromium } = require('playwright');
const fs = require('fs');
const assert = require('assert');
const server = 'http://127.0.0.1:9891';
const root = process.env.JOURNEY_ROOT;
const exe = process.env.CHROME_BIN || undefined; // undefined: Playwright's own browser
(async () => {
  const browser = await chromium.launch({executablePath:exe, args:['--no-sandbox']});
  try {
    for (const [width, height, theme] of [[390,844,'dark'], [1280,800,'light']]) {
      const ctx = await browser.newContext({viewport:{width,height}, colorScheme:theme});
      const page = await ctx.newPage();
      const errors = []; page.on('pageerror', e => errors.push(e.message));
      const items = await (await page.request.get(server + '/api/plugins/artifact-hub/items')).json();
      const deck = items.items.find(i => i.layout === 'deck');
      await page.goto(server + '/dashboard-plugins/artifact-hub/app/index.html#/a/' + deck.id);
      const openShare = async () => {
        if (width < 600) {
          await page.locator('[data-act=more]').click();
          await page.locator('[role=menuitem][data-act=Share]').click();
        } else await page.locator('[data-act=share]').click();
      };
      await openShare();
      const sheet = page.locator('.sheet-share');
      await sheet.getByLabel('Who can see this').selectOption('public');
      await page.locator('.sheet-sm [data-confirm]').click();
      await sheet.locator('input[aria-label=Link]').waitFor();
      await page.waitForFunction(() => document.querySelector('.sheet-share input[aria-label=Link]')?.value.includes(':9892/s/'));
      const url = await sheet.getByLabel('Link', {exact:true}).inputValue();
      await sheet.locator('svg.qr').waitFor();
      await page.locator('.public-badge').first().waitFor();
      await sheet.getByLabel('Link expiry').selectOption('7');
      await page.waitForFunction(() => document.querySelector('.sheet-share')?.textContent.includes('Expires'));
      await sheet.getByLabel('Link expiry').selectOption('');
      await page.waitForFunction(() => document.querySelector('.sheet-share')?.textContent.includes('never expires'));
      const fresh = await browser.newContext({viewport:{width,height},colorScheme:theme});
      assert.deepStrictEqual(await fresh.cookies(), []);
      const publicPage = await fresh.newPage();
      let res = await publicPage.goto(url);
      assert.equal(res.status(),200);
      await publicPage.keyboard.press('ArrowRight');
      assert.equal(await publicPage.locator('#count').innerText(), '2 / 4');
      await fresh.close();
      await page.locator('.sheet-share .sheet-x').click();
      const source = root + '/seed/deck.html';
      fs.appendFileSync(source, '\n<!-- journey ' + width + ' -->\n');
      await page.request.get(server + '/api/plugins/artifact-hub/items/' + deck.id);
      await page.reload();
      await openShare();
      await sheet.getByText(/^Link shows v\d+; latest is v\d+$/).waitFor();
      await sheet.getByText('Update link to latest').click();
      const next = await sheet.getByLabel('Link', {exact:true}).inputValue();
      assert.equal(next,url);
      await sheet.getByText('Stop sharing').click();
      await page.locator('.sheet-sm [data-confirm]').click();
      await page.waitForFunction(() => !document.querySelector('.sheet-share input[aria-label=Link]')?.value.includes(':9892/s/'));
      const noCookies = await browser.newContext();
      res = await (await noCookies.newPage()).goto(url);
      assert.equal(res.status(),404);
      await noCookies.close();
      assert.deepStrictEqual(errors, []);
      console.log(`PASS ${width}-${theme}: confirm, public no-cookie scripts/ArrowRight, update same URL, revoke 404`);
      await ctx.close();
    }
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
