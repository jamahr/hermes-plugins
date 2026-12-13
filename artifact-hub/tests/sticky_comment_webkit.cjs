// WebKit (iPhone 15 profile) half of tests/sticky_comment_e2e.py. Run by it when Playwright WebKit is available; prints one line "WEBKIT_RESULT {checks, notes}".
//   node sticky_comment_webkit.cjs BASE_URL ITEM_ID [PLAYWRIGHT_CORE_DIR]
// WebKit comes from PLAYWRIGHT_BROWSERS_PATH (+ LD_LIBRARY_PATH / PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS where the host lacks system libs).
const [,, base, id, pwdir] = process.argv;
const { webkit, devices } = require(pwdir || "playwright-core");
const SECTION_H = 600, HEAD_H = 100, N = 60;
(async () => {
  const checks = {}, notes = {};
  const b = await webkit.launch();
  const ctx = await b.newContext({ ...devices["iPhone 15"], serviceWorkers: "block" });
  const p = await ctx.newPage();
  const vp = p.viewportSize(); const H = vp.height;
  await p.goto(`${base}/dashboard-plugins/artifact-hub/app/index.html#/a/${id}`);
  await p.waitForSelector(".viewer");
  await p.evaluate(() => {
    window.__m = []; window.__fy = 0;
    addEventListener("message", (e) => { const f = document.querySelector("iframe.frame"); if (f && e.source === f.contentWindow && e.data && e.data.source === "artifact-hub") { __m.push(e.data); if (e.data.type === "scroll") window.__fy = e.data.y; } });
    window.__post = (m) => document.querySelector("iframe.frame").contentWindow.postMessage(Object.assign({ source: "artifact-hub" }, m), "*");
  });
  await p.waitForTimeout(3500);
  const rect = (s) => p.evaluate((s) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height, shown: cs.display !== "none" && r.width > 0 && r.height > 0 }; }, s);
  const fy = () => p.evaluate(() => window.__fy);
  const scrollTo = async (y) => { await p.evaluate((y) => __post({ type: "scrollto", y }), y); await p.waitForTimeout(1200); return fy(); };
  const threads = async () => ((await (await fetch(`${base}/api/plugins/artifact-hub/items/${id}/comments`)).json()).threads || []);
  const n0 = (await threads()).length;
  const ctl = await rect("[data-act=comment-bar]"), foot = await rect(".cfoot"), fr = await rect("iframe.frame");
  checks["webkit 1 docked Comment footer, flush with the bottom edge"] = !!(ctl && ctl.shown && foot && Math.abs(foot.b - H) <= 1.5);
  checks["webkit 1 Comment in the bottom thumb zone, >= 44 px tall"] = !!(ctl && (ctl.t + ctl.b) / 2 > H * 0.75 && ctl.h >= 44);
  checks["webkit 1 the frame ends where the footer begins"] = !!(fr && foot && fr.b <= foot.t + 0.5);
  const total = HEAD_H + N * SECTION_H + 40;
  const target = Math.floor(0.7 * (total - fr.h));
  const y0 = await scrollTo(target);
  checks["webkit 2 scrolled to 70 %"] = !!(y0 && Math.abs(y0 - target) <= 3);
  const c2 = await rect("[data-act=comment-bar]");
  checks["webkit 2 at 70 % the Comment control is on screen, same place"] = !!(c2 && c2.shown && c2.b <= H && ctl && Math.abs(c2.t - ctl.t) <= 1);
  if (!c2 || !c2.shown) {   // old app: nothing to tap, the flow cannot continue
    checks["webkit 4 tapping Comment turns comment mode on"] = false;
    await b.close(); console.log("WEBKIT_RESULT " + JSON.stringify({ checks, notes })); return;
  }
  const fr0 = await rect("iframe.frame");
  await p.touchscreen.tap((c2.l + c2.r) / 2, (c2.t + c2.b) / 2);
  await p.waitForTimeout(1000);
  const y1 = await fy(), fr1 = await rect("iframe.frame");
  checks["webkit 4 tapping Comment turns comment mode on"] = await p.evaluate(() => document.querySelector(".viewer").classList.contains("commenting"));
  checks["webkit 4 scroll position unchanged, frame did not resize"] = !!(y0 != null && y1 != null && Math.abs(y1 - y0) <= 2 && Math.abs(fr1.h - fr0.h) <= 0.5);
  const ty = fr1.t + fr1.h * 0.5, tx = fr1.l + fr1.w * 0.5;
  await p.evaluate(() => { __m.length = 0; });
  await p.touchscreen.tap(tx, ty);
  const composer = await p.waitForSelector(".sheet-composer textarea, .composer textarea, .composer-pop textarea", { timeout: 5000 }).catch(() => null);
  const expected = Math.floor((y1 + (ty - fr1.t) - HEAD_H) / SECTION_H);
  checks["webkit 5 tapping the page opens the composer"] = !!composer;
  const picks = await p.evaluate(() => __m.filter((m) => m.type === "pick").map((m) => (m.anchor || {}).selector));
  notes["webkit 5"] = `expected #s${expected}, picked ${JSON.stringify(picks)}`;
  checks["webkit 5 the picked element is the one under the finger at 70 %"] = picks.length > 0 && picks[picks.length - 1].includes("s" + expected);
  if (composer) {
    await composer.fill("sticky footer webkit test");
    await p.click("[data-act=post]");
    await p.waitForTimeout(1500);
  }
  const th = await threads();
  const last = th.length ? ((th[th.length - 1].anchor || {}).selector || "") : "";
  checks["webkit 5 a new comment was saved, anchored at that spot"] = th.length === n0 + 1 && last.includes("s" + expected);
  const y2 = await fy();
  checks["webkit 5 scroll position still unchanged"] = !!(y2 != null && Math.abs(y2 - y0) <= 2);
  notes["webkit viewport"] = `${vp.width}x${vp.height}, frame ${Math.round(fr.h)} px, y ${y0} -> ${y1} -> ${y2}`;
  await b.close();
  console.log("WEBKIT_RESULT " + JSON.stringify({ checks, notes }));
})().catch((e) => { console.log("WEBKIT_RESULT " + JSON.stringify({ error: String(e).slice(0, 500) })); process.exit(1); });
