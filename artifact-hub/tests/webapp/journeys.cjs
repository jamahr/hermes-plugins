// Worker B acceptance journeys. Run: node journeys.cjs --width 390|1280 --theme light|dark [--group core|comments|menu] [--base URL --real]
// Needs Node >= 20 and `playwright` resolvable (NODE_PATH). Without --base it spawns plugin/tests/webapp/mock_api.py.
const { parseArgs, run } = require("./lib.cjs");
const fs = require("fs");

const FLAG = "This screen isn't working";   // first item of the item menu when the server has the screen-feedback route (the harness does)
const LABELS = ["Share", "Activity", "Export", "Copy link", "Pop out", "Open in web", "Pin", "Install as app", "Rename", "Edit thumbnail", "Duplicate", "Move to…", "Move to project…", "Refresh", "Give feedback", "Archive"];
const PNG1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const uniq = () => "t" + Date.now().toString(36);

async function openMenu(T) {
  await T.page.click('[data-act="more"]');
  await T.page.waitForSelector('[role="menu"] [role="menuitem"]');
}
async function menuClick(T, label) {
  const loc = T.page.locator(`[role="menuitem"][data-act="${label}"]`);
  await loc.click();
}
const sheet = (T) => T.page.locator(".sheet:not(.out)").last();

// click somewhere random on the first text block (real bridges leave pins where earlier runs clicked)
async function clickSomewhere(T) {
  const loc = T.frame().locator("h1, h2, p").first();
  const b = await loc.boundingBox();
  const w = Math.max(20, Math.floor((b && b.width) || 200)), h = Math.max(10, Math.floor((b && b.height) || 20));
  const clamp = T.phone ? Math.min(w, T.args.width - 60) : w;
  const pins = [];
  for (const m of await T.frame().locator(".m:visible").all()) { const pb = await m.boundingBox(); if (pb) pins.push(pb); }
  let pos = null;
  for (let i = 0; i < 25 && !pos; i++) {
    const c = { x: 4 + Math.floor(Math.random() * (clamp - 8)), y: 3 + Math.floor(Math.random() * (h - 6)) };
    const ax = (b ? b.x : 0) + c.x, ay = (b ? b.y : 0) + c.y;
    if (!pins.some((q) => ax > q.x - 16 && ax < q.x + q.width + 16 && ay > q.y - 16 && ay < q.y + q.height + 16)) pos = c;
  }
  await loc.click({ timeout: 5000, position: pos || { x: 4, y: 3 } });
}
async function pickAndPost(T, text, send = true) {
  await T.page.click('[data-act="comment"]');
  await T.page.waitForSelector('[data-act="comment"][aria-pressed="true"]');
  await clickSomewhere(T);
  const ta = T.phone ? T.page.locator(".sheet-composer textarea") : T.page.locator(".composer-pop textarea");
  await ta.waitFor({ timeout: 4000 });
  await ta.fill(text);
  return ta;
}
async function openThreadsUI(T) {
  if (T.phone) { await T.page.locator('[data-act="threads"]').click(); await T.page.waitForSelector(".sheet-threads .thread, .sheet-threads .small-empty"); }
  else await T.page.waitForSelector(".panel:not([hidden]) .panel-tabs");
}
const threads = (T) => (T.phone ? T.page.locator(".sheet-threads .thread") : T.page.locator(".panel .thread"));

async function resetThreads(T, it) {  // the real harness keeps state between runs: start each comment journey with no open threads
  const th = (await T.api(`/items/${it.id}/comments`)).threads;
  for (const t of th) if (t.status === "open") await T.api(`/items/${it.id}/comments/${t.id}`, { method: "PATCH", data: { status: "resolved" } });
}
async function mkThread(T, it, selector, body, extra) {
  const anchor = selector ? Object.assign({ selector, text: "", xpct: 0.5, ypct: 0.5, snippet: "" }, extra && extra.anchor || {}) : null;
  return T.api(`/items/${it.id}/comments`, { method: "POST", data: { anchor, body, send_to_agent: !!(extra && extra.send) } });
}

const J = [];
const add = (name, group, fn, extra) => J.push(Object.assign({ name, group, fn }, extra || {}));

// ================= core =================
add("hub", "core", async (T) => {
  await T.go("#/");
  await T.expect("cards render", async () => (await T.page.locator("article.card").count()) >= 3);
  await T.expect("header says Artifacts", async () => (await T.page.locator("h1").textContent()) === "Artifacts");
  await T.expect("pinned section", async () => (await T.page.locator('[data-section="pinned"] .card').count()) >= 0);
  await T.expect("recent section", async () => (await T.page.locator('[data-section="recent"] .card').count()) >= 1);
  await T.expect("spaces section lists spaces", async () => (await T.page.locator(".space-row").count()) >= 1, "spaces missing (ok if hermes-spaces api absent)");
  await T.expect("'Edited … ago' on cards", async () => /Edited .*ago|Edited just now/.test(await T.page.locator(".card-meta").first().textContent()));
  await T.shot();
});

add("hub-search", "core", async (T) => {
  await T.go("#/");
  await T.page.waitForSelector("article.card");
  const total = await T.page.locator("article.card").count();
  await T.page.fill(".search-input", "deck");
  await T.page.waitForTimeout(300);
  const n = await T.page.locator("article.card").count();
  await T.check("search filters cards", n >= 1 && n < total, `${n} of ${total}`);
  await T.shot("hub-search");
  await T.page.fill(".search-input", "zzzzqq");
  await T.page.waitForTimeout(300);
  await T.expect("no-match state", async () => (await T.page.locator('[data-empty="search"]').count()) === 1);
  await T.shot("hub-search-empty");
  await T.page.click(".search .clear");
  await T.page.waitForTimeout(250);
  await T.expect("clear restores", async () => (await T.page.locator("article.card").count()) === total);
  await T.page.click('.chip-btn[data-f="spaces"]');
  await T.expect("Spaces filter hides artifacts", async () => (await T.page.locator("article.card").count()) === 0);
  await T.page.click('.chip-btn[data-f="artifacts"]');
  await T.expect("Artifacts filter hides spaces", async () => (await T.page.locator(".space-row").count()) === 0);
  await T.page.click('.chip-btn[data-f="all"]');
});

add("hub-states", "core", async (T) => {
  // loading skeleton
  await T.page.route("**/api/plugins/artifact-hub/deliverables", async (r) => { await sleep(1800); r.continue(); });
  await T.go("#/");
  await T.expect("loading skeleton shown", async () => (await T.page.locator(".card.skel").count()) > 0);
  await T.shot("hub-loading");
  await T.page.waitForSelector("article.card:not(.skel)", { timeout: 6000 });
  await T.page.unroute("**/api/plugins/artifact-hub/deliverables");
  // error + retry
  await T.page.route("**/api/plugins/artifact-hub/deliverables", (r) => r.fulfill({ status: 500, json: { error: "server_error", detail: "Simulated failure" } }));
  await T.go("#/");
  await T.page.reload();
  await T.expect("error state with retry", async () => { await T.page.waitForSelector(".empty[role=alert] .btn", { timeout: 5000 }); return true; });
  await T.shot("hub-error");
  await T.page.unroute("**/api/plugins/artifact-hub/deliverables");
  await T.page.click(".empty[role=alert] .btn");
  await T.expect("retry recovers", async () => { await T.page.waitForSelector("article.card", { timeout: 5000 }); return true; });
  // empty
  await T.page.route("**/api/plugins/artifact-hub/deliverables", (r) => r.fulfill({ json: { deliverables: [] } }));
  await T.page.reload();
  await T.expect("empty state explains", async () => { await T.page.waitForSelector('[data-empty="all"]', { timeout: 5000 }); return /Ask Hermes for a page or deck; it shows up here/.test(await T.page.locator('[data-empty="all"]').textContent()); });
  await T.shot("hub-empty");
  await T.page.unroute("**/api/plugins/artifact-hub/deliverables");
  // spaces api 404 hides the section
  await T.page.route("**/api/plugins/hermes-spaces/spaces", (r) => r.fulfill({ status: 404, json: { error: "not_found" } }));
  await T.page.reload();
  await T.page.waitForSelector("article.card");
  await T.expect("spaces section hidden on 404", async () => (await T.page.locator(".space-row").count()) === 0);
});
J[J.length - 1].ignoreConsole = [/status of 500/, /status of 404/, /Failed to load resource/];

add("viewer", "core", async (T) => {
  await T.go("#/");
  await T.page.waitForSelector("article.card");
  await T.page.locator("article.card .card-title", { hasText: /nightly|explain|how/i }).first().click();
  await T.page.waitForSelector(".viewer .vt-name");
  await T.frameReady();
  const it = await T.find("explainer");
  await T.expect("title in bar", async () => (await T.page.locator(".vt-name").textContent()).trim() === it.title);
  await T.expect("sub shows Edited + version", async () => /Edited .*· v\d+/.test(await T.page.locator(".vt-sub").textContent()));
  await T.expect("frame is sandboxed without same-origin", async () => { const s = await T.page.getAttribute("iframe.frame", "sandbox"); return s.includes("allow-scripts") && !s.includes("allow-same-origin"); });
  await T.expect("frame renders content", async () => (await T.frame().locator("h1, h2, body").first().textContent()).length > 3);
  const h1 = await T.frame().locator("h1").count();
  if (h1 && !T.args.real) {
    await T.frame().locator("#inc").click();
    await T.expect("scripts run in frame (counter)", async () => (await T.frame().locator("#count").textContent()) === "1");
  }
  await T.expect("frame fills the viewport below the bar", async () => { const b = await T.page.locator("iframe.frame").boundingBox(); return b.height > 500 && b.width >= T.args.width * (T.phone ? 0.99 : 0.6); });
  await T.shot();
  await T.page.click(".back");
  await T.expect("back returns to hub", async () => { await T.page.waitForSelector(".hub h1"); return true; });
});

add("deck", "core", async (T) => {
  const deck = await T.find("deck");
  await T.openViewer(deck);
  const before = await T.frame().locator("body").innerText();
  await T.frame().locator("body").click({ position: { x: 5, y: 5 }, force: true }).catch(() => {});
  await T.page.keyboard.press("ArrowRight");
  await T.page.waitForTimeout(400);
  const after = await T.frame().locator("body").innerText();
  await T.check("deck advances on ArrowRight", before !== after, "frame text unchanged");
  await T.shot();
});

add("live-reload", "core", async (T) => {
  const it = await T.find("explainer");
  await T.openViewer(it);
  await T.frame().locator("body").evaluate((b) => { b.dataset.mark = "old"; window.scrollTo(0, 320); });
  await T.page.waitForTimeout(500);
  const before = it.current_version;
  await T.newVersion(it);
  await T.expect("toast 'Updated to v…' within 8s", async () => { await T.page.waitForFunction(() => /Updated to v\d+/.test(document.getElementById("toast")?.textContent || ""), null, { timeout: 8000 }); return true; });
  await T.page.waitForTimeout(900);
  await T.expect("frame reloaded", async () => (await T.frame().locator("body").getAttribute("data-mark")) !== "old");
  await T.expect("sub shows new version", async () => new RegExp("v" + (before + 1)).test(await T.page.locator(".vt-sub").textContent()));
  await T.expect("scroll kept across reload", async () => { await T.page.waitForTimeout(500); const y = await T.frame().locator("body").evaluate(() => window.scrollY); return y > 250; }, "scrollY not restored (needs bridge `scrollto`)");
  await T.shot();
});

add("banners", "core", async (T) => {
  const it = await T.find("explainer");
  await T.page.route(`**/api/plugins/artifact-hub/items/${it.id}`, async (r) => { const res = await r.fetch(); const j = await res.json(); j.source_status = "missing"; r.fulfill({ json: j }); });
  await T.openViewer(it);
  await T.expect("missing banner", async () => /source file is missing/i.test(await T.page.locator('[data-banner="missing"]').textContent()));
  await T.shot("banner-missing");
  await T.page.unroute(`**/api/plugins/artifact-hub/items/${it.id}`);
  // error banner from a page that throws
  const broken = await T.find("broken");
  if (broken) {
    await T.openViewer(broken);
    await T.expect("error banner on page error", async () => { await T.page.waitForSelector('[data-banner="error"]', { timeout: 6000 }); return /This page hit an error/.test(await T.page.locator('[data-banner="error"]').textContent()); });
    await T.shot("banner-error");
    const before = (await T.api(`/items/${broken.id}/comments`)).threads.length;
    await T.page.click('[data-act="fix"]');
    await T.expect("fix puts the page's error text in the Ask box and sends nothing", async () => {
      await T.page.waitForSelector('textarea[data-draft="ask"]', { timeout: 4000 });
      const v = await T.page.inputValue('textarea[data-draft="ask"]');
      await T.page.waitForTimeout(500);
      return /page reported this error/i.test(v) && (await T.api(`/items/${broken.id}/comments`)).threads.length === before;
    });
    await T.page.click('[data-act="ask"]');
    await T.expect("pressing Ask creates the artifact-level thread", async () => { await T.page.waitForTimeout(600); const t = (await T.api(`/items/${broken.id}/comments`)).threads; return t.length === before + 1 && t[t.length - 1].anchor === null; });
  }
}, { ignoreConsole: [/ReferenceError/, /undefinedFunction/, /Uncaught/, /Failed to load resource/] });

add("signin-401", "core", async (T) => {
  const it = await T.find("explainer");
  const hash = "#/a/" + it.id;
  await T.page.route("**/api/plugins/artifact-hub/**", (r) => r.fulfill({ status: 401, json: { error: "unauthenticated", login_url: "/login" } }));
  await T.page.goto(T.APP + hash);
  await T.expect("redirects to /login?next=<app path>", async () => { await T.page.waitForURL(/\/login\?next=/, { timeout: 6000 }); const n = new URL(T.page.url()).searchParams.get("next"); return n === "/dashboard-plugins/artifact-hub/app/index.html"; }, "no redirect or wrong next");
  await T.expect("hash route stored for after login", async () => (await T.page.evaluate(() => localStorage.getItem("ah.return"))) === hash);
  // back at the app, still signed out: loop guard shows the sign-in screen instead of redirecting forever
  await T.page.goto(T.APP + "#/");
  await T.expect("sign-in screen with button (no redirect loop)", async () => { await T.page.waitForSelector('[data-state="signin"] a.btn', { timeout: 5000 }); return true; });
  await T.shot();
  // signed in again: route restored
  await T.page.unroute("**/api/plugins/artifact-hub/**");
  await T.page.goto(T.APP);
  await T.expect("route restored after login", async () => { await T.page.waitForFunction((h) => location.hash === h, hash, { timeout: 5000 }); return true; });
}, { ignoreConsole: [/401/, /Failed to load resource/] });

add("spaces", "core", async (T) => {
  // route glue only: the real spaces.js is replaced by a stub that records the contract (see spaces-real for the real one)
  await T.page.route("**/app/spaces.js", (r) => r.fulfill({ contentType: "text/javascript", body: `export async function mountSpace(el, id, ctx) { el.textContent = 'mounted ' + id + ' ' + ctx.theme; ctx.setTitle('Title from space'); window.__keys = Object.keys(ctx).sort().join(','); window.__api = ctx.apiBase + '|' + ctx.renderBase; const j = await ctx.fetchJSON(ctx.apiBase + '/spaces').catch(e => ({err: e.status})); window.__fetched = Array.isArray(j.spaces); return { unmount() { window.__unmounted = true; } }; }` }));
  await T.go("#/");
  await T.page.waitForSelector(".space-row");
  await T.page.locator(".space-row").first().click();
  await T.expect("mountSpace called with container + ctx", async () => { await T.page.waitForFunction(() => /^mounted [a-z-]+ (light|dark)$/.test(document.querySelector(".space-host")?.textContent || ""), null, { timeout: 5000 }); return true; });
  await T.expect("ctx has the contract keys", async () => (await T.page.evaluate(() => window.__keys)) === "apiBase,fetchJSON,navigate,renderBase,setTitle,theme,toast");
  await T.expect("apiBase/renderBase correct", async () => (await T.page.evaluate(() => window.__api)) === "/api/plugins/hermes-spaces|/api/plugins/artifact-hub");
  await T.expect("ctx.fetchJSON works", async () => { await T.page.waitForTimeout(300); return (await T.page.evaluate(() => window.__fetched)) === true; });
  await T.expect("setTitle updates top bar", async () => (await T.page.locator(".vt-name").textContent()) === "Title from space");
  await T.shot("spaces-mounted");
  await T.page.evaluate(() => (location.hash = "#/"));
  await T.expect("unmount called on leave", async () => { await T.page.waitForFunction(() => window.__unmounted === true, null, { timeout: 3000 }); return true; });
  // a Space whose API is unreachable shows the viewer's own message and a way back, not a blank page
  await T.page.unroute("**/app/spaces.js");
  await T.page.route("**/api/plugins/hermes-spaces/spaces/nope", (r) => r.fulfill({ status: 404, json: { detail: "no such space" } }));
  await T.go("#/s/nope");
  await T.page.reload();
  await T.expect("unknown Space shows 'Space unavailable'", async () => { await T.page.waitForFunction(() => /Space unavailable/.test(document.querySelector(".space-host")?.textContent || ""), null, { timeout: 6000 }); return true; });
}, { ignoreConsole: [/Failed to load resource/, /status of 404/] });

add("overflow", "core", async (T) => {
  const it = await T.find("explainer");
  for (const w of [360, 390, 820, 1280]) {
    await T.page.setViewportSize({ width: w, height: w < 640 ? 800 : 800 });
    for (const [label, hash] of [["hub", "#/"], ["viewer", "#/a/" + it.id], ["archived", "#/archived"]]) {
      await T.go(hash);
      await T.page.waitForTimeout(label === "viewer" ? 900 : 500);
      const o = await T.page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      T.check(`no horizontal overflow: ${label} @${w}`, o <= 0, `over by ${o}`);
    }
    // sheets
    await T.go("#/a/" + it.id);
    await T.page.waitForSelector('[data-act="more"]');
    await T.page.click('[data-act="more"]');
    await T.page.waitForSelector('[role="menu"]');
    await T.page.locator('[role="menuitem"][data-act="Share"]').click();
    await T.page.waitForSelector(".sheet-share");
    const r = await T.page.evaluate(() => { const s = document.querySelector(".sheet").getBoundingClientRect(); return { l: s.left, r: s.right, w: innerWidth, o: document.documentElement.scrollWidth - innerWidth }; });
    T.check(`share sheet inside viewport @${w}`, r.l >= -1 && r.r <= r.w + 1 && r.o <= 0, JSON.stringify(r));
    await T.page.keyboard.press("Escape");
  }
  await T.page.setViewportSize({ width: T.args.width, height: T.phone ? 844 : 800 });
}, { skipLayout: true });

add("keyboard", "core", async (T) => {
  await T.go("#/");
  await T.page.waitForSelector("article.card");
  await T.page.keyboard.press("/");
  await T.expect("'/' focuses search", async () => (await T.page.evaluate(() => document.activeElement.className)).includes("search-input"));
  await T.page.keyboard.press("Escape");
  const it = await T.find("explainer");
  await T.openViewer(it);
  await T.page.locator(".vt-sub").click();
  await T.page.keyboard.press("c");
  await T.expect("'c' toggles comment mode", async () => (await T.page.getAttribute('[data-act="comment"]', "aria-pressed")) === "true");
  await T.page.keyboard.press("Escape");
  await T.expect("Esc exits comment mode", async () => (await T.page.getAttribute('[data-act="comment"]', "aria-pressed")) === "false");
  await T.page.keyboard.press("p");
  await T.expect("'p' presents", async () => await T.page.evaluate(() => document.querySelector(".viewer.presenting") !== null));
  await T.page.waitForTimeout(300);
  await T.page.locator(".present-exit").click();
  await T.page.waitForTimeout(300);
  await T.page.click('[data-act="more"]');
  await T.page.keyboard.press("ArrowDown");
  await T.page.keyboard.press("Escape");
  await T.expect("Esc closes the menu", async () => (await T.page.locator('[role="menu"]').count()) === 0);
  await T.page.click('[data-act="share"]');
  await T.page.waitForSelector(".sheet-share");
  await T.page.keyboard.press("Escape");
  await T.expect("Esc closes sheets", async () => { await T.page.waitForTimeout(300); return (await T.page.locator(".sheet-share").count()) === 0; });
}, { only: "desktop" });

// ================= comments =================
add("comment", "comments", async (T) => {
  const it = await T.find("explainer");
  await resetThreads(T, it);
  await T.openViewer(it);
  const text = "Make this heading punchier " + uniq();
  await pickAndPost(T, text);
  await T.expect("pending outline while composing", async () => !(await T.page.locator(".pending-outline").isHidden()));
  await T.expect("composer shows Send to Hermes (checked)", async () => (await T.page.locator(".composer-form input[type=checkbox]").isChecked()));
  await T.shot("comment-composer");
  await T.page.locator('[data-act="post"]').click();
  await T.expect("pin visible in frame", async () => { await T.frame().locator(".m:visible").first().waitFor({ timeout: 4000 }); return true; });
  await T.shot("comment-pin");
  await openThreadsUI(T);
  await T.expect("thread listed with my text", async () => (await threads(T).filter({ hasText: text }).count()) === 1);
  if (!T.args.real) await T.expect("agent state 'Hermes is working' shown", async () => { await T.page.waitForSelector(".working, .working-line", { timeout: 4000 }); return true; }); // the real harness's fake runner replies instantly
  await T.shot("comment-panel");
  await T.expect("reply from Hermes arrives and frame stays", async () => { await T.page.waitForFunction(() => /Hermes replied|Done \(fake\)/.test(document.body.innerText), null, { timeout: 10000 }); return true; });
  await T.expect("comment badge counts open threads", async () => (await T.page.locator(".tb-badge").textContent()) >= "1");
  await T.shot("comment-replied");
});

add("comment-thread-flow", "comments", async (T) => {
  const it = await T.find("explainer");
  await resetThreads(T, it);
  await T.openViewer(it);
  const text = "Check this wording " + uniq();
  const ta = await pickAndPost(T, text);
  await T.page.locator('.composer-form input[type=checkbox]').uncheck();
  await T.page.locator('[data-act="post"]').click();
  await T.frame().locator(".m:visible").first().waitFor({ timeout: 4000 });
  await openThreadsUI(T);
  const th = threads(T).filter({ hasText: text });
  await T.expect("note-only thread has no agent job", async () => (await T.page.locator(".working, .working-line").count()) === 0);
  // select via pin click in the frame (on a phone the sheet covers it: close it first, as a user would)
  if (T.phone) { await T.page.keyboard.press("Escape"); await T.page.waitForTimeout(300); }
  await T.frame().locator(".m:visible").last().click();
  if (T.phone) await T.page.waitForSelector(".sheet-threads .thread.selected");
  await T.expect("pin click selects its thread", async () => (await T.page.locator(".thread.selected").filter({ hasText: text }).count()) === 1);
  const reply = "Also tighten the intro " + uniq();
  await T.page.locator(".thread.selected [data-draft]").fill(reply);
  await T.page.locator('.thread.selected input[data-snd]').uncheck();
  await T.page.locator('.thread.selected [data-act="reply"]').click();
  await T.expect("reply appears in thread", async () => { await T.page.waitForFunction((r) => document.body.innerText.includes(r), reply, { timeout: 4000 }); return true; });
  await T.shot("comment-reply");
  const pinsBefore = await T.frame().locator(".m:visible").count();
  await T.page.locator('.thread.selected [data-act="resolve"]').click();
  await T.expect("resolved thread leaves the open list", async () => { await T.page.waitForTimeout(500); return (await T.page.locator(".thread", { hasText: text }).count()) === 0; });
  await T.expect("pin hidden when resolved", async () => (await T.frame().locator(".m:visible").count()) === pinsBefore - 1);
  await T.page.locator('[data-act="show-resolved"]').check({ force: true });
  await T.expect("Show resolved lists it with chip", async () => (await T.page.locator(".thread.resolved", { hasText: text }).count()) === 1);
  await T.shot("comment-resolved");
  if (!(await T.page.locator('[data-act="reopen"]').count())) await T.page.locator(".thread.resolved", { hasText: text }).locator(".thread-head").click();
  await T.page.locator('[data-act="reopen"]').click();
  await T.expect("reopen works", async () => { await T.page.waitForTimeout(500); return (await T.page.locator(".thread:not(.resolved)", { hasText: text }).count()) === 1; });
});

add("comment-page-ask", "comments", async (T) => {
  const it = await T.find("explainer");
  await resetThreads(T, it);
  await T.openViewer(it);
  await T.page.click('[data-act="comment"]');
  await openThreadsUI(T);
  await T.page.locator('[data-tab="ask"]').click();
  await T.page.locator(".ask [data-draft=ask]").fill("What is this page about " + uniq() + "?");
  await T.page.locator('[data-act="ask"]').click();
  await T.expect("page-level thread created (no pin)", async () => { await T.page.waitForSelector(".thread .tnum.page", { timeout: 4000 }); return true; });
  await T.expect("Hermes replies to page question", async () => { await T.page.waitForFunction(() => /Hermes replied|Done \(fake\)/.test(document.body.innerText), null, { timeout: 10000 }); return true; });
  await T.shot("comment-page-ask");
});

add("comment-empty-and-cancel", "comments", async (T) => {
  const it = await T.find("explainer");
  await resetThreads(T, it);
  await T.openViewer(it);
  await T.page.click('[data-act="comment"]');
  if (!T.phone) { await T.expect("panel shows empty hint", async () => { await T.page.waitForSelector(".panel:not([hidden])"); return true; }); await T.shot("comment-mode-panel"); }
  else await T.shot("comment-mode-bar");
  await clickSomewhere(T);
  const ta = T.phone ? T.page.locator(".sheet-composer textarea") : T.page.locator(".composer-pop textarea");
  await ta.waitFor();
  await T.page.locator('[data-act="post"]').click();
  await T.expect("empty comment is not posted", async () => (await T.page.locator(".sheet-composer, .composer-pop").count()) === 1);
  await ta.fill("draft to cancel");
  await T.page.keyboard.press("Escape");
  await T.expect("Esc cancels composer", async () => { await T.page.waitForTimeout(350); return (await T.page.locator(".sheet-composer, .composer-pop").count()) === 0; });
  await T.expect("nothing posted", async () => (await T.api(`/items/${it.id}/comments`)).threads.every((t) => !t.messages.some((m) => m.body === "draft to cancel")));
  await T.page.click('[data-act="comment"]');
  await T.expect("Done leaves comment mode", async () => (await T.page.getAttribute('[data-act="comment"]', "aria-pressed")) === "false");
});

// ================= menu & sheets =================
add("menu", "menu", async (T) => {
  const it = await T.find("explainer");
  await T.openViewer(it);
  await openMenu(T);
  const labels = (await T.page.locator('[role="menu"] [role="menuitem"] .mi-label').allTextContents()).map((s) => s.trim());
  const norm = labels.map((l) => (l === "Unpin" ? "Pin" : l));
  await T.check("menu labels and order exact", JSON.stringify(norm) === JSON.stringify([FLAG, ...LABELS]), JSON.stringify(labels));
  await T.expect("header line 'Edited … ago'", async () => /^Edited (.*ago|just now)$/.test((await T.page.locator(T.phone ? ".sheet-menu .sheet-title" : ".mhead").textContent()).trim()));
  await T.expect("divider after Open in web", async () => await T.page.evaluate(() => { const m = [...document.querySelectorAll(".mdiv")]; return m.length === 2 && m[0].previousElementSibling.textContent.includes("This screen isn't working") && m[1].previousElementSibling.textContent.includes("Open in web"); }));
  await T.shot("menu-open");
  await menuClick(T, "Export");
  await T.expect("Export submenu: HTML, PDF, PNG", async () => JSON.stringify((await T.page.locator('[role="menu"] [role="menuitem"] .mi-label').allTextContents()).map((s) => s.trim())) === JSON.stringify(["Export", "HTML", "PDF", "PNG"]));
  await T.shot("menu-export");
  await T.page.keyboard.press("Escape");
  // from the hub
  await T.go("#/");
  await T.page.waitForSelector("article.card");
  await T.page.locator("article.card .more").first().click();
  await T.expect("hub card ⋯ opens the same menu", async () => (await T.page.locator('[role="menu"] [role="menuitem"]').count()) === LABELS.length);
});

add("menu-share", "menu", async (T) => {
  const it = await T.find("explainer");
  await T.openViewer(it);
  const url = await T.page.evaluate(() => null);
  await openMenu(T); await menuClick(T, "Share");
  await T.page.waitForSelector(".sheet-share svg.qr");
  await T.expect("QR code drawn", async () => (await T.page.locator(".sheet-share svg.qr path").getAttribute("d")).length > 400);
  await T.expect("private note", async () => /Private: opens after signing in to your Hermes dashboard\. Public links aren't set up\./.test(await T.page.locator(".sheet-share .note").textContent()));
  await T.expect("link is the viewer url", async () => (await T.page.locator(".sheet-share input").inputValue()).includes("#/a/" + it.id));
  await T.page.locator(".sheet-share .btn.primary").click();
  await T.expect("Copy puts link on clipboard", async () => (await T.page.evaluate(() => navigator.clipboard.readText())).includes("#/a/" + it.id));
  await T.shot();
  await T.page.keyboard.press("Escape");
  if (!T.phone) { await T.page.click('[data-act="share"]'); await T.expect("Share button opens the same sheet", async () => (await T.page.locator(".sheet-share").count()) === 1); }
});

add("menu-activity", "menu", async (T) => {
  const it = await T.find("explainer");
  await T.openViewer(it);
  await openMenu(T); await menuClick(T, "Activity");
  await T.page.waitForSelector(".sheet-activity .timeline");
  await T.expect("timeline has events", async () => (await T.page.locator(".tl-item").count()) >= 1);
  await T.shot("activity-timeline");
  await T.page.click('[data-tab="versions"]');
  await T.expect("versions list shows v-rows with View/Restore", async () => (await T.page.locator(".ver").count()) >= 2 && (await T.page.locator('[data-view]').count()) >= 2 && (await T.page.locator('[data-restore]').count()) >= 1);
  await T.expect("current version marked", async () => (await T.page.locator(".ver .chip", { hasText: "Current" }).count()) === 1);
  await T.shot("activity-versions");
});

add("old-version", "menu", async (T) => {
  const it = await T.find("explainer");
  await T.openViewer(it);
  await openMenu(T); await menuClick(T, "Activity");
  await T.page.click('[data-tab="versions"]');
  await T.page.locator('[data-view="1"]').click();
  await T.expect("old version banner", async () => { await T.page.waitForSelector('[data-banner="old"]'); return /Viewing v1/.test(await T.page.locator('[data-banner="old"]').textContent()); });
  await T.expect("frame loads ?v=1", async () => (await T.page.getAttribute("iframe.frame", "src")).includes("v=1"));
  await T.expect("comment disabled on old version", async () => await T.page.locator('[data-act="comment"]').isDisabled());
  await T.shot("old-version");
  await T.page.locator('[data-banner="old"] a', { hasText: "Back to latest" }).click();
  await T.page.waitForTimeout(600);
  await T.expect("back to latest removes banner", async () => (await T.page.locator('[data-banner="old"]').count()) === 0);
  await T.page.locator('[data-act="more"]').click(); await menuClick(T, "Activity");
  await T.page.click('[data-tab="versions"]');
  const cur = await T.page.locator(".ver .chip", { hasText: "Current" }).locator("xpath=ancestor::li").getAttribute("data-n");
  await T.page.locator('[data-view="1"]').click();
  await T.page.locator('[data-banner="old"] button', { hasText: "Restore this version" }).click();
  await T.page.locator("[data-confirm]").click();
  await T.expect("restore toast names new version", async () => { await T.page.waitForFunction((c) => (m => !!m && +m[1] >= +c)(/Restored v1 as v(\d+)/.exec(document.getElementById("toast")?.textContent || "")), cur, { timeout: 5000 }); return true; });
  await T.expect("lands on latest (no ?v=)", async () => { await T.page.waitForTimeout(500); return !/\?v=/.test(T.page.url()) && (await T.page.locator('[data-banner="old"]').count()) === 0; });
  await T.expect("sub shows a version >= before", async () => { const m = /· v(\d+)/.exec(await T.page.locator(".vt-sub").textContent()); return !!m && +m[1] >= +cur; });
});

add("menu-export", "menu", async (T) => {
  const it = await T.find("explainer");
  await T.openViewer(it);
  for (const [fmt, ext] of [["HTML", ".html"], ["PDF", ".pdf"], ["PNG", ".png"]]) {
    await openMenu(T); await menuClick(T, "Export");
    const [dl] = await Promise.all([T.page.waitForEvent("download", { timeout: 35000 }), T.page.locator(`[role="menuitem"][data-act="${fmt}"]`).click()]);
    T.check(`Export ${fmt} downloads ${ext}`, dl.suggestedFilename().endsWith(ext), dl.suggestedFilename());
    await T.page.waitForTimeout(250);
  }
  await T.shot("export-toast");
});

add("menu-links", "menu", async (T) => {
  const it = await T.find("explainer");
  await T.openViewer(it);
  await openMenu(T); await menuClick(T, "Copy link");
  await T.expect("Copy link toast", async () => await T.toast(/Link copied/));
  await T.expect("clipboard has viewer url", async () => (await T.page.evaluate(() => navigator.clipboard.readText())).includes("#/a/" + it.id));
  await T.shot("copy-link-toast");
  await openMenu(T);
  const [pop] = await Promise.all([T.page.waitForEvent("popup", { timeout: 6000 }), menuClick(T, "Pop out")]);
  await T.expect("Pop out opens ?chrome=min", async () => /#\/a\/.*\?chrome=min$/.test(pop.url()), pop.url());
  await pop.waitForSelector(".viewer.min");
  await T.expect("chrome=min hides back button", async () => !(await pop.locator(".viewer .back").isVisible()));
  await pop.close();
  await openMenu(T);
  const [web] = await Promise.all([T.page.waitForEvent("popup", { timeout: 6000 }), menuClick(T, "Open in web")]);
  await T.expect("Open in web opens the viewer url in a new tab", async () => web.url().includes("#/a/" + it.id) && !web.url().includes("chrome=min"), web.url());
  await web.close();
}, { ignoreConsole: [/Failed to load resource/] });

add("menu-pin-rename", "menu", async (T) => {
  const it = await T.find("explainer");
  await T.openViewer(it);
  const was = it.pinned;
  await openMenu(T); await menuClick(T, was ? "Unpin" : "Pin");
  await T.expect("pin toggles", async () => { await T.page.waitForTimeout(400); return (await T.api(`/items/${it.id}`)).pinned === !was; });
  await openMenu(T);
  await T.expect("menu label flips", async () => (await T.page.locator(`[role="menuitem"][data-act="${was ? "Pin" : "Unpin"}"]`).count()) === 1);
  await menuClick(T, was ? "Pin" : "Unpin");
  await T.page.waitForTimeout(400);
  await openMenu(T); await menuClick(T, "Rename");
  const input = T.page.locator(".vt-edit");
  await input.waitFor();
  await T.shot("rename-inline");
  const nt = "Renamed " + uniq();
  await input.fill(nt);
  await input.press("Enter");
  await T.expect("rename applies and persists", async () => { await T.page.waitForTimeout(500); return (await T.page.locator(".vt-name").textContent()) === nt && (await T.api(`/items/${it.id}`)).title === nt; });
  await T.page.locator(".vt-name").click();
  await T.page.locator(".vt-edit").fill(it.title);
  await T.page.locator(".vt-edit").press("Enter");
  await T.page.waitForTimeout(400);
  // hub rename uses a sheet
  await T.go("#/");
  await T.page.waitForSelector("article.card");
  await T.page.locator(`article.card[data-item="${it.id}"] .more`).click();
  await menuClick(T, "Rename");
  await T.expect("hub Rename opens a sheet", async () => { await T.page.waitForSelector(".sheet input.field"); return true; });
  await T.shot("rename-sheet");
});

add("menu-install", "menu", async (T) => {
  const it = await T.find("explainer");
  await T.openViewer(it);
  await openMenu(T); await menuClick(T, "Install as app");
  await T.page.waitForSelector(".sheet-install");
  await T.expect("manifest points at this item", async () => (await T.page.getAttribute('link[rel="manifest"]', "href")).includes(`/items/${it.id}/manifest.json`));
  await T.expect("apple-touch-icon + title set", async () => (await T.page.getAttribute('link[rel="apple-touch-icon"]', "href")).includes(`/items/${it.id}/`) && (await T.page.title()) === it.title);
  await T.expect("platform instructions present", async () => (await T.page.locator(".sheet-install .step").count()) === 3 && /Add to Home Screen/.test(await T.page.locator(".sheet-install").textContent()) && /Install page as app/.test(await T.page.locator(".sheet-install").textContent()) && /Add to Dock/.test(await T.page.locator(".sheet-install").textContent()));
  await T.expect("separate sign-in note", async () => /signs in once separately/.test(await T.page.locator(".sheet-install .note").textContent()));
  await T.shot();
  await T.page.keyboard.press("Escape");
  await T.page.click(".back");
  await T.expect("hub manifest restored after leaving", async () => (await T.page.getAttribute('link[rel="manifest"]', "href")).endsWith("manifest.json") && !(await T.page.getAttribute('link[rel="manifest"]', "href")).includes("/items/"));
  await T.page.waitForSelector("article.card");
  await T.page.locator("article.card .more").first().click();
  await menuClick(T, "Install as app");
  await T.expect("hub Install opens the viewer with the sheet", async () => { await T.page.waitForSelector(".sheet-install", { timeout: 5000 }); return /#\/a\//.test(T.page.url()); });
});

// a believable 600x375 "page" picture (not a 1x1 pixel, which object-fit would stretch into a flat colour block)
async function makePng(T, w, h) {
  const url = await T.page.evaluate(({ w, h }) => {
    const c = document.createElement("canvas"); c.width = w; c.height = h; const g = c.getContext("2d");
    g.fillStyle = "#fbfaf7"; g.fillRect(0, 0, w, h);
    g.fillStyle = "#1c1b19"; g.font = "bold 34px sans-serif"; g.fillText("Uploaded cover", 36, 70);
    g.fillStyle = "#b4532f"; g.fillRect(36, 96, 220, 8);
    for (let i = 0; i < 3; i++) { g.fillStyle = "#e8e4dc"; g.fillRect(36, 130 + i * 70, w - 72, 56); g.fillStyle = "#6b6963"; g.fillRect(52, 150 + i * 70, 180 + i * 40, 10); }
    return c.toDataURL("image/png");
  }, { w, h });
  return Buffer.from(url.split(",")[1], "base64");
}
// sample the card/thumbnail image: how many distinct colours, and how much of it is the single most common one
async function thumbStats(T, itemId) {
  return T.page.evaluate(async (id) => {
    const it = await (await fetch("/api/plugins/artifact-hub/items/" + id)).json();
    if (!it.thumb_url) return null;
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = it.thumb_url + "&r=" + Date.now(); });
    const c = document.createElement("canvas"); c.width = img.naturalWidth; c.height = img.naturalHeight;
    const g = c.getContext("2d"); g.drawImage(img, 0, 0);
    const seen = new Map(); let n = 0;
    for (let y = 2; y < c.height; y += 6) for (let x = 2; x < c.width; x += 6) { const d = g.getImageData(x, y, 1, 1).data; const k = d[0] >> 3 << 10 | d[1] >> 3 << 5 | d[2] >> 3; seen.set(k, (seen.get(k) || 0) + 1); n++; }
    return { w: img.naturalWidth, h: img.naturalHeight, distinct: seen.size, dominant: Math.max(...seen.values()) / n };
  }, itemId);
}

add("menu-thumb", "menu", async (T) => {
  const it = await T.find("explainer");
  await T.openViewer(it);
  await openMenu(T); await menuClick(T, "Edit thumbnail");
  await T.page.waitForSelector(".sheet-thumb");
  await T.shot("thumb-sheet");
  // uploads: a real picture works; a 1x1 pixel is refused (it used to be stretched into a flat blue block)
  await T.page.locator("[data-upload]").setInputFiles({ name: "t.png", mimeType: "image/png", buffer: await makePng(T, 900, 560) });
  await T.expect("Upload image updates thumbnail", async () => { await T.page.waitForFunction(() => /Thumbnail updated/.test(document.getElementById("toast")?.textContent || ""), null, { timeout: 8000 }); return true; });
  await T.expect("uploaded thumbnail is 16:10 and not flat", async () => { const st = await thumbStats(T, it.id); return st && st.w === 600 && st.h === 375 && st.distinct >= 5 && st.dominant < 0.95; });
  await T.page.locator("[data-upload]").setInputFiles({ name: "px.png", mimeType: "image/png", buffer: PNG1 });
  await T.expect("a 1x1 pixel upload is refused with a clear message", async () => { await T.page.waitForFunction(() => /too small/i.test(document.getElementById("toast")?.textContent || ""), null, { timeout: 8000 }); return true; });
  // capture: after load + fonts + idle, top of the page, shows the real content
  await T.page.locator('[data-capture]').click();
  await T.expect("Use current view updates thumbnail (toast names the item)", async () => { await T.page.waitForFunction((t) => (document.getElementById("toast")?.textContent || "").startsWith("Thumbnail updated: " + t), it.title.slice(0, 20), { timeout: 25000 }); return true; });
  await T.expect("captured thumbnail is not a flat block and shows the page", async () => { const st = await thumbStats(T, it.id); return st && st.w === 600 && st.h === 375 && st.distinct >= 12 && st.dominant < 0.9; }, "thumbnail looks flat");
  await T.page.keyboard.press("Escape");
  await T.go("#/");
  await T.expect("hub card shows the thumbnail image", async () => { await T.page.waitForSelector("article.card"); return (await T.page.locator(`article.card[data-item="${it.id}"] img`).count()) === 1; });
  await T.shot("hub-with-thumb");
}, { real: true, ignoreConsole: [/status of 400/, /Failed to load resource/] });

add("menu-move-feedback", "menu", async (T) => {
  const it = await T.find("explainer");
  await T.openViewer(it);
  await openMenu(T); await menuClick(T, "Move to project…");
  await T.page.waitForSelector(".sheet-move [data-project]");
  await T.shot("move-sheet");
  await T.expect("lists No project + projects", async () => (await T.page.locator(".sheet-move [data-project]").count()) >= 2);
  const target = await T.page.locator(".sheet-move [data-project]").nth(1).getAttribute("data-project");
  await T.page.locator(".sheet-move [data-project]").nth(1).click();
  await T.expect("Move persists project", async () => { await T.page.waitForTimeout(500); return (await T.api(`/items/${it.id}`)).project === target; });
  await openMenu(T); await menuClick(T, "Give feedback");
  await T.page.locator(".sheet textarea").fill("Love the hub " + uniq());
  await T.shot("feedback-sheet");
  await T.page.locator(".sheet .btn.primary").click();
  await T.expect("feedback sent toast", async () => await T.toast(/Thanks/));
});

add("menu-duplicate-refresh", "menu", async (T) => {
  const it = await T.find("explainer");
  await T.openViewer(it);
  await openMenu(T); await menuClick(T, "Refresh");
  await T.expect("Refresh toasts", async () => await T.toast(/Refreshed/));
  await T.frameReady();
  await openMenu(T); await menuClick(T, "Duplicate");
  await T.expect("Duplicate navigates to the copy", async () => { await T.page.waitForFunction((id) => location.hash.startsWith("#/a/") && !location.hash.includes(id), it.id, { timeout: 6000 }); return true; });
  await T.frameReady();
  await T.expect("copy opens in viewer", async () => (await T.page.locator(".vt-name").textContent()).length > 3);
  await T.shot("duplicate");
  const copyId = decodeURIComponent(T.page.url().split("#/a/")[1].split("?")[0]);
  await T.api(`/items/${copyId}`, { method: "PATCH", data: { archived: true } });   // keep the hub tidy for later runs
  await T.page.click(".back");
  await T.expect("back from the copy returns to the original", async () => { await T.page.waitForFunction((id) => location.hash === "#/a/" + id, it.id, { timeout: 5000 }); return true; });
});

add("menu-archive", "menu", async (T) => {
  const it = await T.find("explainer");
  await T.openViewer(it);
  await openMenu(T); await menuClick(T, "Archive");
  await T.page.waitForSelector("[data-confirm]");
  await T.shot("archive-confirm");
  await T.page.locator("[data-confirm]").click();
  await T.expect("back at hub with Undo toast", async () => { await T.page.waitForSelector(".hub h1"); await T.page.waitForSelector("#toast.show .toast-action"); return true; });
  await T.expect("item gone from hub", async () => (await T.page.locator(`article.card[data-item="${it.id}"]`).count()) === 0);
  await T.shot("archive-undo");
  await T.go("#/archived");
  await T.expect("archived view lists it", async () => { await T.page.waitForSelector(`.arch-row[data-item="${it.id}"]`); return true; });
  await T.shot("archived-view");
  await T.page.locator(`.arch-row[data-item="${it.id}"] button`).click();
  await T.expect("Restore removes it from archived", async () => { await T.page.waitForTimeout(700); return (await T.page.locator(`.arch-row[data-item="${it.id}"]`).count()) === 0; });
  await T.go("#/");
  await T.expect("restored item is back in hub", async () => { await T.page.waitForSelector("article.card"); return (await T.page.locator(`article.card[data-item="${it.id}"]`).count()) === 1; });
  // undo path
  await T.openViewer(it);
  await openMenu(T); await menuClick(T, "Archive");
  await T.page.locator("[data-confirm]").click();
  await T.page.waitForSelector("#toast.show .toast-action");
  await T.page.locator("#toast .toast-action").click();
  await T.expect("Undo restores", async () => { await T.page.waitForTimeout(700); return (await T.api(`/items/${it.id}`)).archived === false; });
});

add("present", "menu", async (T) => {
  const deck = await T.find("deck");
  await T.openViewer(deck);
  await T.page.click('[data-act="present"]');
  await T.expect("enters fullscreen (or fit fallback)", async () => { await T.page.waitForTimeout(500); return await T.page.evaluate(() => !!document.fullscreenElement || !!document.querySelector(".viewer.fake-fs")); });
  await T.expect("chrome hidden while presenting", async () => !(await T.page.locator(".vbar").isVisible()));
  const fs = await T.page.evaluate(() => !!document.fullscreenElement);
  T.check("note: real Fullscreen API used", true, fs ? "real" : "fallback");
  await T.shot();
  await T.page.keyboard.press("Escape");
  await T.page.waitForTimeout(400);
  if (await T.page.locator(".viewer.presenting").count()) await T.page.locator(".present-exit").click();
  await T.expect("exit restores the bar", async () => { await T.page.waitForTimeout(400); return await T.page.locator(".vbar").isVisible(); });
});

// ================= polish (real harness only) =================
const phoneOnly = { only: "phone", real: true };

add("hub-cards", "core", async (T) => {
  await T.go("#/");
  await T.page.waitForSelector("article.card");
  const deck = await T.find("deck"), ex = await T.find("explainer");
  await T.expect("deck card is labelled Deck", async () => (await T.page.locator(`article.card[data-item="${deck.id}"] .kind`).textContent()).trim() === "Deck");
  await T.expect("page card is labelled Page", async () => (await T.page.locator(`article.card[data-item="${ex.id}"] .kind`).textContent()).trim() === "Page");
  const m = await T.page.locator("article.card .card-thumb").first().evaluate((e) => { const r = e.getBoundingClientRect(), cs = getComputedStyle(e); return { ratio: r.width / r.height, border: cs.borderTopWidth, style: cs.borderTopStyle }; });
  await T.check("thumbnail area is a fixed 16:10", Math.abs(m.ratio - 1.6) < 0.02, JSON.stringify(m));
  await T.check("thumbnail has a 1px border", m.border === "1px" && m.style === "solid", JSON.stringify(m));
  await T.expect("thumbnail images use object-fit cover", async () => { const imgs = T.page.locator("article.card .card-thumb img"); const n = await imgs.count(); if (!n) return true; return (await imgs.first().evaluate((e) => getComputedStyle(e).objectFit)) === "cover"; });
  await T.shot("hub-cards");
}, { real: true });

add("duplicate-assets", "core", async (T) => {
  // the explainer's diagram must render in the page and in its duplicate (assets are inlined on duplicate)
  const ex = await T.find("explainer");
  await T.openViewer(ex);
  await T.expect("explainer diagram loads (no broken image)", async () => { await T.page.waitForTimeout(400); return (await T.frame().locator("img").first().evaluate((i) => i.complete && i.naturalWidth > 0)); });
  const dup = await T.api(`/items/${ex.id}/duplicate`, { method: "POST", data: { title: "Assets copy " + uniq() } });
  await T.openViewer(dup);
  await T.expect("duplicate diagram loads too", async () => { await T.page.waitForTimeout(400); return (await T.frame().locator("img").first().evaluate((i) => i.complete && i.naturalWidth > 0)); });
  await T.shot("duplicate-diagram");
  await T.api(`/items/${dup.id}`, { method: "PATCH", data: { archived: true } });
}, { real: true });

add("toasts", "core", async (T) => {
  const it = await T.find("explainer");
  // hub: a toast never lands on the page title or a card title (desktop: top-centre; phone: bottom, no sheet open)
  await T.go("#/");
  await T.page.waitForSelector("article.card");
  await T.page.locator(`article.card[data-item="${it.id}"] .more`).click();
  await menuClick(T, it.pinned ? "Unpin" : "Pin");
  await T.page.waitForSelector("#toast.show");
  const hub = await T.page.evaluate(() => {
    const t = document.querySelector("#toast").getBoundingClientRect();
    const sel = innerWidth < 640 ? "h1" : "h1, .card-title";   // phone: the toast is a full-width pill at the bottom edge; it may pass over a card title scrolled there only when the other edge would cover the page title
    const hit = [...document.querySelectorAll(sel)].filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.left < t.right && r.right > t.left && r.top < t.bottom && r.bottom > t.top && r.top >= 0 && r.top < innerHeight; }).map((e) => e.textContent.slice(0, 30));
    return { top: t.top, bottom: t.bottom, left: t.left, right: t.right, vw: innerWidth, vh: innerHeight, hit };
  });
  await T.check("toast does not cover the page title or card titles", hub.hit.length === 0, JSON.stringify(hub));
  if (T.phone) await T.check("phone toast sits at the bottom", hub.top > hub.vh * 0.6, JSON.stringify(hub));
  else await T.check("desktop toast is top-centre", hub.top < 80 && Math.abs((hub.left + hub.right) / 2 - hub.vw / 2) < 4, JSON.stringify(hub));
  await T.expect("toast names the item", async () => (await T.toastText()).includes(it.title.slice(0, 20)));
  await T.shot("toast-hub");
  // restore the original pin state
  await T.page.locator(`article.card[data-item="${it.id}"] .more`).click();
  await menuClick(T, it.pinned ? "Pin" : "Unpin");
  // viewer: top-centre under the bar (desktop)
  await T.openViewer(it);
  if (!T.phone) {
    await T.page.click('[data-act="share"]'); await T.page.waitForSelector(".sheet-share"); await T.page.keyboard.press("Escape");
    await openMenu(T); await menuClick(T, "Refresh");
    await T.page.waitForSelector("#toast.show");
    const v = await T.page.evaluate(() => {
      const t = document.querySelector("#toast").getBoundingClientRect(), b = document.querySelector(".vbar").getBoundingClientRect(), f = document.querySelector("iframe.frame").getBoundingClientRect();
      const text = [".vt-name", ".vt-sub"].flatMap((s) => { const g = document.createRange(); g.selectNodeContents(document.querySelector(s)); return [...g.getClientRects()]; }).filter((r) => r.width > 1);   // text lines only, not the boxes around them
      const hits = text.some((r) => r.left < t.right && r.right > t.left && r.top < t.bottom && r.bottom > t.top) || (() => { const x = document.querySelector(".vbar .tb").getBoundingClientRect(); return x.left < t.right && x.right > t.left && x.top < t.bottom && x.bottom > t.top; })();
      return { toastTop: t.top, toastBottom: t.bottom, barBottom: b.bottom, frameTop: f.top, cx: (t.left + t.right) / 2, vw: innerWidth, hits };
    });
    await T.check("viewer toast sits in the bar's empty middle: clear of the title, the buttons and the page", v.toastBottom <= v.barBottom + 1 && v.toastBottom <= v.frameTop + 1 && !v.hits && Math.abs(v.cx - v.vw / 2) < 4, JSON.stringify(v));
    await T.shot("toast-viewer");
  } else {
    // a sheet is open: the toast moves to the top so it isn't hidden behind it
    await openMenu(T); await menuClick(T, "Edit thumbnail");
    await T.page.waitForSelector(".sheet-thumb");
    await T.page.locator("[data-capture]").click();
    await T.page.waitForFunction(() => /Thumbnail updated/.test(document.getElementById("toast")?.textContent || ""), null, { timeout: 25000 });
    const v = await T.page.evaluate(() => { const t = document.querySelector("#toast").getBoundingClientRect(), s = document.querySelector(".sheet").getBoundingClientRect(); return { top: t.top, bottom: t.bottom, sheetTop: s.top }; });
    await T.check("with a sheet open the phone toast is at the top, clear of the sheet", v.bottom < v.sheetTop && v.top < 140, JSON.stringify(v));
    await T.shot("toast-sheet-open");
  }
}, { real: true });

add("toolbar-labels", "comments", async (T) => {
  const it = await T.find("explainer");
  await resetThreads(T, it);
  await mkThread(T, it, "header#top h1", "First note");
  await mkThread(T, it, "#signature", "Second note");
  await T.openViewer(it);
  const btn = T.page.locator('[data-act="comment"]');
  await T.expect("button reads 'Comment' with icon", async () => (await btn.locator(".tb-label").textContent()).trim() === "Comment" && (await btn.locator("svg").count()) === 1);
  await T.expect("inactive: not pressed, count badge shows 2", async () => (await btn.getAttribute("aria-pressed")) === "false" && (await btn.locator(".tb-badge").isVisible()) && (await btn.locator(".tb-badge").textContent()) === "2");
  await T.shot("toolbar-inactive");
  await btn.click();
  await T.expect("active: pressed, reads 'Exit comments', no badge", async () => (await btn.getAttribute("aria-pressed")) === "true" && (await btn.locator(".tb-label").textContent()).trim() === "Exit comments" && !(await btn.locator(".tb-badge").isVisible()));
  if (!T.phone) {
    await T.expect("exactly one count is visible while the panel is open", async () => (await T.page.locator(".tb-badge:visible, .panel .count:visible").count()) === 1);
    await T.expect("panel header has no title/count duplicate", async () => (await T.page.locator(".panel-title").count()) === 0);
  } else {
    await T.expect("phone bar offers 'Exit comments'", async () => (await T.page.locator('.cbar [data-act="done"]').getAttribute("aria-label")) === "Exit comments" && !/Done/.test(await T.page.locator(".cbar").textContent()));
  }
  await T.shot("toolbar-active");
  await btn.click();
  await T.expect("toggling off restores 'Comment'", async () => (await btn.locator(".tb-label").textContent()).trim() === "Comment");
  await resetThreads(T, it);
}, { real: true });

add("panel-tabs", "comments", async (T) => {
  const source = await T.find("explainer");
  // A fresh copy isolates this journey from resolved page questions in earlier runs.
  const it = await T.api(`/items/${source.id}/duplicate`, { method: "POST", data: { title: "Panel tabs " + uniq() } });
  await resetThreads(T, it);
  const a = (await mkThread(T, it, "header#top h1", "Anchored question " + uniq())).thread;
  const p = (await mkThread(T, it, null, "Page question " + uniq())).thread;
  await T.openViewer(it);
  await T.page.click('[data-act="comment"]');
  await openThreadsUI(T);
  const vis = () => T.page.locator((T.phone ? ".sheet-threads" : ".panel") + " textarea:visible").count();
  await T.expect("two tabs: Comments and Ask", async () => JSON.stringify((await T.page.locator('.panel-tabs [role="tab"]').allTextContents()).map((s) => s.replace(/\d+$/, "").trim())) === JSON.stringify(["Comments", "Ask"]));
  await T.expect("Comments tab lists only the anchored thread", async () => (await threads(T).count()) === 1 && (await threads(T).first().textContent()).includes("Anchored question"));
  await T.expect("no input before a thread is open", async () => (await vis()) === 0);
  await threads(T).first().locator(".thread-head").click();
  await T.expect("expanded thread: one input; first message not repeated as a title", async () => (await vis()) === 1 && (await T.page.locator(".thread.selected .thead-text").count()) === 0 && (await T.page.locator(".thread.selected .msg").count()) === 1);
  await T.expect("first use: helper text under the Send checkbox", async () => (await T.page.locator('.thread.selected [data-hint="send"]').textContent()).trim() === "Hermes replies here and can edit the page");
  await T.shot("panel-comments-tab");
  await T.page.locator('[data-tab="ask"]').click();
  await T.expect("Ask tab with no resolved page questions contains neither null nor undefined", async () => {
    const panel = T.page.locator(T.phone ? ".sheet-threads" : ".panel:not([hidden])");
    return (await panel.locator('[data-act="show-resolved-asks"]').count()) === 0 && !/(?:null|undefined)/.test(await panel.textContent());
  });
  await T.expect("Ask tab: one input (the Ask box), page threads only", async () => (await vis()) === 1 && (await T.page.locator('.panel-tabs [data-tab="ask"][aria-selected="true"], .sheet-threads [data-tab="ask"][aria-selected="true"]').count()) === 1 && (await threads(T).count()) === 1 && (await T.page.locator(".thread .tnum.page").count()) === 1);
  await T.page.locator('.ask [data-draft="ask"]').fill("Follow-up " + uniq());
  await threads(T).first().locator(".thread-head").click();
  await T.expect("selecting a page thread retargets the single input (Replying to chip)", async () => (await vis()) === 1 && (await T.page.locator(".reply-chip").count()) === 1 && (await T.page.locator('[data-act="ask"]').textContent()).trim() === "Reply");
  await T.shot("panel-ask-tab");
  await T.page.locator('[data-act="ask"]').click();
  await T.expect("reply goes into the page thread", async () => { await T.page.waitForFunction(async () => document.body.innerText.includes("Follow-up"), null, { timeout: 6000 }); return true; });
  // the hint is shown once: after a message was sent to Hermes it disappears
  await T.page.locator('[data-tab="comments"]').click();
  await T.page.locator(".thread-head").first().click();
  await T.page.locator(".thread.selected [data-draft]").fill("Thanks " + uniq());
  await T.page.locator('.thread.selected [data-act="reply"]').click();
  await T.page.waitForTimeout(700);
  await T.expect("hint is gone after Send to Hermes was used once", async () => (await T.page.locator('.thread.selected [data-hint="send"]').count()) === 0);
  await resetThreads(T, it);
}, { real: true });

add("queue-cancel", "comments", async (T) => {
  const it = await T.find("explainer");
  await resetThreads(T, it);
  const ids = [];
  for (const n of ["a", "b", "c"]) ids.push(await mkThread(T, it, "header#top h1", "fake-slow: " + n, { send: true }));
  await T.openViewer(it);
  await T.page.click('[data-act="comment"]');
  await openThreadsUI(T);
  await T.expect("collapsed cards show 'Hermes is working…' and 'Queued behind N'", async () => { await T.page.waitForFunction(() => /Hermes is working…/.test(document.body.innerText) && /Queued behind 1 other request/.test(document.body.innerText), null, { timeout: 9000 }); return true; });
  await T.expect("the last one is behind two", async () => /Queued behind 2 other requests/.test(await T.page.locator(T.phone ? ".sheet-threads" : ".panel").innerText()));
  const last = threads(T).filter({ hasText: "fake-slow: c" });
  await last.locator(".thread-head").click();
  await T.shot("queue-state");
  await T.expect("queued thread offers Cancel", async () => (await T.page.locator('.thread.selected [data-act="cancel-job"]').count()) === 1);
  await T.page.locator('.thread.selected [data-act="cancel-job"]').click();
  await T.expect("cancelled: working line goes away and the API says cancelled", async () => { await T.page.waitForTimeout(500); const j = (await T.api(`/items/${it.id}/poll`)).jobs; const all = await Promise.all(ids.map(async (r) => (await T.api(`/items/${it.id}/jobs/${r.job.id}`)).status)); return all[2] === "cancelled" && (await T.page.locator(".thread.selected .working-line").count()) === 0; });
  // tidy: cancel b, wait for a to finish so later journeys are not queued behind it
  await T.api(`/items/${it.id}/jobs/${ids[1].job.id}`, { method: "DELETE" });
  await T.expect("running job cannot be cancelled (409)", async () => { const r = await T.ctx.request.fetch(T.API + `/items/${it.id}/jobs/${ids[0].job.id}`, { method: "DELETE", headers: { "Content-Type": "application/json" } }); return r.status() === 409 || (await r.json()).status === "done"; });
  await T.expect("queue drains", async () => { for (let i = 0; i < 40; i++) { const j = (await T.api(`/items/${it.id}/poll`)).jobs; if (!j.some((x) => x.status === "queued" || x.status === "running")) return true; await T.page.waitForTimeout(300); } return false; });
  await resetThreads(T, it);
}, { real: true });

add("markdown-replies", "comments", async (T) => {
  const it = await T.find("explainer");
  await resetThreads(T, it);
  const payload = "fake-reply: **Verdict:** yes, use `x`.\n\n- one\n- [docs](https://example.com/a)\n- [bad](javascript:window.__xss=1)\n\n<img src=x onerror=\"window.__xss=1\"><script>window.__xss=1</script> *done*";
  const r = await mkThread(T, it, null, payload, { send: true });
  await T.openViewer(it);
  await T.page.click('[data-act="comment"]');
  await openThreadsUI(T);
  await T.page.locator('[data-tab="ask"]').click();
  await T.expect("Hermes reply arrives", async () => { for (let i = 0; i < 30; i++) { const th = (await T.api(`/items/${it.id}/comments`)).threads.find((t) => t.id === r.thread.id); if (th.messages.some((m) => m.author === "hermes")) return true; await T.page.waitForTimeout(300); } return false; });
  await T.page.waitForTimeout(3200);
  await T.page.locator(".thread-head").first().click();
  const body = T.page.locator(".thread.selected .msg.hermes .msg-body");
  await body.waitFor({ timeout: 6000 });
  await T.expect("bold, code, list and https link are rendered", async () => (await body.locator("strong").first().textContent()) === "Verdict:" && (await body.locator("code").count()) === 1 && (await body.locator("li").count()) === 3 && (await body.locator('a[href^="https://example.com/"]').count()) === 1);
  await T.expect("links open safely", async () => (await body.locator("a").first().getAttribute("rel")) === "noopener noreferrer" && (await body.locator("a").first().getAttribute("target")) === "_blank");
  await T.expect("javascript: link stays text; no img/script/handlers from model text", async () => (await body.locator('a[href^="javascript"], img, script, [onerror]').count()) === 0 && /\[bad\]\(javascript:/.test(await body.innerText()) && /<script>/.test(await body.innerText()));
  await T.expect("nothing executed", async () => (await T.page.evaluate(() => window.__xss)) === undefined);
  await T.shot("markdown-reply");
  await resetThreads(T, it);
}, { real: true });

// geometry helpers that run inside the artifact frame (pins live in a shadow root there)
const framePins = (T) => T.frame().locator("body").evaluate(() => {
  const host = document.querySelector("[data-artifact-hub-host]"); if (!host || !host.shadowRoot) return [];
  return [...host.shadowRoot.querySelectorAll(".m")].filter((m) => getComputedStyle(m).display !== "none").map((m) => { const r = m.getBoundingClientRect(); return { cls: m.className, text: m.textContent, x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2, bg: getComputedStyle(m).backgroundColor, z: getComputedStyle(m).zIndex, shadow: getComputedStyle(m).boxShadow, bstyle: getComputedStyle(m).borderTopStyle }; });
});

add("pins", "comments", async (T) => {
  const it = await T.find("explainer");
  await resetThreads(T, it);
  const mkMany = async (sel, n, label, extra) => { const out = []; for (let i = 0; i < n; i++) out.push((await mkThread(T, it, sel, label + " " + (i + 1) + " " + uniq(), extra)).thread); return out; };
  const h1s = await mkMany("header#top h1", 3, "Heading");
  await mkMany("section[data-section=\"intro\"]", 1, "Intro");
  await mkMany("section[data-section=\"committee\"]", 1, "Committee");
  await mkMany("section[data-section=\"floor\"]", 1, "Floor");
  const sig = await mkMany("#signature", 6, "Signature");
  await mkMany("img", 1, "Diagram");
  await mkMany("p.muted", 3, "Subtitle");
  await T.openViewer(it);
  await T.page.click('[data-act="comment"]');
  await openThreadsUI(T);
  await T.page.waitForTimeout(700);
  const pins = await framePins(T);
  // (a) same accent and numbering style as the panel avatars
  const av = await T.page.locator(".thread .tnum:not(.page)").first().evaluate((e) => getComputedStyle(e).backgroundColor);
  if (T.phone) { await T.page.keyboard.press("Escape"); await T.page.waitForTimeout(350); }   // the comments sheet covers the page on a phone
  await T.check("pins use the panel avatars' accent colour", pins.some((p) => !/old|c\b/.test(p.cls) && p.bg === av), JSON.stringify({ av, pins: pins.slice(0, 3).map((p) => p.bg) }));
  // (c) pins on one element within 24px fan out horizontally by 18px; more than 4 collapse into a "+N" badge
  const heading = pins.filter((p) => ["1", "2", "3"].includes(p.text) || /^\d+$/.test(p.text)).filter((p) => Math.abs(p.cy - pins.find((q) => q.text === h1s.length + "" || true).cy) < 400);
  const badge = pins.filter((p) => /\bc\b/.test(p.cls));
  await T.check("six threads on one element collapse to one '+6' badge", badge.length === 1 && badge[0].text === "+6", JSON.stringify(badge));
  const rowsByY = {};
  for (const p of pins.filter((q) => !/\bc\b/.test(q.cls))) (rowsByY[Math.round(p.cy)] = rowsByY[Math.round(p.cy)] || []).push(p);
  const fan = Object.values(rowsByY).find((r) => r.length === 3);
  await T.check("three pins on the heading fan out 18px apart on one line", !!fan && fan.sort((a, b) => a.cx - b.cx).every((p, i, a) => i === 0 || Math.abs(p.cx - a[i - 1].cx - 18) <= 1.5), JSON.stringify(Object.values(rowsByY).map((r) => r.map((p) => [p.text, Math.round(p.cx), Math.round(p.cy)]))));
  // (e) a pin never sits on the text of its element
  const overlap = await T.frame().locator("body").evaluate(() => {
    const host = document.querySelector("[data-artifact-hub-host]"); const ms = [...host.shadowRoot.querySelectorAll(".m")].filter((m) => getComputedStyle(m).display !== "none").map((m) => m.getBoundingClientRect());
    const out = [];
    const w = document.createTreeWalker(document.body, 4); let n; const rg = document.createRange();
    while ((n = w.nextNode())) { if (!n.nodeValue.trim() || n.parentElement.closest("[data-artifact-hub-host]")) continue; rg.selectNodeContents(n); for (const r of rg.getClientRects()) for (const m of ms) if (r.width > 1 && m.left < r.right - 2 && m.right > r.left + 2 && m.top < r.bottom - 2 && m.bottom > r.top + 2) out.push(n.nodeValue.trim().slice(0, 20)); }
    return out;
  });
  await T.check("no pin sits on top of text", overlap.length === 0, JSON.stringify(overlap));
  // corner placement: the heading pins are at the heading's top-right
  const geo = await T.frame().locator("header#top h1").evaluate((e) => { const r = e.getBoundingClientRect(); return { right: r.right, top: r.top, bottom: r.bottom }; });
  await T.check("heading pins sit at its top-right corner, 4px inside (desktop; phones move off the text)", T.phone || !!fan && Math.abs(Math.max(...fan.map((p) => p.x + p.w)) - (geo.right - 4)) <= 8 && Math.abs(fan[0].y - (geo.top + 4)) <= 8, JSON.stringify({ geo, fan: fan && fan.map((p) => [p.x, p.y, p.w]) }));
  await T.shot("pins-cluster");
  // "+N" badge opens a list; choosing an item selects that thread
  await T.frame().locator("#signature").evaluate((e) => e.scrollIntoView({ block: "center" }));   // keep the badge clear of the phone's bottom bar
  await T.page.waitForTimeout(300);
  await T.frame().locator(".m.c").click();
  await T.expect("'+6' badge opens a list of six comments", async () => { const l = T.page.locator(".cluster-item"); await l.first().waitFor({ timeout: 4000 }); return (await l.count()) === 6; });
  await T.shot("pins-cluster-list");
  await T.page.locator(".cluster-item").nth(2).click();
  await T.expect("picking one selects its thread", async () => (await T.page.locator(".thread.selected").count()) === 1);
  // (b) the active thread's pin is highlighted (ring + raised); the panel scrolls to it
  await T.page.locator(T.phone ? ".sheet-threads" : ".panel").evaluate((p) => p.scrollTo(0, 0)).catch(() => {});
  if (T.phone) { await T.page.keyboard.press("Escape"); await T.page.waitForTimeout(300); }
  await T.frame().locator("body").evaluate(() => window.scrollTo(0, 0));
  await T.page.waitForTimeout(300);
  const firstHeading = (await framePins(T)).filter((p) => !/\bc\b/.test(p.cls)).sort((a, b) => a.cy - b.cy || a.cx - b.cx)[0];
  await T.frame().locator('.m:not(.c)', { hasText: new RegExp("^" + firstHeading.text + "$") }).first().click();
  await T.page.waitForTimeout(500);
  const act = (await framePins(T)).filter((p) => /\bact\b/.test(p.cls));
  await T.check("exactly one pin is active, raised (z-index) with a ring", act.length === 1 && Number(act[0].z) >= 5 && (act[0].shadow.match(/rgba?\(/g) || []).length >= 3, JSON.stringify(act));
  await T.expect("panel scrolled so the active thread is in view", async () => { const r = await T.page.evaluate((phone) => { const host = document.querySelector(phone ? ".sheet-threads .sheet-body" : ".panel"), t = document.querySelector(".thread.selected"); if (!host || !t) return null; const a = host.getBoundingClientRect(), b = t.getBoundingClientRect(); return { top: b.top - a.top, bottom: a.bottom - b.bottom }; }, T.phone); return r && r.top >= -2 && r.bottom >= -2; });
  await T.shot("pins-active");
  // (d) pins anchored on an older version are hollow/dashed, and the panel says which version
  if (T.phone) { await T.page.keyboard.press("Escape"); await T.page.waitForTimeout(300); }
  await T.newVersion(it);
  await T.page.waitForFunction(() => /Updated to v\d+/.test(document.getElementById("toast")?.textContent || ""), null, { timeout: 9000 });
  await T.page.waitForTimeout(1200);
  const old = (await framePins(T)).filter((p) => /\bold\b/.test(p.cls));
  await T.check("pins on an older version are dashed/hollow", old.length >= 3 && old.every((p) => p.bstyle === "dashed"), JSON.stringify(old.slice(0, 2)));
  await openThreadsUI(T);
  await T.expect("panel shows a muted 'on vN' chip", async () => /^on v\d+$/.test((await T.page.locator(".thread-head .chip", { hasText: /^on v/ }).first().textContent()).trim()));
  await T.shot("pins-old-version");
  await resetThreads(T, it);
}, { real: true });

add("pins-large", "comments", async (T) => {
  // big elements (> 300x200: charts, images) keep the click point; the chart fixture's canvas is 600x300
  const chart = (await T.items()).find((i) => /chart/i.test(i.title));
  await resetThreads(T, chart);
  const th = (await mkThread(T, chart, "canvas#c", "Is this the right axis?", { anchor: { xpct: 0.25, ypct: 0.75 } })).thread;
  await T.openViewer(chart);
  await T.page.waitForTimeout(800);
  const pins = await framePins(T);
  const box = await T.frame().locator("canvas#c").evaluate((e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  const p = pins[0];
  if (box.w > 300 && box.h > 200) await T.check("large element: pin sits at the click point (25%, 75%)", !!p && Math.abs((p.cx - box.x) / box.w - 0.25) < 0.03 && Math.abs((p.cy - box.y) / box.h - 0.75) < 0.05, JSON.stringify({ p, box }));
  else await T.check("chart shrunk below 300x200 on this width: pin goes to the top-right corner, 4px inside", !!p && Math.abs(p.x + p.w - (box.x + box.w - 4)) <= 3 && Math.abs(p.y - (box.y + 4)) <= 3, JSON.stringify({ p, box }));
  await T.shot("pins-large");
  await T.api(`/items/${chart.id}/comments/${th.id}`, { method: "PATCH", data: { status: "resolved" } });
}, { real: true });

add("bridge-contract", "core", async (T) => {
  const it = await T.find("explainer");
  await T.openViewer(it);
  // frame -> parent key forwarding: c toggles comment mode, p presents, Esc closes the panel; typing in a field is not forwarded
  await T.frame().locator("body").evaluate((b) => { const i = document.createElement("input"); i.id = "probe"; b.appendChild(i); });
  await T.frame().locator("#probe").focus();
  await T.page.keyboard.type("cp");
  await T.expect("typing c/p into a page input does not trigger shortcuts", async () => (await T.page.getAttribute('[data-act="comment"]', "aria-pressed")) === "false" && (await T.page.locator(".viewer.presenting").count()) === 0);
  await T.frame().locator("body").evaluate(() => { document.getElementById("probe").blur(); document.body.tabIndex = -1; document.body.focus(); });
  // security: the frame cannot drive the viewer's modes, not even with real key presses (only Esc is forwarded)
  await T.page.keyboard.press("c");
  await T.expect("'c' in the frame does NOT toggle comment mode", async () => { await T.page.waitForTimeout(300); return (await T.page.getAttribute('[data-act="comment"]', "aria-pressed")) === "false"; });
  await T.page.click('[data-act="comment"]');
  await T.expect("the toolbar button turns comment mode on", async () => (await T.page.getAttribute('[data-act="comment"]', "aria-pressed")) === "true");
  await T.frame().locator("body").evaluate(() => { document.body.tabIndex = -1; document.body.focus(); });
  await T.page.keyboard.press("Escape");
  await T.expect("Esc in the frame leaves comment mode (modeexit)", async () => { await T.page.waitForTimeout(250); return (await T.page.getAttribute('[data-act="comment"]', "aria-pressed")) === "false"; });
  if (!T.phone) {
    await T.page.evaluate(() => document.querySelector("iframe.frame").focus());
    await T.frame().locator("body").evaluate(() => { document.body.tabIndex = -1; document.body.focus(); });
    await T.page.keyboard.press("p");
    await T.expect("'p' in the frame does NOT present", async () => { await T.page.waitForTimeout(400); return (await T.page.locator(".viewer.presenting").count()) === 0; });
    await T.page.click('[data-act="present"]');
    await T.expect("the toolbar button presents", async () => { await T.page.waitForTimeout(400); return (await T.page.locator(".viewer.presenting").count()) === 1; });
    await T.page.locator(".present-exit").click();
  }
  // parent -> frame scrollto after a live reload
  await T.frame().locator("body").evaluate(() => { document.body.dataset.mark = "old"; window.scrollTo(0, 300); });
  await T.page.waitForTimeout(500);
  await T.newVersion(it);
  await T.page.waitForFunction(() => /Updated to v\d+/.test(document.getElementById("toast")?.textContent || ""), null, { timeout: 9000 });
  await T.expect("scroll position restored by scrollto after reload", async () => { await T.page.waitForTimeout(1200); const y = await T.frame().locator("body").evaluate(() => window.scrollY); return (await T.frame().locator("body").getAttribute("data-mark")) !== "old" && y >= 280; });
}, { real: true, skipLayout: true });

// ================= phone menu =================
add("phone-menu", "menu", async (T) => {
  const it = await T.find("explainer");
  await T.openViewer(it);
  await openMenu(T);
  const sheetEl = T.page.locator(".sheet-menu");
  await T.expect("header shows only 'Edited …' (title is not repeated)", async () => { const t = (await sheetEl.locator(".sheet-title").textContent()).trim(); return /^Edited/.test(t) && !(await sheetEl.innerText()).includes(it.title); });
  await T.expect("items and order are unchanged", async () => JSON.stringify((await T.page.locator('[role="menu"] [role="menuitem"] .mi-label').allTextContents()).map((s) => s.trim() === "Unpin" ? "Pin" : s.trim())) === JSON.stringify([FLAG, ...LABELS]));
  await T.expect("Archive has the destructive colour", async () => { const c = await T.page.locator('[data-act="Archive"] .mi-label').evaluate((e) => getComputedStyle(e).color); const m = c.match(/\d+/g).map(Number); return m[0] - m[1] > 60 && m[0] - m[2] > 60; });
  await T.shot("phone-menu-top");
  // scroll to the end: the last item is fully visible, clear of the bottom edge and the safe-area padding
  const r = await T.page.evaluate(() => {
    const body = document.querySelector(".sheet-menu .sheet-body"); body.scrollTop = body.scrollHeight;
    const a = document.querySelector('[data-act="Archive"]').getBoundingClientRect(), s = document.querySelector(".sheet-menu").getBoundingClientRect(), b = body.getBoundingClientRect();
    return { archiveTop: a.top, archiveBottom: a.bottom, sheetBottom: s.bottom, bodyTop: b.top, bodyBottom: b.bottom, vh: innerHeight, pad: parseFloat(getComputedStyle(body).paddingBottom), scrollable: body.scrollHeight > body.clientHeight + 1 };
  });
  await T.check("last item fully visible above the bottom edge", r.archiveTop >= r.bodyTop && r.archiveBottom <= r.bodyBottom - 8 && r.archiveBottom <= r.vh - 8, JSON.stringify(r));
  await T.check("bottom padding reserved for the safe area", r.pad >= 14, JSON.stringify(r));
  const css = await (await T.ctx.request.get(T.base + "/dashboard-plugins/artifact-hub/app/app.css")).text();
  await T.check("stylesheet uses env(safe-area-inset-bottom) for the menu sheet", /\.sheet-menu \.sheet-body\s*\{[^}]*safe-area-inset-bottom/.test(css));
  await T.shot("phone-menu-end");
}, phoneOnly);

// ================= Spaces through the real shell + real spaces.js + real hermes-spaces router (dev_server --spaces-root) =================
add("spaces-real", "spaces", async (T) => {
  const spaces = await (await T.ctx.request.get(T.base + "/api/plugins/hermes-spaces/spaces")).json().catch(() => ({}));
  if (!spaces.spaces || !spaces.spaces.some((s) => s.id === "sample-space")) { T.check("dev_server was started with --spaces-root", false, "hermes-spaces router not mounted"); return; }
  await T.ctx.request.post(T.base + "/__harness/spaces/reset");   // earlier runs may have asked or approved already
  await T.go("#/");
  await T.page.waitForSelector(".space-row");
  await T.expect("hub Spaces section lists sample-space (real router)", async () => (await T.page.locator('.space-row[data-id="sample-space"]').count()) === 1);
  await T.shot("spaces-hub");
  await T.page.locator('.space-row[data-id="sample-space"]').click();
  await T.page.waitForSelector(".space-host .sp-root");
  const sp = T.page.frameLocator(".sp-root iframe");
  await T.expect("Space renders through /spaces/{id}/render (sandboxed, scripts run)", async () => { await sp.locator("[data-open]").first().waitFor({ timeout: 10000 }); return (await T.page.locator(".sp-root iframe").getAttribute("sandbox")) === "allow-scripts"; });
  if (T.phone) {
    // phone: the Space is standalone, so its own toolbar is the only bar (no "back to Artifacts" header)
    await T.expect("phone: no back-to-Artifacts bar over a Space", async () => (await T.page.locator(".viewer.space > .vbar").isVisible()) === false && (await T.page.locator(".viewer.space .back").isVisible()) === false);
    await T.expect("phone: the Space toolbar shows the title", async () => (await T.page.locator(".sp-bar .sp-title").isVisible()) && /sample/i.test(await T.page.locator(".sp-bar .sp-title").textContent()));
    await T.expect("phone: one bar, title and buttons on one row at the top", async () => {
      const bar = await T.page.locator(".sp-bar").boundingBox(), t = await T.page.locator(".sp-bar .sp-title").boundingBox(), more = await T.page.locator(".sp-bar .sp-more").boundingBox();
      return bar.y <= 1 && bar.height < 60 && Math.abs((t.y + t.height / 2) - (more.y + more.height / 2)) < 6 && more.x + more.width <= T.args.width;
    });
  } else {
    await T.expect("top bar shows the Space title", async () => /sample/i.test(await T.page.locator(".vt-name").textContent()));
  }
  await T.page.waitForTimeout(500);
  await T.shot("spaces-viewer");
  // data-ask in the Space -> Ask panel streams the fake answer
  await sp.locator("[data-ask]").first().click();
  await T.expect("a click in the Space only fills the Ask box (nothing sent yet)", async () => { await T.page.waitForFunction(() => document.querySelector(".sp-compose textarea")?.value !== "", null, { timeout: 5000 }); await T.page.waitForTimeout(600); return (await T.api("/../hermes-spaces/spaces/sample-space/asks?limit=5").catch(() => ({ asks: [] }))).asks.length === 0; });
  await T.page.locator(".sp-compose button", { hasText: "Ask" }).click();   // the user taps Ask
  await T.expect("answer streams in (partial first), then completes", async () => {
    await T.page.locator(".sp-answer").first().waitFor({ timeout: 8000 });
    const partial = await T.page.locator(".sp-answer").first().innerText();
    await T.page.waitForFunction(() => [...document.querySelectorAll(".sp-answer")].some((e) => e.textContent === "Fake answer"), null, { timeout: 12000 });
    return partial !== "Fake answer";
  });
  await T.expect("answer is rendered as Markdown", async () => (await T.page.locator(".sp-answer strong").first().innerText()) === "Fake");
  await T.shot("spaces-ask");
  await T.page.getByRole("button", { name: "Close", exact: true }).first().click();
  // approve -> confirm -> run -> receipt
  await sp.locator("[data-approve]").first().click();
  await sp.locator("[data-go]").first().click();
  await T.page.getByRole("dialog").getByRole("button", { name: "Run it" }).click();
  await T.expect("approval runs and shows a receipt", async () => { await T.page.locator(".sp-status").getByText(/Approval (queued|running|done) ·/).waitFor({ timeout: 8000 }); return true; });
  await T.shot("spaces-approval");
  if (T.phone) await T.page.goBack(); else await T.page.click(".back");
  await T.expect("back to the hub, Space still listed", async () => { await T.page.waitForSelector(".space-row"); return (await T.page.locator('.space-row[data-id="sample-space"]').count()) === 1; });
}, { real: true, ignoreConsole: [] });

// ================= Space toolbar: slim at <= 820 px, unchanged on desktop =================
add("spaces-slim-nav", "spaces", async (T) => {
  const spaces = await (await T.ctx.request.get(T.base + "/api/plugins/hermes-spaces/spaces")).json().catch(() => ({}));
  if (!spaces.spaces || !spaces.spaces.some((s) => s.id === "sample-space")) { T.check("dev_server was started with --spaces-root", false, "hermes-spaces router not mounted"); return; }
  await T.ctx.request.post(T.base + "/__harness/spaces/reset");
  await T.go("#/s/sample-space");
  await T.page.waitForSelector(".space-host .sp-root .sp-bar");
  await T.page.waitForTimeout(400);
  const vis = async (sel) => T.page.locator(sel).first().isVisible();
  const barButtons = async () => T.page.$$eval(".sp-bar > button", (els) => els.filter((e) => e.getClientRects().length).map((e) => (e.getAttribute("aria-label") || e.textContent).trim()));
  if (T.phone) {
    await T.expect("phone toolbar: only Refresh and the more menu are buttons", async () => JSON.stringify(await barButtons()) === JSON.stringify(["Refresh", "More"]));
    await T.expect("phone toolbar: the title is there", async () => /sample/i.test(await T.page.locator(".sp-bar .sp-title").textContent()) && await vis(".sp-bar .sp-title"));
    await T.expect("phone toolbar: Refresh is an icon (no word) and both buttons are 44 px", async () => {
      const r = await T.page.locator(".sp-bar .sp-refresh").boundingBox(), m = await T.page.locator(".sp-bar .sp-more").boundingBox();
      return !(await vis(".sp-bar .sp-lbl")) && (await vis(".sp-bar .sp-ico")) && r.width >= 43.5 && r.height >= 43.5 && m.width >= 43.5 && m.height >= 43.5;
    });
    await T.expect("phone: no 'Approval jobs (0)' line when there are no jobs", async () => !(await vis(".sp-status")) && !/Approval jobs/.test(await T.page.locator(".sp-root").innerText()));
    await T.shot("spaces-phone-slim-bar");
    await T.page.locator(".sp-more").click();
    await T.expect("phone: the menu lists Versions and Ask", async () => JSON.stringify(await T.page.$$eval(".sp-menu button", (e) => e.map((x) => x.textContent.trim()))) === JSON.stringify([FLAG, "Versions", "Ask"]) && (await vis(".sp-menu")));
    await T.expect("phone: menu items are 44 px tall and inside the screen", async () => {
      const bs = await T.page.locator(".sp-menu button").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.height, r.right, window.innerWidth]; }));
      return bs.every(([h, r, w]) => h >= 43.5 && r <= w);
    });
    await T.shot("spaces-phone-menu");
    await T.page.keyboard.press("Escape");
    await T.expect("phone: Escape closes the menu", async () => !(await vis(".sp-menu")));
    await T.page.locator(".sp-more").click();
    await T.page.locator(".sp-menu button", { hasText: "Ask" }).click();
    await T.expect("phone: Ask from the menu opens the Ask panel and closes the menu", async () => (await vis(".sp-panel")) && !(await vis(".sp-menu")));
    await T.page.getByRole("button", { name: "Close", exact: true }).first().click();
    await T.page.locator(".sp-more").click();
    await T.page.locator(".sp-menu button", { hasText: "Versions" }).click();
    await T.expect("phone: Versions from the menu opens the versions dialog", async () => { await T.page.getByRole("dialog").getByRole("heading", { name: "Earlier versions" }).waitFor({ timeout: 5000 }); return true; });
    await T.page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
    await T.page.locator(".sp-more").click();
    await T.page.waitForTimeout(300);
    await T.page.touchscreen.tap(10, 300);   // a real tap (mouse.click is dropped by emulated mobile Chromium after a dialog closes)
    await T.expect("phone: a tap outside closes the menu", async () => !(await vis(".sp-menu")));
  } else {
    await T.expect("desktop toolbar keeps Versions, Refresh, Ask and adds the more menu (it holds only \"This screen isn't working\" here)", async () => JSON.stringify(await barButtons()) === JSON.stringify(["Versions", "Refresh", "Ask", "More"]) && (await vis(".sp-more")));
    await T.expect("desktop: Refresh keeps its word", async () => (await vis(".sp-bar .sp-lbl")) && !(await vis(".sp-bar .sp-ico")));
    await T.expect("desktop: the Approval jobs line is still there", async () => /Approval jobs \(\d+\)/.test(await T.page.locator(".sp-status").innerText()));
  }
  await T.page.setViewportSize({ width: 820, height: 800 });
  await T.page.waitForTimeout(150);
  await T.expect("at 820 px the toolbar is already the slim one", async () => JSON.stringify(await barButtons()) === JSON.stringify(["Refresh", "More"]));
  await T.page.setViewportSize({ width: 821, height: 800 });
  await T.page.waitForTimeout(150);
  await T.expect("at 821 px every button is back (plus the more menu)", async () => JSON.stringify(await barButtons()) === JSON.stringify(["Versions", "Refresh", "Ask", "More"]));
  await T.page.setViewportSize({ width: T.args.width, height: T.phone ? 844 : 800 });
}, { real: true, ignoreConsole: [] });

// ================= Space feedback: the page asks, the viewer cleans, the route writes =================
add("spaces-feedback", "spaces", async (T) => {
  const spaces = await (await T.ctx.request.get(T.base + "/api/plugins/hermes-spaces/spaces")).json().catch(() => ({}));
  if (!spaces.spaces || !spaces.spaces.some((s) => s.id === "sample-space")) { T.check("dev_server was started with --spaces-root", false, "hermes-spaces router not mounted"); return; }
  await T.ctx.request.post(T.base + "/__harness/spaces/reset");
  const log = async () => (await (await T.ctx.request.get(T.base + "/__harness/spaces/feedback")).json());
  await T.go("#/s/sample-space");
  await T.page.waitForSelector(".space-host .sp-root iframe");
  const sp = T.page.frameLocator(".sp-root iframe");
  await sp.locator("[data-fb=ok]").waitFor({ timeout: 10000 });
  await T.expect("nothing is written before anyone taps", async () => (await log()).lines.length === 0);
  await sp.locator("[data-fb=ok]").click();
  await T.expect("a Dismiss from the page reaches the log through the viewer and the route", async () => {
    await sp.locator("#fbresult", { hasText: "saved" }).waitFor({ timeout: 8000 });
    const l = await log();
    const ev = l.lines.map((x) => JSON.parse(x));
    return ev.length === 1 && ev[0].event === "dismiss" && ev[0].kid === "Alpha" && ev[0].item_id === "sch-missing-0123456789" && ev[0].note === "from the sample page"
      && ev[0].source === (T.phone ? "phone" : "desktop") && /^\d{4}-\d\d-\d\dT/.test(ev[0].ts) && l.mode === 0o600;
  });
  await sp.locator("[data-fb=long]").click();
  await T.expect("a note over 500 characters is refused by the viewer: the page is told, the log is unchanged", async () => {
    await sp.locator("#fbresult", { hasText: "refused" }).waitFor({ timeout: 8000 });
    return /500/.test(await sp.locator("#fbresult").innerText()) && (await log()).lines.length === 1;
  });
  await sp.locator("[data-fb=ok]").click();
  await sp.locator("#fbresult", { hasText: "saved" }).waitFor({ timeout: 8000 });
  await sp.locator("[data-fb=forged]").click();
  await T.expect("a request with an unknown field is refused and nothing is written", async () => {
    await sp.locator("#fbresult", { hasText: "refused" }).waitFor({ timeout: 8000 });
    return /unknown field/.test(await sp.locator("#fbresult").innerText()) && (await log()).lines.length === 2;
  });
  const before = (await log()).lines.length;
  await T.page.evaluate(() => window.postMessage({ type: "hermes-space-feedback", requestId: "x1", payload: { kid: "Alpha", action: "restore", item_id: "sch-missing-0123456789" } }, "*"));
  await T.page.waitForTimeout(600);
  await T.expect("a message from another window is ignored (only our own frame may write)", async () => (await log()).lines.length === before);
  const direct = await T.ctx.request.post(T.base + "/api/plugins/artifact-hub/spaces/sample-space/feedback", { data: { kid: "Mallory", action: "restore", item_id: "sch-missing-0123456789" } });
  await T.expect("the route itself refuses a kid that is not in the Space", async () => direct.status() === 400 && (await log()).lines.length === before);
  await T.shot("spaces-feedback");
}, { real: true, ignoreConsole: [/status of 40[03]/, /status of 413/] });

// ================= a Space's own home-screen identity =================
add("space-own-page", "spaces", async (T) => {
  const appUrl = T.base + "/dashboard-plugins/artifact-hub/app/index.html";
  const pageUrl = T.base + "/dashboard-plugins/artifact-hub/app/s/home-notes/index.html";
  await T.expect("the Space has its own page, manifest and apple-touch-icon", async () => {
    const html = await (await T.ctx.request.get(pageUrl)).text();
    const m = await (await T.ctx.request.get(T.base + "/dashboard-plugins/artifact-hub/app/s/home-notes/manifest.json")).json();
    const ic = await T.ctx.request.get(T.base + "/dashboard-plugins/artifact-hub/app/s/home-notes/icon-180.png");
    return /<title>Home Notes<\/title>/.test(html) && /apple-touch-icon" href="icon-180.png"/.test(html) && m.start_url.endsWith("#/s/home-notes") && ic.status() === 200 && ic.headers()["content-type"] === "image/png";
  });
  await T.page.goto(appUrl + "#/s/home-notes");
  await T.expect("opening the Space from the hub page lands on its own page (one replace)", async () => { await T.page.waitForURL(/\/app\/s\/home-notes\/index\.html#\/s\/home-notes$/, { timeout: 8000 }); return (await T.page.title()) === "Home Notes"; });
  await T.expect("the live document carries the Space's icon, name and manifest", async () => T.page.evaluate(() => {
    const q = (s, a) => document.querySelector(s).getAttribute(a);
    return q('link[rel="apple-touch-icon"]', "href") === "icon-180.png" && q('meta[name="apple-mobile-web-app-title"]', "content") === "Home"
      && q('link[rel="manifest"]', "href") === "manifest.json" && document.documentElement.getAttribute("data-space") === "home-notes";
  }));
  await T.expect("the touch icon and manifest load from that page", async () => T.page.evaluate(async () => {
    const [i, m] = await Promise.all([fetch(document.querySelector('link[rel="apple-touch-icon"]').href), fetch(document.querySelector('link[rel="manifest"]').href)]);
    const j = await m.json();
    return i.ok && /png/.test(i.headers.get("content-type")) && j.name === "Home Notes";
  }));
  await T.expect("the page boots the viewer (the Space route runs; the harness has no such Space so it says so)", async () => { await T.page.waitForSelector(".space-host, .center-screen", { timeout: 8000 }); return true; });
  await T.page.goto(appUrl + "#/s/sample-space");
  await T.expect("a Space with no page of its own opens in place with the hub's identity", async () => { await T.page.waitForSelector(".space-host .sp-root", { timeout: 8000 }); return /\/app\/index\.html#\/s\/sample-space$/.test(T.page.url()) && /Artifacts/.test(await T.page.title()); });
  await T.page.goto(appUrl + "#/");
  await T.expect("the hub page still has its own title", async () => (await T.page.title()) === "Artifacts");
}, { real: true, ignoreConsole: [/status of 404/] });

// ================= deliverables (0.4.0): one card per deliverable, pages inside =================
const walkthrough = async (T) => (await T.api("/deliverables")).deliverables.find((d) => d.title === "Board walkthrough");
const onPage = async (T, id) => T.page.waitForFunction((p) => location.hash.includes("p=" + encodeURIComponent(p)), id, { timeout: 5000 });
const activeTab = (T) => T.page.locator('.page-tab[aria-selected="true"] .page-tab-title').textContent();

add("deliverable-hub", "core", async (T) => {
  const wt = await walkthrough(T), all = (await T.api("/deliverables")).deliverables, rawItems = (await T.api("/items")).items;
  await T.check("harness has a 4-page deliverable", wt && wt.page_count === 4 && rawItems.length > all.length, JSON.stringify({ d: all.length, items: rawItems.length }));
  await T.go("#/");
  await T.page.waitForSelector("article.card");
  await T.expect("one card per deliverable, not per page", async () => (await T.page.locator("article.card").count()) === all.length);
  const card = T.page.locator(`article.card[data-id="${wt.id}"]`);
  await T.expect("multi-page card says '4 pages'", async () => (await card.locator(".kind").textContent()).trim() === "4 pages" && /4 pages/.test(await card.locator(".card-meta").textContent()));
  await T.expect("card title is the deliverable title, not a page title", async () => (await card.locator(".card-title").textContent()).trim() === "Board walkthrough");
  await T.expect("single-page cards keep Deck / Page", async () => (await T.page.locator(".card:not(.multi) .kind").allTextContents()).every((t) => ["Deck", "Page"].includes(t.trim())));
  await T.shot("deliverables-hub");
  // search finds a deliverable by the title of a page inside it, and says which page matched
  await T.page.fill(".search-input", "risks and how");
  await T.page.waitForTimeout(300);
  await T.expect("search by page title shows the deliverable", async () => (await T.page.locator("article.card").count()) === 1 && (await T.page.locator("article.card .card-title").textContent()).trim() === "Board walkthrough");
  await T.expect("and names the matching page", async () => /Risks and how we handle them/.test(await T.page.locator('[data-match="page"]').textContent()));
  await T.shot("deliverables-hub-search");
  await T.page.fill(".search-input", "");
  await T.page.waitForTimeout(250);
  await T.expect("Artifacts filter keeps the deliverables", async () => { await T.page.click('.chip-btn[data-f="artifacts"]'); const n = await T.page.locator("article.card").count(); await T.page.click('.chip-btn[data-f="all"]'); return n === all.length; });
  // a multi-page card's menu is the deliverable menu: Rename, Pin, Archive
  await T.page.locator(`article.card[data-id="${wt.id}"] .more`).click();
  await T.expect("multi-page card menu: Open, Copy link, Pin, Rename, Move to project…, Merge into…, Archive", async () => JSON.stringify((await T.page.locator('[role="menu"] [role="menuitem"] .mi-label').allTextContents()).map((x) => x.trim())) === JSON.stringify(["Open", "Copy link", "Pin", "Rename", "Move to project…", "Merge into…", "Archive"]));
  await T.shot("deliverables-card-menu");
  await T.page.keyboard.press("Escape");
}, { real: true });

add("deliverable-open", "core", async (T) => {
  const wt = await walkthrough(T);
  await T.go("#/");
  await T.page.waitForSelector("article.card");
  await T.page.locator(`article.card[data-id="${wt.id}"] .card-title`).click();
  await T.page.waitForSelector(".pages-bar .page-tab");
  await T.frameReady();
  await T.expect("opens the deliverable route", async () => T.page.url().includes("#/d/" + wt.id));
  await T.expect("bar shows the deliverable title, sub line shows the page", async () => (await T.page.locator(".vt-name").textContent()) === "Board walkthrough" && (await T.page.locator(".vt-sub").textContent()).startsWith(wt.pages[0].title));
  await T.expect("switcher lists 4 pages, cover first and selected", async () => {
    const tabs = T.page.locator(".page-tab");
    return (await tabs.count()) === 4 && (await tabs.first().getAttribute("aria-selected")) === "true" && /Cover/.test(await tabs.first().textContent()) && (await T.page.locator(".page-tab-title").first().textContent()) === wt.pages[0].title;
  });
  await T.expect("tab names are page titles, not file names", async () => (await T.page.locator(".page-tab-title").allTextContents()).every((t) => !/\.html|^\d\d-/.test(t)));
  await T.expect("the cover page is what the frame shows", async () => /moving the sites/i.test(await T.frame().locator("h1").first().textContent()));
  await T.shot("deliverable-open");
  await T.page.locator(".page-tab").nth(1).click();
  await onPage(T, wt.pages[1].id);
  await T.frameReady();
  await T.expect("clicking a tab opens that page", async () => /The ask/.test(await T.frame().locator("h1").first().textContent()) && (await activeTab(T)) === wt.pages[1].title);
  await T.expect("page counter", async () => T.phone || (await T.page.locator(".page-count").textContent()).trim() === "2 of 4");
  await T.page.locator('.page-tab[aria-selected="true"]').focus();
  await T.page.keyboard.press("ArrowRight");
  await onPage(T, wt.pages[2].id);
  await T.expect("ArrowRight on the tab list moves to the next page", async () => (await activeTab(T)) === wt.pages[2].title);
  await T.page.evaluate(() => document.activeElement && document.activeElement.blur());
  await T.page.keyboard.press("ArrowLeft");
  await onPage(T, wt.pages[1].id);
  await T.expect("ArrowLeft anywhere in the viewer goes back one page", async () => (await activeTab(T)) === wt.pages[1].title);
  // a per-page link still opens the same page, now with its siblings
  await T.go("#/a/" + encodeURIComponent(wt.pages[3].id));
  await T.page.waitForSelector(".pages-bar .page-tab");
  await T.expect("a page's own #/a/ link still works and shows its siblings", async () => (await T.page.locator(".page-tab").count()) === 4 && (await activeTab(T)) === wt.pages[3].title);
  await T.shot("deliverable-page-link");
  await T.go("#/d/" + encodeURIComponent(wt.id) + "?p=" + encodeURIComponent(wt.pages[2].id));
  await T.page.waitForSelector(".pages-bar .page-tab");
  await T.expect("?p= opens that page", async () => (await activeTab(T)) === wt.pages[2].title);
}, { real: true });

// 14 pages: a tab strip ran off the right edge and truncated labels looked identical. More than 6 pages = prev/next + a numbered page list.
add("deliverable-many-pages", "core", async (T) => {
  const lw = (await T.api("/deliverables")).deliverables.find((d) => d.title === "Long walkthrough");
  await T.check("harness has a 14-page deliverable", lw && lw.pages.length === 14, JSON.stringify(lw && lw.pages.length));
  const P = lw.pages;
  const pick = () => T.page.locator(".page-pick .page-tab-n").textContent();
  await T.go("#/d/" + encodeURIComponent(lw.id));
  await T.page.waitForSelector(".pages-bar .page-pick");
  await T.frameReady();
  await T.expect("no tab strip, no clipped tabs", async () => (await T.page.locator(".page-tab").count()) === 0);
  await T.expect("the bar fits the screen (nothing runs off the right edge)", async () => T.page.evaluate(() => { const b = document.querySelector(".pages-bar"); return b.scrollWidth <= b.clientWidth + 1 && document.documentElement.scrollWidth <= window.innerWidth + 1; }));
  await T.expect("picker shows page number and title; previous is off on page 1", async () => (await pick()).trim() === "1" && (await T.page.locator(".page-pick-title").textContent()) === P[0].title && (await T.page.locator(".page-prev").isDisabled()) && !(await T.page.locator(".page-next").isDisabled()));
  await T.page.locator(".page-pick").click();
  await T.page.waitForSelector(".page-list-pop .page-opt");
  await T.expect("the list has all 14 pages, numbered, full titles", async () => {
    const rows = await T.page.locator(".page-list-pop .page-opt").evaluateAll((els) => els.map((e) => ({ n: e.querySelector(".page-tab-n").textContent, t: e.querySelector(".mi-label").textContent, clipped: e.querySelector(".mi-label").scrollWidth > e.querySelector(".mi-label").clientWidth + 1 })));
    return rows.length === 14 && rows.every((r, i) => r.n === String(i + 1) && r.t === P[i].title && !r.clipped) && rows[0].t !== rows[1].t;
  });
  await T.expect("the open page is marked and the list fits the viewport", async () => T.page.evaluate(() => { const p = document.querySelector(".page-list-pop"), r = p.getBoundingClientRect(); return !!p.querySelector('[aria-current="page"]') && r.left >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight; }));
  await T.shot("deliverable-many-pages-list");
  await T.page.locator(".page-list-pop .page-opt").nth(7).click();
  await onPage(T, P[7].id);
  await T.frameReady();
  await T.expect("picking row 8 opens page 8 and closes the list", async () => (await pick()).trim() === "8" && (await T.page.locator(".page-list-pop").count()) === 0 && (await T.page.locator(".page-pick-title").textContent()) === P[7].title);
  await T.shot("deliverable-many-pages");
  await T.page.locator(".page-next").click();
  await onPage(T, P[8].id);
  await T.expect("Next opens page 9", async () => (await pick()).trim() === "9");
  await T.page.locator(".page-prev").click();
  await onPage(T, P[7].id);
  await T.expect("Previous opens page 8", async () => (await pick()).trim() === "8");
  await T.page.evaluate(() => document.activeElement && document.activeElement.blur());
  await T.page.keyboard.press("ArrowRight");
  await onPage(T, P[8].id);
  await T.frameReady();
  await T.expect("ArrowRight steps to page 9, ArrowLeft back", async () => { await T.page.keyboard.press("ArrowLeft"); await onPage(T, P[7].id); return (await pick()).trim() === "8"; });
  await T.page.locator(".page-pick").click();
  await T.page.waitForSelector(".page-list-pop");
  await T.page.keyboard.press("Escape");
  await T.expect("Escape closes the list", async () => (await T.page.locator(".page-list-pop").count()) === 0);
  await T.go("#/d/" + encodeURIComponent(lw.id) + "?p=" + encodeURIComponent(P[13].id));
  await T.page.waitForSelector(".pages-bar .page-pick");
  await T.expect("last page: Next is off", async () => (await T.page.locator(".page-next").isDisabled()) && (await pick()).trim() === "14");
}, { real: true });

add("deliverable-menus", "menu", async (T) => {
  const wt = await walkthrough(T), other = (await T.api("/deliverables")).deliverables.find((d) => d.id !== wt.id);
  const page = wt.pages[2];
  await T.go("#/d/" + encodeURIComponent(wt.id) + "?p=" + encodeURIComponent(page.id));
  await T.page.waitForSelector(".pages-bar .page-tab");
  await T.frameReady();
  await openMenu(T);
  await T.expect("page menu has Move to…, Split out, Set as cover", async () => { const l = (await T.page.locator('[role="menu"] [role="menuitem"] .mi-label').allTextContents()).map((x) => x.trim()); return ["Move to…", "Split out", "Set as cover", "Move to project…"].every((x) => l.includes(x)); });
  await T.shot("deliverables-page-menu");
  await menuClick(T, "Move to…");
  await T.page.waitForSelector(".sheet-pick [data-did]");
  await T.expect("Move to… lists the other deliverables with page counts", async () => (await T.page.locator(".sheet-pick [data-did]").count()) === (await T.api("/deliverables")).deliverables.length - 1 && /1 page/.test(await T.page.locator(".sheet-pick").textContent()));
  await T.shot("deliverables-move-to");
  await T.page.locator(`.sheet-pick [data-did="${other.id}"]`).click();
  await T.expect("page moved: it is in the other deliverable now", async () => { await T.page.waitForTimeout(600); return (await T.api(`/items/${page.id}`)).deliverable.id === other.id; });
  await T.expect("viewer follows the page into its new deliverable", async () => { await T.page.waitForSelector(".pages-bar .page-tab"); return (await T.page.locator(".page-tab").count()) === 2 && (await T.page.locator(".vt-name").textContent()) === other.title; });
  // split it back out, then file it back into the walkthrough: nothing is lost on the way
  await openMenu(T); await menuClick(T, "Split out");
  await T.expect("Split out: the page is alone in a new deliverable", async () => { await T.page.waitForTimeout(700); const it = await T.api(`/items/${page.id}`); return it.deliverable.page_count === 1 && it.deliverable.id !== other.id; });
  const now = (await T.api(`/items/${page.id}`)).deliverable;
  await T.api(`/items/${page.id}/move`, { method: "POST", data: { deliverable: wt.id } });
  await T.expect("page back in the walkthrough, its version untouched", async () => { const it = await T.api(`/items/${page.id}`); return it.deliverable.id === wt.id && it.current_version >= 1; });
  await T.expect("emptied deliverable is gone", async () => (await T.api(`/deliverables/${now.id}`)).error === "not_found");
  // Set as cover, then put the original cover back
  await T.go("#/d/" + encodeURIComponent(wt.id) + "?p=" + encodeURIComponent(page.id));
  await T.page.waitForSelector(".pages-bar .page-tab");
  await openMenu(T); await menuClick(T, "Set as cover");
  await T.expect("Set as cover: it leads the switcher", async () => { await T.page.waitForTimeout(700); return (await T.api(`/deliverables/${wt.id}`)).cover_id === page.id; });
  await T.api(`/deliverables/${wt.id}`, { method: "PATCH", data: { cover: wt.cover_id } });
  // the deliverable menu on the switcher bar: Rename + Pin
  await T.go("#/d/" + encodeURIComponent(wt.id));
  await T.page.waitForSelector(".pages-bar .page-tab");
  await T.page.click('[data-act="deliverable-menu"]');
  await T.expect("deliverable menu: Copy link, Pin, Rename, Move to project…, Merge into…, Archive", async () => JSON.stringify((await T.page.locator('[role="menu"] [role="menuitem"] .mi-label').allTextContents()).map((x) => x.trim())) === JSON.stringify(["Copy link", "Pin", "Rename", "Move to project…", "Merge into…", "Archive"]));
  await menuClick(T, "Rename");
  const nt = "Board walkthrough " + uniq();
  await T.page.locator(".sheet input.field").fill(nt);
  await T.page.locator(".sheet .btn.primary").click();
  await T.expect("Rename changes the deliverable title everywhere", async () => { await T.page.waitForTimeout(600); return (await T.api(`/deliverables/${wt.id}`)).title === nt && (await T.page.locator(".vt-name").textContent()) === nt; });
  await T.api(`/deliverables/${wt.id}`, { method: "PATCH", data: { title: "Board walkthrough" } });
  await T.page.reload();
  await T.page.waitForSelector(".pages-bar .page-tab");
  await T.page.click('[data-act="deliverable-menu"]'); await menuClick(T, "Pin");
  await T.expect("Pin pins the deliverable", async () => { await T.page.waitForTimeout(500); return (await T.api(`/deliverables/${wt.id}`)).pinned === true; });
  await T.go("#/");
  await T.page.waitForSelector("article.card");
  await T.expect("pinned deliverable leads the grid", async () => (await T.page.locator("article.card").first().getAttribute("data-id")) === wt.id && (await T.page.locator('[data-section="pinned"] article.card').count()) >= 1);
  await T.shot("deliverables-hub-pinned");
  await T.api(`/deliverables/${wt.id}`, { method: "PATCH", data: { pinned: false } });
}, { real: true });

if (require.main === module) {
  const args = parseArgs(process.argv);
  run(J, args).then((ok) => process.exit(ok ? 0 : 1)).catch((e) => { console.error(e); process.exit(2); });
}
module.exports = { J };
