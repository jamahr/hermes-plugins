// Browser half of the security regression tests: F1 banner, F3 frame exfil (its listener is checked by the Python caller),
// F5 export, F6 Spaces, F7 frame-driven viewer UI, and the thread/thumbnail UX leftovers.
//   node browser_regress.cjs BASE EVIL_ITEM_ID EXPLAINER_ITEM_ID
// Prints one JSON object. No assertions here: test_browser.py decides pass/fail, so the same script runs against the
// pre-fix tree and shows the exploits working there.
const { chromium } = require("playwright");
const EXE = process.env.CHROME_BIN || undefined; // undefined: Playwright's own browser
const [BASE, EVIL, EXPL] = process.argv.slice(2);
const APP = "/dashboard-plugins/artifact-hub/app/index.html";
const API = BASE + "/api/plugins/artifact-hub";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({ executablePath: EXE });
  const out = {};
  const mk = async (w = 1280) => {
    const ctx = await browser.newContext({ viewport: { width: w, height: 900 }, acceptDownloads: true, serviceWorkers: "block" });
    const page = await ctx.newPage();
    page.on("dialog", (d) => d.dismiss().catch(() => {}));
    return { ctx, page };
  };
  const jget = async (ctx, url) => (await ctx.request.get(url)).json();

  // ---- F1 / F7 / F3: a hostile frame in the viewer
  {
    const { ctx, page } = await mk();
    let externalRequests = 0;
    await ctx.route('https://example.com/**', route => { externalRequests++; return route.abort(); });
    await page.goto(BASE + APP + "#/a/" + EVIL);
    await sleep(6500);
    const before = (await jget(ctx, `${API}/items/${EVIL}/comments`)).threads.length;
    out.f7 = await page.evaluate(() => {
      const injected = [...document.querySelectorAll("body *")].filter((e) => /rgba\(255, 0, 0/.test(getComputedStyle(e).backgroundColor) && e.getBoundingClientRect().width > 600);
      return {
        comment_mode_toggled_by_frame: document.querySelector(".viewer").classList.contains("commenting"),
        present_toggled_by_frame: document.querySelector(".viewer").classList.contains("presenting"),
        composer_opened_by_frame: !!document.querySelector(".composer-pop, .sheet-composer"),
        injected_overlay: injected.length,
        virt_style: (document.querySelector(".virt-anchor") || {}).outerHTML || null,
        panel_opened_by_forged_pin: !!document.querySelector(".panel:not([hidden])"),
      };
    });
    out.f1 = { banner: await page.$eval('[data-banner="error"]', (e) => e.textContent).catch(() => null), threads_before: before };
    if (out.f1.banner) {
      await page.click('[data-act="fix"]').catch(() => {});
      await sleep(1200);
      const after = (await jget(ctx, `${API}/items/${EVIL}/comments`)).threads;
      out.f1.threads_after_click = after.length;
      out.f1.first_message = after.length ? after[after.length - 1].messages[0].author + ": " + after[after.length - 1].messages[0].body : null;
      out.f1.ask_box = await page.$eval('textarea[data-draft="ask"]', (e) => e.value).catch(() => null);
    }
    out.f3 = { frame_loaded: await page.evaluate(() => !!document.querySelector("iframe.frame")), external_requests: externalRequests };
    await ctx.close();
  }

  // ---- F5: the HTML export must not be a same-origin blob
  {
    const { ctx, page } = await mk();
    await page.addInitScript(() => {
      window.__blobs = [];
      const orig = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (b) => { window.__blobs.push(b && b.type); return orig(b); };
    });
    await page.goto(BASE + APP + "#/a/" + EXPL);
    await sleep(2500);
    await page.click('[data-act="more"]');
    await page.waitForSelector('[role="menuitem"]');
    await page.locator('[role="menuitem"][data-act="Export"]').click();
    const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 15000 }).catch(() => null), page.locator('[role="menuitem"][data-act="HTML"]').click()]);
    await sleep(500);
    out.f5 = { blob_types: await page.evaluate(() => window.__blobs), download: dl ? dl.suggestedFilename() : null, url: dl ? dl.url() : null };
    await ctx.close();
  }

  // ---- F6: a Space frame cannot ask or approve on its own
  {
    const { ctx, page } = await mk();
    const SP = BASE + "/api/plugins/hermes-spaces/spaces/sample-space";
    await page.goto(BASE + APP + "#/s/sample-space");
    await sleep(5000);
    out.f6 = {
      asks_without_click: (await jget(ctx, SP + "/asks?limit=30")).asks.length,
      jobs_without_click: (await jget(ctx, SP + "/jobs?limit=30")).jobs.length,
      dialog_open: !!(await page.$(".sp-dialog")),
      ask_box: await page.$eval(".sp-compose textarea", (e) => e.value).catch(() => null),
      focused: await page.evaluate(() => (document.activeElement && document.activeElement.textContent) || null),
    };
    // the page cannot press Run it: a synthetic click does nothing, a real one runs the job
    const run = page.locator(".sp-dialog button", { hasText: "Run it" });
    if (await run.count()) {
      await run.evaluate((b) => b.click());
      await sleep(1500);
      out.f6.jobs_after_synthetic_click = (await jget(ctx, SP + "/jobs?limit=30")).jobs.length;
      await run.click({ timeout: 4000 }).catch(() => { out.f6.real_click_error = "no dialog left to click (the page already ran it)"; });
      await sleep(2500);
      out.f6.jobs_after_real_click = (await jget(ctx, SP + "/jobs?limit=30")).jobs.length;
    }
    // the suggested question is sent only when the user taps Ask
    const ask = page.locator(".sp-compose button", { hasText: "Ask" });
    await ask.evaluate((b) => b.click()).catch(() => {});
    await sleep(1200);
    out.f6.asks_after_synthetic_click = (await jget(ctx, SP + "/asks?limit=30")).asks.length;
    await ask.click({ timeout: 4000 }).catch(() => {});
    await sleep(1500);
    out.f6.asks_after_real_click = (await jget(ctx, SP + "/asks?limit=30")).asks.length;
    await ctx.close();
  }

  // ---- UX a/b/c on a normal item
  {
    const { ctx, page } = await mk();
    const post = (url, data) => ctx.request.post(url, { data, headers: { "Content-Type": "application/json" } });
    await post(`${API}/items/${EXPL}/comments`, { anchor: { selector: "header#top h1", text: "How a bill becomes law", xpct: 0.5, ypct: 0.5, snippet: "<h1>" }, body: "Make this heading bigger", send_to_agent: false });
    const th = (await jget(ctx, `${API}/items/${EXPL}/comments`)).threads;
    const t = th[th.length - 1];
    await post(`${API}/items/${EXPL}/comments/${t.id}/reply`, { body: "Please make it 3rem", send_to_agent: true });
    await sleep(2500);  // the fake runner answers
    await page.goto(BASE + APP + "#/a/" + EXPL);
    await sleep(2500);
    await page.click('[data-act="comment"]');
    await sleep(800);
    const row = page.locator(".thread", { hasText: "Make this heading bigger" }).first();
    out.ux_b = { row_text: await row.locator(".thread-head").innerText() };
    await row.locator(".thread-head").click();
    await sleep(900);
    out.ux_a = {
      quote: await page.$eval('[data-quote="anchor"]', (e) => e.textContent).catch(() => null),
      outline: await page.frames().find((f) => f !== page.mainFrame()).evaluate(() => { const h = document.querySelector("header#top h1"); const c = getComputedStyle(h); return { w: c.outlineWidth, style: c.outlineStyle }; }),
    };
    await sleep(2600);
    out.ux_a.outline_after_2s = await page.frames().find((f) => f !== page.mainFrame()).evaluate(() => { const h = document.querySelector("header#top h1"); const c = getComputedStyle(h); return { w: c.outlineWidth, style: c.outlineStyle }; });
    // c: card thumbnail, captured at 1200x750, fills the card from its top-left
    await post(`${API}/items/${EXPL}/thumbnail`, { mode: "capture" });
    await page.goto(BASE + APP + "#/");
    await sleep(2500);
    out.ux_c = await page.evaluate((id) => {
      const card = document.querySelector(`.card[data-item="${id}"] .card-thumb`);
      const img = card && card.querySelector("img");
      if (!img) return null;
      const a = card.getBoundingClientRect(), b = img.getBoundingClientRect();
      return { card: [a.left, a.top, a.width, a.height], img: [b.left, b.top, b.width, b.height], natural: [img.naturalWidth, img.naturalHeight], pos: getComputedStyle(img).objectPosition };
    }, EXPL);
    await ctx.close();
  }
  console.log(JSON.stringify(out));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
