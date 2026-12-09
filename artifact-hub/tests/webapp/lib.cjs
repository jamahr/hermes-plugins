// Test harness helpers for the Artifacts web app journeys (Playwright, plain node, no runner).
const { chromium } = require("playwright");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const os = require("os");
const http = require("http");

const CHROME = process.env.CHROME_BIN || undefined; // undefined: Playwright's own browser
const SHOTS = process.env.SHOTS_DIR || path.join(os.tmpdir(), "artifact-hub-qa", "screens");
const RESULTS = process.env.RESULTS_DIR || path.join(os.tmpdir(), "artifact-hub-qa", "results");

function parseArgs(argv) {
  const a = { width: 1280, height: 0, theme: "light", base: null, only: null, group: null, real: false };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--width") a.width = +argv[++i];
    else if (k === "--height") a.height = +argv[++i];
    else if (k === "--theme") a.theme = argv[++i];
    else if (k === "--base") a.base = argv[++i];
    else if (k === "--only") a.only = argv[++i].split(",");
    else if (k === "--group") a.group = argv[++i];
    else if (k === "--real") a.real = true;
  }
  return a;
}

function get(url) {
  return new Promise((res) => { http.get(url, (r) => { r.resume(); r.on("end", () => res(r.statusCode)); }).on("error", () => res(0)); });
}

async function startMock() {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const py = spawn("python3", [path.join(__dirname, "mock_api.py"), String(port)], { stdio: "ignore", detached: false });
  for (let i = 0; i < 50; i++) { if ((await get(`http://127.0.0.1:${port}/api/plugins/artifact-hub/health`)) === 200) break; await new Promise((r) => setTimeout(r, 100)); }
  return { base: `http://127.0.0.1:${port}`, stop: () => py.kill() };
}

async function run(journeys, args) {
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.mkdirSync(RESULTS, { recursive: true });
  let mock = null, base = args.base;
  if (!base) { mock = await startMock(); base = mock.base; }
  const browser = await chromium.launch({ executablePath: CHROME, args: ["--autoplay-policy=no-user-gesture-required"] });
  const phone = args.width < 640;
  const tag = `${args.width}-${args.theme}`;
  const results = [];
  const t0 = Date.now();
  if (args.real && process.env.HARNESS_SEED) {  // make sure the explainer has a few versions to browse
    const r = await (await fetch(base + "/api/plugins/artifact-hub/items")).json();
    const it = r.items.find((i) => /explain|how/i.test(i.title) && !/copy/i.test(i.title));
    const seedFile = path.join(process.env.HARNESS_SEED, path.basename(((await (await fetch(base + "/api/plugins/artifact-hub/items/" + it.id)).json()).source_path) || ""));
    for (let i = (it.current_version || 1); i < 3; i++) { fs.appendFileSync(seedFile, `\n<!-- seed edit ${i} -->\n`); await fetch(base + "/api/plugins/artifact-hub/items/" + it.id); }
  }
  const list = journeys.filter((j) => (!args.only || args.only.includes(j.name)) && (!args.group || j.group === args.group) && !(j.only === "phone" && !phone) && !(j.only === "desktop" && phone) && !(j.real && !args.real));
  for (const j of list) {
    const ctx = await browser.newContext({
      viewport: { width: args.width, height: args.height || (phone ? 844 : 800) }, deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone,
      colorScheme: args.theme, acceptDownloads: true, permissions: ["clipboard-read", "clipboard-write"], serviceWorkers: "block",
      userAgent: phone ? "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" : undefined,
    });
    const page = await ctx.newPage();
    const consoleErrors = [];
    const ignore = j.ignoreConsole || [];
    page.on("console", (m) => { if (m.type() === "error" && !ignore.some((re) => re.test(m.text()))) consoleErrors.push(m.text().slice(0, 200)); });
    page.on("pageerror", (e) => { if (!ignore.some((re) => re.test(e.message))) consoleErrors.push("pageerror: " + e.message.slice(0, 200)); });
    const T = makeT(page, ctx, base, args, tag, j);
    if (args.real && !process.env.SPACES_REAL) await page.route("**/api/plugins/hermes-spaces/spaces", (r) => r.fulfill({ json: { spaces: [
      { id: "sample-space", title: "Sample Space", icon: "brain", status: "All systems normal", headline: "All checks passed", artifact_updated_at: new Date(Date.now() - 35 * 60000).toISOString() },
      { id: "demo-checkins", title: "Demo check-ins", icon: "leaf", status: "Needs a look", headline: "Two reviews are overdue", artifact_updated_at: new Date(Date.now() - 30 * 3600000).toISOString() }] } }));
    const r = { journey: j.name, width: args.width, theme: args.theme, status: "pass", checks: [], ms: 0 };
    const t1 = Date.now();
    try {
      if (!args.real) await get(`${base}/__mock/reset`);
      await Promise.race([j.fn(T), new Promise((_, rej) => setTimeout(() => rej(new Error("journey timeout 40s")), 40000))]);
      if (!j.skipLayout) await T.layoutChecks();
      if (consoleErrors.length) T.check("no console errors", false, consoleErrors.join(" | "));
      else T.check("no console errors", true);
    } catch (e) {
      T.check("journey completed", false, String(e && e.message || e).split("\n")[0] + " @ " + ((String(e && e.stack || "").split("\n").find((l) => l.includes("journeys.cjs")) || "").trim().replace(/^.*journeys\.cjs/, "journeys.cjs")));
      try { await page.screenshot({ path: path.join(SHOTS, `FAIL-${j.name}-${tag}.png`) }); } catch (_) {}
    }
    r.checks = T.checks;
    r.status = T.checks.every((c) => c.ok) ? "pass" : "FAIL";
    r.ms = Date.now() - t1;
    results.push(r);
    console.log(`${r.status === "pass" ? "PASS" : "FAIL"} ${j.name} ${tag} (${r.ms} ms)` + (r.status === "pass" ? "" : "\n   " + T.checks.filter((c) => !c.ok).map((c) => `x ${c.name}: ${c.detail || ""}`).join("\n   ")));
    await ctx.close();
  }
  await browser.close();
  if (mock) mock.stop();
  const out = path.join(RESULTS, `${args.group || "all"}-${tag}.json`);
  fs.writeFileSync(out, JSON.stringify({ args, total_ms: Date.now() - t0, results }, null, 1));
  console.log(`done ${list.length} journeys in ${((Date.now() - t0) / 1000).toFixed(1)} s -> ${out}`);
  return results.every((r) => r.status === "pass");
}

function makeT(page, ctx, base, args, tag, journey) {
  const phone = args.width < 640;
  const T = {
    page, ctx, base, args, phone, tag, checks: [],
    APP: base + "/dashboard-plugins/artifact-hub/app/index.html",
    API: base + "/api/plugins/artifact-hub",
    check(name, ok, detail) { T.checks.push({ name, ok: !!ok, detail: ok ? undefined : detail }); return !!ok; },
    async expect(name, fn, detail) { let ok = false, d = detail; try { ok = !!(await fn()); } catch (e) { d = String(e.message || e).split("\n")[0]; } return T.check(name, ok, d); },
    async shot(name) { await page.waitForTimeout(380); const f = path.join(SHOTS, `${name || journey.name}-${tag}.png`); await page.screenshot({ path: f }); return f; },
    async api(p, opts) { opts = Object.assign({}, opts); if (opts.method && opts.method !== "GET") opts.headers = Object.assign({ "Content-Type": "application/json" }, opts.headers); const r = await ctx.request.fetch(T.API + p, opts); return r.json(); },
    async items() { return (await T.api("/items")).items; },
    async find(kind) {
      const its = await T.items();
      const deck = its.find((i) => /deck|slide/i.test(i.title) && !/copy/i.test(i.title));
      if (kind === "deck") return deck;
      if (kind === "broken") return its.find((i) => /broken|dashboard|error/i.test(i.title) && !/chart/i.test(i.title)) || null;
      return its.find((i) => /explain|nightly|how/i.test(i.title) && !/copy/i.test(i.title)) || its.find((i) => i !== deck && !/copy/i.test(i.title));
    },
    async go(hash) { await page.goto(T.APP + (hash || "#/")); await page.waitForLoadState("domcontentloaded"); },
    frame() { return page.frameLocator("iframe.frame"); },
    async openViewer(item, query) {
      await T.go("#/a/" + encodeURIComponent(item.id) + (query || ""));
      await page.waitForSelector(".viewer .vt-name:not(:text('Loading'))", { timeout: 8000 });
      await T.frameReady();
    },
    async frameReady() {
      await page.waitForFunction(() => { const f = document.querySelector("iframe.frame"); return f && f.contentDocument === null; }, null, { timeout: 8000 }).catch(() => {});
      await T.frame().locator("body").waitFor({ timeout: 8000 });
      await page.waitForTimeout(350);
    },
    // a new version of an item: mock = restore v1 (always bumps); real harness = edit its source file (HARNESS_SEED=<root>/seed)
    async newVersion(it) {
      const seed = process.env.HARNESS_SEED;
      if (args.real && seed) {
        const full = await T.api(`/items/${it.id}`);
        const f = path.join(seed, path.basename(full.source_path || ""));
        fs.appendFileSync(f, `\n<!-- edit ${Date.now()} -->\n`);
        await T.api(`/items/${it.id}`);
      } else await T.api(`/items/${it.id}/restore`, { method: "POST", data: { version: 1 } });
    },
    async toast(re, ms) { return page.waitForFunction((src) => new RegExp(src).test(document.getElementById("toast")?.classList.contains("show") ? document.getElementById("toast").textContent : ""), re.source, { timeout: ms || 5000 }).then(() => true, () => false); },
    async toastText() { return (await page.locator("#toast.show").textContent({ timeout: 4000 }).catch(() => "")) || ""; },
    async layoutChecks() {
      const r = await page.evaluate(() => {
        const out = { overflow: document.documentElement.scrollWidth - window.innerWidth, small: [] };
        const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        let n;
        while ((n = w.nextNode())) {
          const t = n.nodeValue.trim(); if (!t) continue;
          const el = n.parentElement; if (!el || el.closest("iframe, script, style")) continue;
          const cs = getComputedStyle(el); if (cs.visibility === "hidden" || cs.display === "none") continue;
          const rc = el.getBoundingClientRect(); if (!rc.width || !rc.height) continue;
          const fs = parseFloat(cs.fontSize);
          if (fs < 12) out.small.push(`${el.tagName.toLowerCase()}.${(el.className || "").toString().slice(0, 30)} ${fs}px "${t.slice(0, 20)}"`);
        }
        // visible elements poking past the right edge (excluding off-screen sheets mid-animation)
        out.wide = Array.from(document.querySelectorAll("body *")).filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > window.innerWidth + 1 && getComputedStyle(e).position !== "fixed" && !e.closest(".sheet, .pop, #toast, .threads, .page-tabs, iframe") && !e.closest("[style*='overflow']"); }).slice(0, 3).map((e) => e.tagName + "." + e.className);
        return out;
      });
      T.check(`no horizontal overflow (${args.width})`, r.overflow <= 0 && !r.wide.length, `scrollWidth over by ${r.overflow}; ${r.wide.join(",")}`);
      T.check("no text under 12px", r.small.length === 0, r.small.slice(0, 3).join("; "));
    },
  };
  return T;
}

module.exports = { parseArgs, run };
