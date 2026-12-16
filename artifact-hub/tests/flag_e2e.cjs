// Driven by flag_e2e.py (server + scratch roots). Playwright, one width x one theme per run.
const { chromium } = require("playwright-core");
const fs = require("fs");
const path = require("path");
const glob = require("child_process").execSync("ls -d ~/.cache/ms-playwright/chromium_headless_shell-*/*/chrome-headless-shell | tail -1").toString().trim();
const cfg = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const W = cfg.width, DARK = cfg.theme === "dark", PHONE = W <= 820;
const H = PHONE ? 844 : 800;
const tag = `${W}-${cfg.theme}`;
const results = [];
const check = (name, ok, detail) => { results.push({ name, ok: !!ok, detail }); console.log((ok ? "PASS " : "FAIL ") + name + (ok ? "" : "  " + JSON.stringify(detail))); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FLAG = "This screen isn't working";
const SELF = "this screen isn't working";

function logFor(rel) { const p = path.join(cfg.projects, rel, "FEEDBACK.md"); return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : ""; }
const entries = (text) => (text.match(/^\d+\. \*\*/gm) || []).length;

async function frameOf(page, urlPart) {
  for (let i = 0; i < 80; i++) {
    const f = page.frames().find((x) => x !== page.mainFrame() && (!urlPart || x.url().includes(urlPart)));
    if (f) { try { if (await f.evaluate(() => document.readyState === "complete")) return f; } catch (_) {} }
    await sleep(150);
  }
  return null;
}

async function waitFile(p, ms) { const end = Date.now() + ms; while (Date.now() < end) { if (fs.existsSync(p)) return true; await sleep(300); } return false; }

async function openSheetAndSend(page, label, opts) {
  // the sheet is open: textarea has focus, chips, note, Send disabled until he says something
  await sleep(450);
  const focused = await page.evaluate(() => document.activeElement && document.activeElement.tagName);
  check(`${label}: the box has the cursor`, focused === "TEXTAREA", focused);
  const sendDisabled = await page.evaluate(() => document.querySelector(".flag-send").disabled);
  check(`${label}: Send is off until there is something to send`, sendDisabled === true, sendDisabled);
  const note = await page.evaluate(() => (document.querySelector(".flag-note") || {}).textContent || "");
  check(`${label}: the sheet says what is captured`, /which screen this is/.test(note) && /picture/.test(note) && /feedback log/.test(note) && /No screenshot needed/.test(note), note);
  const chips = await page.$$eval(".flag-chips .chip-btn", (els) => els.map((e) => e.textContent));
  check(`${label}: four reasons offered`, chips.length === 4 && chips.includes("Too much text"), chips);
  if (PHONE) {
    const small = await page.evaluate(() => [...document.querySelectorAll(".sheet-flag .chip-btn, .sheet-flag .flag-send, .sheet-flag textarea, .sheet-flag .btn-row .btn")].map((e) => { const r = e.getBoundingClientRect(); return [e.className, Math.round(r.height)]; }).filter((x) => x[1] < 43.9));
    check(`${label}: sheet taps are 44 px or more`, small.length === 0, small);
  }
  const ov = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, sheet: (() => { const s = document.querySelector(".sheet-flag"); if (!s) return null; const r = s.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)]; })() }));
  check(`${label}: no sideways overflow`, ov.sw <= ov.iw && ov.sheet && ov.sheet[0] >= 0 && ov.sheet[1] <= ov.iw, ov);
  if (opts.shot) await page.screenshot({ path: path.join(cfg.shots, `sheet-${opts.shot}-${tag}.png`) });
  const ta = page.locator(".sheet-flag textarea");
  await ta.fill(opts.words);
  const chip = page.locator(".flag-chips .chip-btn", { hasText: "Too much text" });
  await chip.click();
  check(`${label}: a reason can be ticked`, (await chip.getAttribute("aria-pressed")) === "true");
}

async function send(page, label, expectLog, expectSurface) {
  const before = entries(logFor(expectLog));
  let posts = 0;
  const onReq = (r) => { if (r.method() === "POST" && r.url().endsWith("/screen-feedback")) posts++; };
  page.on("request", onReq);
  await page.evaluate(() => { const t = document.querySelector("#toast"); if (t) { t.textContent = ""; t.classList.remove("show"); } });   // no stale toast from the step before
  await page.locator(".flag-send").click();
  await page.waitForFunction(() => /Filed to/.test((document.querySelector("#toast") || {}).textContent || ""), null, { timeout: 8000 }).catch(() => {});
  page.off("request", onReq);
  const toast = await page.evaluate(() => (document.querySelector("#toast") || {}).textContent || "");
  check(`${label}: confirmation names where it went`, new RegExp(`^Filed to ${expectSurface} feedback \\(item \\d+\\)\\. Hermes will pick it up\\.`).test(toast), toast);
  check(`${label}: exactly one POST`, posts === 1, posts);
  const after = entries(logFor(expectLog));
  check(`${label}: exactly one new log entry`, after === before + 1, [before, after]);
  return toast;
}

(async () => {
  const browser = await chromium.launch({ executablePath: glob, args: ["--no-sandbox"] });
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, colorScheme: DARK ? "dark" : "light", hasTouch: PHONE, isMobile: PHONE, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push("console: " + m.text()); });
  const app = `${cfg.base}/dashboard-plugins/artifact-hub/app/index.html`;
  const probe = await page.request.get(`${cfg.base}/api/plugins/artifact-hub/screen-feedback`);
  check("the server has the route (the menu item shows only then)", probe.ok(), probe.status());

  // ---------------------------------------------------------------- (a) a Space
  if (!cfg.only || cfg.only === "space") {
    await page.goto(`${app}#/s/${cfg.space}`);
    const f = await frameOf(page, "/spaces/");
    check("space: the frame loaded", !!f);
    await sleep(800);
    // open a sheet INSIDE the Space first: it must be what gets captured
    const opener = f.locator("[data-open]:visible").first();
    const openSpec = await opener.getAttribute("data-open");
    await opener.click();
    await sleep(700);
    const sheetTitle = (await f.evaluate(() => { const s = document.querySelector("#sheet.on #sh-title, #sheet.on h2, #sheet.on h3"); return s ? s.textContent.trim() : ""; }));
    check("space: a sheet is open before the menu is used", sheetTitle.length > 0, openSpec);
    await page.locator(".sp-frame, iframe").first().screenshot({ path: path.join(cfg.shots, `seen-space-${tag}.png`) });
    const more = page.locator(".sp-more");
    check("space: ⋯ is in the toolbar", await more.isVisible());
    if (PHONE) { const bb = await more.boundingBox(); check("space: ⋯ tap is 44 px or more", bb && bb.width >= 43.9 && bb.height >= 43.9, bb); }
    await page.screenshot({ path: path.join(cfg.shots, `rest-space-${tag}.png`) });
    await more.focus(); await page.keyboard.press("Enter"); await page.keyboard.press("Tab");   // keyboard only: ⋯, Enter, Tab to the first item
    const item = page.locator(".sp-menu button", { hasText: FLAG });
    const kbFocus = await page.evaluate(() => (document.activeElement && document.activeElement.textContent || "").trim());
    check("space: keyboard: Tab from ⋯ reaches \"This screen isn't working\"", kbFocus === FLAG, kbFocus);
    check("space: menu shows \"This screen isn't working\" first", (await item.count()) === 1 && (await page.locator(".sp-menu button").first().innerText()) === FLAG);
    if (PHONE) { const bb = await item.boundingBox(); check("space: menu item is 44 px or more", bb && bb.height >= 43.9, bb); }
    const menuOther = await page.locator(".sp-menu button").allInnerTexts();
    check("space: same menu as Versions and Ask on a phone, flag-only on desktop", PHONE ? menuOther.length === 3 && menuOther.includes("Versions") && menuOther.includes("Ask") : (await page.locator(".sp-menu button:visible").count()) === 1, menuOther);
    await page.screenshot({ path: path.join(cfg.shots, `menu-space-${tag}.png`) });
    await item.press("Enter");
    await page.waitForSelector(".sheet-flag textarea");
    await openSheetAndSend(page, "space", { words: "I can't tell if the server is okay, the numbers have no verdict\nsecond line", shot: "space" });
    await send(page, "space", cfg.space_rel, cfg.space_surface);
    const log = logFor(cfg.space_rel);
    check("space: words are in the log verbatim", log.includes("I can't tell if the server is okay, the numbers have no verdict") && log.includes("   second line"), log.slice(-600));
    check("space: log names the open sheet", log.includes(`sheet "${sheetTitle}" open`), [sheetTitle, log.slice(-500)]);
    const capDir = (log.match(/Capture: (\S+)\/capture\.json/) || [])[1];
    const cap = capDir && fs.existsSync(capDir + "/capture.json") ? JSON.parse(fs.readFileSync(capDir + "/capture.json", "utf8")) : null;
    check("space: capture.json has surface, sheet, size, theme, device", cap && cap.surface.id === cfg.space && cap.state.sheet === sheetTitle && cap.state.viewport.w === W && cap.state.theme === cfg.theme && cap.state.device === (PHONE ? "phone" : "desktop"), cap && cap.state);
    check("space: data time was captured", cap && /^\d{4}-\d\d-\d\d/.test(cap.state.data_time), cap && cap.state.data_time);
    check("space: a reason was ticked and recorded", cap && cap.chips.length === 1 && cap.chips[0] === "Too much text");
    const png = capDir + "/screen.png";
    check("space: the picture was drawn", await waitFile(png, 30000), png);
    if (fs.existsSync(png)) fs.copyFileSync(png, path.join(cfg.shots, `picture-space-${tag}.png`));
    // offline: the words stay
    await page.goto(`${app}#/s/${cfg.space}`);
    await frameOf(page, "/spaces/");
    await page.locator(".sp-more").click();
    await page.locator(".sp-menu button", { hasText: FLAG }).click();
    await page.waitForSelector(".sheet-flag textarea");
    await page.locator(".sheet-flag textarea").fill("offline words stay");
    const n0 = entries(logFor(cfg.space_rel));
    await page.route("**/screen-feedback", (r) => (r.request().method() === "POST" ? r.abort() : r.continue()));
    await page.locator(".flag-send").click();
    await page.waitForFunction(() => (document.querySelector(".flag-status") || {}).textContent, null, { timeout: 6000 }).catch(() => {});
    const st = await page.evaluate(() => ({ s: (document.querySelector(".flag-status") || {}).textContent || "", v: document.querySelector(".sheet-flag textarea").value, open: !!document.querySelector(".sheet-flag") }));
    check("offline: the sheet stays open, his words stay, and it says so", st.open && st.v === "offline words stay" && /Your words are still here/.test(st.s), st);
    await page.unroute("**/screen-feedback");
    await page.locator(".flag-send").click();
    await page.waitForFunction(() => /Filed to/.test((document.querySelector("#toast") || {}).textContent || ""), null, { timeout: 8000 }).catch(() => {});
    check("offline: retry files exactly one entry", entries(logFor(cfg.space_rel)) === n0 + 1, [n0, entries(logFor(cfg.space_rel))]);
  }

  // ---------------------------------------------------------------- (b) a Desk page and (c) a study deck
  for (const [which, id, rel, surface] of [["desk", cfg.desk, "desk", "The Desk"], ["deck", cfg.deck, "catchall", "Screens with no feedback log of their own \\(Q4 roadmap deck\\)"]]) {
    if (cfg.only && cfg.only !== which) continue;
    await page.goto(`${app}#/a/${id}`);
    const f = await frameOf(page, "/render");
    check(`${which}: the frame loaded`, !!f);
    await sleep(700);
    await f.evaluate(() => window.scrollTo(0, 300)).catch(() => {});
    await sleep(300);
    const scrolled = await f.evaluate(() => Math.round(window.pageYOffset)).catch(() => 0);
    await page.locator("iframe.frame").screenshot({ path: path.join(cfg.shots, `seen-${which}-${tag}.png`) });
    const moreSel = PHONE ? '[data-act="more-bar"]' : '[data-act="more"]';
    const more = page.locator(moreSel);
    check(`${which}: ⋯ is in the ${PHONE ? "sticky footer" : "toolbar"}`, await more.isVisible());
    if (PHONE) {
      const bb = await more.boundingBox(); check(`${which}: footer ⋯ tap is 44 px or more`, bb && bb.width >= 43.9 && bb.height >= 43.9, bb);
      const top = await page.locator('[data-act="more"]').boundingBox(); check(`${which}: top ⋯ tap is 44 px or more`, top && top.width >= 43.9 && top.height >= 43.9, top);
      const foot = await page.evaluate(() => { const r = document.querySelector(".cfoot").getBoundingClientRect(); return [Math.round(r.bottom), window.innerHeight]; });
      check(`${which}: footer is docked at the bottom`, Math.abs(foot[0] - foot[1]) <= 1, foot);
    }
    await page.screenshot({ path: path.join(cfg.shots, `rest-${which}-${tag}.png`) });
    if (which === "deck") { await more.focus(); await page.keyboard.press("Enter"); } else await more.click();   // the deck is opened with the keyboard only
    const item = page.locator(`[data-act="${FLAG}"]`);
    await item.waitFor({ timeout: 4000 }).catch(() => {});
    const first = await page.evaluate(() => { const m = document.querySelector(".menu-body, .menu"); const b = m && m.querySelector(".mi"); return b ? b.textContent.trim() : ""; });
    check(`${which}: menu shows the item first`, first === FLAG, first);
    if (PHONE) { const bb = await item.boundingBox(); check(`${which}: menu item is 44 px or more`, bb && bb.height >= 43.9, bb); }
    await sleep(400);   // the phone menu slides up: shoot it settled
    const menuText = await page.evaluate(() => { const m = document.querySelector(".menu-body, .menu"); return m ? m.textContent : ""; });
    check(`${which}: no stray "null" text in the menu`, !/null/i.test(menuText), menuText.slice(0, 200));
    await page.screenshot({ path: path.join(cfg.shots, `menu-${which}-${tag}.png`) });
    if (which === "deck") {
      await sleep(250);
      const focusedAct = await page.evaluate(() => (document.activeElement && document.activeElement.getAttribute("data-act")) || "");
      check("deck: keyboard: the first menu item has focus after Enter on ⋯", focusedAct === FLAG || PHONE, focusedAct);   // a phone opens a sheet, not a popover
      if (focusedAct === FLAG) await page.keyboard.press("Enter"); else await item.click();
    } else await item.click();
    await page.waitForSelector(".sheet-flag textarea");
    await openSheetAndSend(page, which, { words: `${which}: this page does not tell me what to do next`, shot: which });
    await send(page, which, rel, surface);
    const log = logFor(rel);
    const capDir = (log.match(/Capture: (\S+)\/capture\.json/g) || []).pop().replace(/^Capture: /, "").replace(/\/capture\.json$/, "");
    const cap = JSON.parse(fs.readFileSync(capDir + "/capture.json", "utf8"));
    check(`${which}: right surface and routed`, cap.surface.id === id, cap.surface);
    if (which === "desk") check(`${which}: scroll position captured`, Math.abs(cap.state.scroll_y - scrolled) <= 2 && scrolled > 0, [cap.state.scroll_y, scrolled]);
    check(`${which}: version captured`, cap.state.version >= 1, cap.state);
    const png = capDir + "/screen.png";
    check(`${which}: the picture was drawn`, await waitFile(png, 30000), png);
    if (fs.existsSync(png)) fs.copyFileSync(png, path.join(cfg.shots, `picture-${which}-${tag}.png`));
  }
  check("0 JS errors", errors.length === 0, errors);
  fs.writeFileSync(path.join(cfg.shots, `results-${tag}.json`), JSON.stringify(results, null, 1));
  await browser.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`${results.length - failed} passed, ${failed} failed (${tag})`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log("FAIL crash " + e.stack); process.exit(2); });
