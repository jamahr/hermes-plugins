const {chromium} = require('playwright');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const url = (process.env.SPACES_BASE || 'http://127.0.0.1:9843') + '/plugin/tests/spaces/host.html';
const out = process.env.SHOTS_DIR || path.join(require('os').tmpdir(), 'artifact-hub-qa', 'screens'); fs.mkdirSync(out,{recursive:true});
(async()=>{
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_BIN||undefined,args:['--no-sandbox']});
try {
 for (const width of [390,1280]) for (const theme of ['light','dark']) {
  const page=await browser.newPage({viewport:{width,height:width===390?844:800},colorScheme:theme}); const errors=[];
  page.on('pageerror',e=>errors.push(e.message)); page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
  await page.goto(url+'?theme='+theme); await page.locator('iframe').waitFor(); const frame=page.frameLocator('iframe'); await frame.locator('[data-open]').first().waitFor(); await page.waitForTimeout(500);
  const metrics=await page.evaluate(()=>({overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth, small:[...document.querySelectorAll('.sp-root *')].filter(e=>e.getClientRects().length&&parseFloat(getComputedStyle(e).fontSize)<12).map(e=>e.outerHTML.slice(0,100))}));
  const fm=await page.frames()[1].evaluate(()=>({overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth}));
  assert(!metrics.overflow && !fm.overflow,JSON.stringify({metrics,fm})); assert.deepStrictEqual(metrics.small,[]); assert.deepStrictEqual(errors,[]);
  await page.screenshot({path:path.join(out,`spaces-${width}-${theme}.png`)}); console.log(`PASS render ${width}x${width===390?844:800} ${theme}: no errors, overflow, or UI text <12px`); await page.close();
 }
 const page=await browser.newPage({viewport:{width:1280,height:800}}); const errors=[]; let posts=0,questions=[]; page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});page.on('request',req=>{if(req.method()==='POST'&&req.url().endsWith('/act'))posts++;if(req.method()==='POST'&&req.url().endsWith('/ask'))questions.push(req.postDataJSON().question)});
 await page.goto(url); const f=page.frameLocator('iframe'); await f.locator('[data-open]').first().waitFor();
 await page.getByRole('button',{name:'Versions'}).click(); await page.getByRole('dialog').getByRole('heading',{name:'Earlier versions'}).waitFor(); await page.getByRole('dialog').getByText('Loading…').waitFor({state:'hidden'}); assert.equal(await page.getByRole('dialog').getByRole('button',{name:/restore/i}).count(),0); await page.getByRole('dialog').getByRole('button',{name:'Close'}).click(); console.log('PASS versions read-only');
 await f.locator('[data-open]').first().click(); await f.locator('#sheet.on').waitFor(); console.log('PASS artifact details sheet');
 await f.locator('#sheet .cls').first().click().catch(async()=>{await f.locator('#sheet button').filter({hasText:'×'}).first().click()});
 await f.locator('[data-ask]').first().click(); await page.waitForFunction(()=>document.querySelector('.sp-compose textarea').value!=='',null,{timeout:5000}); await page.waitForTimeout(400); assert.equal(questions.length,0,'nothing is sent until the user taps Ask'); await page.getByRole('button',{name:'Ask',exact:true}).last().click(); await page.locator('.sp-answer').first().waitFor(); const partial = await page.locator('.sp-answer').first().innerText(); assert(partial && partial !== 'Fake answer', 'expected a partial streamed answer'); await page.getByText('Fake answer',{exact:true}).first().waitFor({timeout:10000}); assert.equal(await page.locator('.sp-answer strong').first().innerText(),'Fake'); console.log('PASS answer rendered as Markdown (bold), no raw asterisks'); await page.getByText('Answered from the page data',{exact:true}).first().waitFor({timeout:10000}); assert.equal(questions.length,1); console.log('PASS streaming partial:', JSON.stringify(partial));
 await page.getByLabel('Question').fill('A typed follow-up'); await page.getByRole('button',{name:'Ask',exact:true}).last().click(); await page.waitForFunction(()=>[...document.querySelectorAll('.sp-answer')].filter(x=>x.textContent==='Fake answer').length===2,null,{timeout:12000}); assert.equal(questions[1],'A typed follow-up'); console.log('PASS click data-ask and typed follow-up; fake answer received twice');
 await page.getByRole('button',{name:'Close',exact:true}).first().click();
 await page.evaluate(()=>window.postMessage({type:'hermes-space-ask',prompt:'forged'},'*')); await page.waitForTimeout(500); assert.equal(questions.length,2); console.log('PASS other-window message ignored');
 await f.locator('[data-approve]').first().click(); await f.locator('[data-go]').first().click(); await page.getByRole('dialog').getByRole('button',{name:'Cancel'}).click(); assert.equal(posts,0); console.log('PASS cancel: 0 POST /act');
 await f.locator('[data-approve]').first().click(); await f.locator('[data-go]').first().click(); await page.getByRole('dialog').getByRole('button',{name:'Run it'}).click(); await page.locator('.sp-status').getByText(/Approval (queued|running|done) ·/).waitFor(); assert.equal(posts,1); console.log('PASS approval: exactly 1 POST /act; receipt:',await page.locator('.sp-status p').first().innerText());
 assert.deepStrictEqual(errors,[]); await page.close();
} finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exit(1)});
