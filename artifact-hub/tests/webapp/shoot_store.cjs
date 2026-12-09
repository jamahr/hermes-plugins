// Screenshots + DOM checks of the web viewer over a served COPY of the store (plugin/tests/serve_store.py PORT STORE).
// usage: NODE_PATH=<playwright> node shoot_store.cjs --base http://127.0.0.1:9842 --width 1280|390 [--out qa]
const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const base = arg("--base", "http://127.0.0.1:9842"), width = +arg("--width", "1280"), OUT = arg("--out", path.join(__dirname, "../../../qa"));
const phone = width < 640;
const fails = [];
const check = (name, ok, detail) => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  " + detail : "")); if (!ok) fails.push(name); };
const api = async (p) => (await fetch(base + "/api/plugins/artifact-hub" + p)).json();

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const live = (await api("/deliverables")).deliverables, archived = (await api("/deliverables?archived=1")).deliverables;
  const study = live.find((d) => /^Desk design study/.test(d.title)), many = archived.find((d) => /build parts$/.test(d.title));
  check("store has a multi-page study and a 14-page deliverable", !!study && !!many && many.page_count === 14);
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined });
  const ctx = await browser.newContext({
    viewport: { width, height: phone ? 844 : 800 }, deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone, serviceWorkers: "block",
    userAgent: phone ? "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" : undefined,
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message)));
  const go = async (hash) => { await page.goto(base + "/dashboard-plugins/artifact-hub/app/index.html" + hash); await page.waitForTimeout(1200); };
  const shot = async (name) => { await page.waitForTimeout(700); await page.screenshot({ path: path.join(OUT, `${name}-${width}.png`) }); };
  const noOverflow = () => page.evaluate(() => { const b = document.querySelector(".pages-bar"); return b.scrollWidth <= b.clientWidth + 1 && document.documentElement.scrollWidth <= window.innerWidth + 1; });

  // grid
  await go("#/");
  await page.waitForSelector("article.card", { timeout: 15000 });
  const cards = await page.locator("article.card").count();
  check("grid: one card per deliverable", cards === live.length, `${cards} cards, ${live.length} deliverables`);
  check("grid: the GT build parts are not on the grid", !(await page.locator("body").innerText()).includes("build parts"));
  await shot("deliverables-web-grid");

  // a 5-page study: numbered tabs
  await go("#/d/" + encodeURIComponent(study.id));
  await page.waitForSelector(".pages-bar .page-tab", { timeout: 15000 });
  const tabs = await page.locator(".page-tab").allInnerTexts();
  check("5 pages: tabs, each starts with its number", tabs.length === study.page_count && tabs.every((t, i) => t.replace(/\s+/g, " ").trim().startsWith(String(i + 1))), JSON.stringify(tabs.map((t) => t.replace(/\s+/g, " ").slice(0, 22))));
  check("5 pages: nothing past the edge", await noOverflow());
  await shot("deliverables-web-open");

  // page menu + Move to…
  await go("#/d/" + encodeURIComponent(study.id) + "?p=" + encodeURIComponent(study.pages[1].id));
  await page.waitForSelector(".pages-bar .page-tab");
  await page.click('[data-act="more"]');
  await page.waitForSelector('[role="menu"] [role="menuitem"]');
  const labels = (await page.locator('[role="menu"] [role="menuitem"] .mi-label').allTextContents()).map((x) => x.trim());
  check("page menu: Move to…, Split out, Set as cover", ["Move to…", "Split out", "Set as cover"].every((x) => labels.includes(x)), labels.join(" | "));
  await shot("deliverables-web-page-menu");
  await page.locator('[role="menuitem"][data-act="Move to…"]').click();
  await page.waitForSelector(".sheet-pick [data-did]");
  check("Move to… lists the other deliverables", (await page.locator(".sheet-pick [data-did]").count()) === live.length - 1);
  await shot("deliverables-web-move-to");

  // 14 pages: prev/next + numbered list
  await go("#/d/" + encodeURIComponent(many.id) + "?p=" + encodeURIComponent(many.pages[7].id));
  await page.waitForSelector(".pages-bar .page-pick", { timeout: 15000 });
  check("14 pages: no tab strip", (await page.locator(".page-tab").count()) === 0);
  check("14 pages: nothing runs off the right edge", await noOverflow());
  check("14 pages: picker shows number 8 and the page title", (await page.locator(".page-pick .page-tab-n").textContent()).trim() === "8" && (await page.locator(".page-pick-title").textContent()) === many.pages[7].title);
  await shot("deliverables-web-open-many");
  await page.locator(".page-pick").click();
  await page.waitForSelector(".page-list-pop .page-opt");
  const rows = await page.locator(".page-list-pop .page-opt").evaluateAll((els) => els.map((e) => ({ n: e.querySelector(".page-tab-n").textContent, t: e.querySelector(".mi-label").textContent, clipped: e.querySelector(".mi-label").scrollWidth > e.querySelector(".mi-label").clientWidth + 1 })));
  check("14 pages: the list holds every page, numbered, whole titles", rows.length === 14 && rows.every((r, i) => r.n === String(i + 1) && r.t === many.pages[i].title && !r.clipped), `${rows.length} rows`);
  const inView = await page.evaluate(() => { const r = document.querySelector(".page-list-pop").getBoundingClientRect(); return r.left >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight; });
  check("14 pages: the list fits the screen", inView);
  await shot("deliverables-web-page-list");
  await page.locator(".page-list-pop .page-opt").nth(2).click();
  await page.waitForFunction((p) => location.hash.includes("p=" + encodeURIComponent(p)), many.pages[2].id, { timeout: 5000 });
  check("picking row 3 opens page 3", true);
  check("no page errors", errors.length === 0, JSON.stringify(errors.slice(0, 3)));
  await browser.close();
  console.log(fails.length ? "FAILED: " + fails.join("; ") : "ALL PASS");
  process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
