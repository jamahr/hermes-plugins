// The artifact viewer: sandboxed frame, live reload, comment mode, threads panel, Present.
import { h, ic, icon, clear, edited, ago, clock, short, $, $$ } from "./util.js";
import { api, renderUrl, deliverableHash } from "./api.js";
import { markdownEl } from "./markdown.js";
import { openItemMenu, applyInstallMeta, resetInstallMeta, shareSheet, installSheet, restoreVersion, errorBlock } from "./menu.js";
import { openDeliverableMenu, pagesLabel } from "./deliverables.js";
import { openSheet, closePopover, openPopover, placeNear, toast, isPhone, isWide } from "./ui.js";
import { flagScreen, flagAvailable } from "./flag.js";
const isNarrow = () => window.matchMedia("(max-width: 820px)").matches;   // keep in step with the @media (max-width: 820px) .cfoot rules in app.css

const POLL_MS = 3000;
const PAGE_TABS_MAX = 6;   // up to this many pages: a tab strip; more: previous/next + a numbered page list
const ME = "owner";
// Everything the frame sends is untrusted: strings stay strings (shown as text only), numbers must be finite.
const plain = (v, n) => String(typeof v === "string" ? v : "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim().slice(0, n);
const num = (v, d = 0) => { const n = typeof v === "number" ? v : NaN; return Number.isFinite(n) ? Math.max(-1e5, Math.min(1e5, n)) : d; };
const cleanRect = (r) => { r = r && typeof r === "object" ? r : {}; return { x: num(r.x ?? r.left), y: num(r.y ?? r.top), width: Math.max(0, num(r.width)), height: Math.max(0, num(r.height)) }; };
const cleanAnchor = (a) => {
  if (!a || typeof a !== "object") return null;
  const pct = (v) => { const n = typeof v === "number" && Number.isFinite(v) ? v : 0.5; return Math.min(1, Math.max(0, n)); };
  return { selector: plain(a.selector, 500), text: plain(a.text, 120), xpct: pct(a.xpct), ypct: pct(a.ypct), snippet: typeof a.snippet === "string" ? a.snippet.slice(0, 2000) : "" };
};

// Decisions forms (window.hub.submitDecisions in the page's bridge). Caps mirror artifact_hub_core/decisions.py; the server
// cleans again. Strings are one line (control characters become spaces); the note keeps newlines and tabs.
const DEC_MAX = { answers: 30, study: 120, id: 60, question: 300, choice: 200, note: 2000 };
const decNote = (v, n) => String(typeof v === "string" ? v : "").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/g, "").replace(/\r\n?/g, "\n").slice(0, n).trim();
export function cleanDecisions(d) {
  if (!d || typeof d !== "object" || !Array.isArray(d.answers) || !d.answers.length) return { error: "No decisions to send." };
  if (d.answers.length > DEC_MAX.answers) return { error: "Too many decisions in one go (at most " + DEC_MAX.answers + ")." };
  const seen = new Set(), answers = [];
  for (const a of d.answers) {
    if (!a || typeof a !== "object") return { error: "Decisions are malformed." };
    const id = plain(a.id, DEC_MAX.id), question = plain(a.question, DEC_MAX.question), choice = plain(a.choice, DEC_MAX.choice);
    if (!id || !question || !choice) return { error: "Every decision needs an id, a question and a choice." };
    if (seen.has(id)) return { error: "Two decisions share the id " + id + "." };
    seen.add(id);
    const rec = typeof a.recommended === "boolean" ? a.recommended : (typeof a.recommended === "string" ? plain(a.recommended, DEC_MAX.choice) : false);
    answers.push({ id, question, choice, recommended: rec });
  }
  return { body: { study: plain(d.study, DEC_MAX.study), answers, note: decNote(d.note, DEC_MAX.note) } };
}

// Desk quick replies (contract 2026-12-09). Item-id pattern = jobs.DESK_DATED_RE in artifact_hub_core/jobs.py.
const DESK_DATED_RE = /^the-desk-(?:\d{4}-\d{2}-\d{2}|(?:mon|tue|wed|thu|fri|sat|sun)-(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)-\d{1,2})(?:-[a-z0-9]{4})?$/;
export const isQuickReplyItem = (itemId) => DESK_DATED_RE.test(String(itemId || ""));
export const QUICK_REPLIES = ["Go with rec", "Already done", "Not true any more", "Not now"];
// W6 right-list marks (2026-12-15: a button's label must equal what it sends). Each text is accepted ONLY on its own mark row
// (#rl-mark-<day>-<key>), never on any other anchor. "Right list" sends at once; the other two need the "what", so the tap opens
// the comment composer prefilled "<text>: " on that row and sends nothing until he posts. Apostrophe is plain ASCII.
export const RL_MARK_REPLIES = { "Right list": { key: "right", ask: false }, "Missed something": { key: "missed", ask: true }, "Shouldn't be here": { key: "shouldnt", ask: true } };
const RL_MARK_ANCHOR = /^#rl-mark-\d{4}-\d{2}-\d{2}-(right|missed|shouldnt)$/;
const rlMark = (text, selector) => { const m = RL_MARK_ANCHOR.exec(String(selector || "")); const r = Object.prototype.hasOwnProperty.call(RL_MARK_REPLIES, text) ? RL_MARK_REPLIES[text] : null; return m && r && r.key === m[1] ? r : null; };
const QR_GUARD_MS = 2000, QR_UNDO_MS = 6000;

// id: the page to open. With dctx ({did}) and no id: the deliverable's cover (or ?p=<page id>), with a page switcher.
export function mountViewer(root, app, id, params, dctx) {
  const S = {
    del: null, delSig: "", dn: 0,
    item: null, version: params.v ? parseInt(params.v, 10) || null : null, threads: [], jobs: new Map(), drafts: {},
    commentMode: false, commentTrusted: false, panelOpen: false, showResolved: false, selected: null, frameReady: false, lastY: 0, pendingScroll: null,
    positions: new Map(), presenting: false, errorMsg: null, errorDismissed: false, bust: 0, latestSeen: 0, alive: true,
    min: params.chrome === "min" || /[?&]chrome=min/.test(location.search), panelEl: null, sig: "", tab: "comments", askTarget: null, panelSheet: null, showResolvedAsks: false,
  };
  const timers = new Set();
  const cleanups = [];
  const on = (t, ev, fn, opt) => { t.addEventListener(ev, fn, opt); cleanups.push(() => t.removeEventListener(ev, fn, opt)); };

  // ---------- skeleton of the page ----------
  const backBtn = h("a", { class: "icon-btn back", href: "#/", "aria-label": "Back to Artifacts", html: icon("back") });
  const nameBtn = h("button", { class: "vt-name", type: "button", title: "Rename", text: "Loading…" });
  const subEl = h("div", { class: "vt-sub", text: " " });
  const commentBtn = h("button", { class: "tb-btn", type: "button", "aria-pressed": "false", "data-act": "comment", title: "Comment (C)" }, ic("comment"), h("span", { class: "tb-label", text: "Comment" }), h("span", { class: "tb-badge", hidden: true }));
  const presentBtn = h("button", { class: "tb-btn", type: "button", "data-act": "present", title: "Present (P)" }, ic("present"), h("span", { class: "tb-label", text: "Present" }));
  const shareBtn = h("button", { class: "tb-btn", type: "button", "data-act": "share", title: "Share" }, ic("share"), h("span", { class: "tb-label", text: "Share" }));
  const moreBtn = h("button", { class: "tb-btn icon-only", type: "button", "data-act": "more", "aria-label": "More actions", "aria-haspopup": "menu", html: icon("more") });
  const bar = h("header", { class: "vbar" }, backBtn, h("div", { class: "vt" }, nameBtn, subEl), h("div", { class: "tb" }, commentBtn, presentBtn, shareBtn, moreBtn));
  const pagesBar = h("nav", { class: "pages-bar", "aria-label": "Pages in this artifact", hidden: true });
  const banners = h("div", { class: "banners" });
  const frame = h("iframe", { class: "frame", title: "Artifact", sandbox: "allow-scripts allow-popups allow-modals allow-forms allow-downloads", referrerpolicy: "no-referrer", allow: "fullscreen" });
  const loading = h("div", { class: "frame-loading", role: "status", "aria-label": "Loading" }, h("div", { class: "spinner" }));
  const pending = h("div", { class: "pending-outline", hidden: true });
  const cbar = h("div", { class: "cbar", hidden: true },
    h("span", { class: "cbar-hint" }, ic("comment", 18), h("span", { text: "Tap to comment" })),
    h("button", { class: "btn small", type: "button", "data-act": "threads", text: "Threads" }),
    h("button", { class: "btn small primary", type: "button", "data-act": "done", "aria-label": "Exit comments", title: "Exit comments", text: "Exit" }));
  const exitPresent = h("button", { class: "present-exit", type: "button", "aria-label": "Exit full screen", hidden: true, html: icon("close") });
  const stage = h("div", { class: "stage" }, frame, loading, pending, exitPresent);
  const panel = h("aside", { class: "panel", "aria-label": "Comments", hidden: true });
  const body = h("div", { class: "vbody" }, stage, panel);
  // Docked comment footer (<= 820 px): the Comment control lives in thumb reach under the frame, not only in the top bar.
  // It is a flex row of the viewer (not an overlay), so the frame is shorter by its height and the end of the page is never covered.
  const footComment = h("button", { class: "btn primary cfoot-comment", type: "button", "data-act": "comment-bar", "aria-pressed": "false" }, ic("comment", 20), h("span", { class: "cfoot-label", text: "Comment" }), h("span", { class: "cfoot-badge", hidden: true }));
  const footThreads = h("button", { class: "btn cfoot-threads", type: "button", "data-act": "threads-bar", text: "Threads" });
  const footMore = h("button", { class: "btn cfoot-more", type: "button", "data-act": "more-bar", "aria-label": "More actions", "aria-haspopup": "menu", html: icon("more") });   // the same menu as the top bar's ⋯
  const footIdle = h("div", { class: "cfoot-idle" }, footComment, footThreads, footMore);
  const cfoot = h("div", { class: "cfoot", role: "region", "aria-label": "Comment" }, footIdle, cbar);
  const view = h("div", { class: "viewer" + (S.min ? " min" : "") }, bar, pagesBar, banners, body, cfoot);
  root.replaceChildren(view);
  view.classList.add("is-loading");
  loading.hidden = false;

  // back: stay inside the app (history depth counter)
  backBtn.addEventListener("click", (e) => { e.preventDefault(); app.back(); });

  // ---------- load ----------
  async function load() {
    try {
      if (dctx && !id) {
        S.del = await api.deliverable(dctx.did);
        S.delSig = delSig(S.del);
        id = S.del.pages.some((p) => p.id === params.p) ? params.p : S.del.cover_id;
      }
      S.item = await api.item(id);
    } catch (e) {
      if (!S.alive || e.status === 401) return;
      loading.hidden = true;
      view.classList.add("failed");
      const block = e.status === 404
        ? h("div", { class: "empty" }, h("div", { class: "empty-ic", html: icon("doc", 28) }), h("h3", { text: "This artifact isn't here" }), h("p", { class: "muted", text: "It may have been deleted or the link is wrong." }), h("a", { class: "btn primary", href: "#/", text: "Go to Artifacts" }))
        : errorBlock(e, () => { view.classList.remove("failed"); body.querySelector(".empty")?.remove(); loading.hidden = false; load(); });
      body.replaceChildren(block);
      nameBtn.textContent = e.status === 404 ? "Not found" : "Couldn't load";
      return;
    }
    if (!S.alive) return;
    S.latestSeen = S.item.current_version;
    applyInstallMeta(S.item);
    paintBar();
    if (!S.del && S.item.deliverable && S.item.deliverable.page_count > 1) refreshDel(); else paintPages();
    setFrame();
    api.comments(id).then((r) => { S.threads = r.threads || []; paintAll(); }).catch(() => {});
    if (params.install === "1") { history.replaceState(history.state, "", location.hash.replace(/[?&]install=1/, "").replace(/\?$/, "")); setTimeout(() => installSheet(ctxFor()), 400); }
    timers.add(setInterval(tick, POLL_MS));
  }

  // The spinner over the page is dropped after 9 s whatever happens, so a render that stalls (a big page on a weak phone link)
  // would leave a blank frame with no word. After SLOW_MS without the frame's load (or the page's own "ready") say so and offer Reload.
  const SLOW_MS = parseInt(params.slowms, 10) > 0 ? parseInt(params.slowms, 10) : 20000;
  let slowT;
  cleanups.push(() => clearTimeout(slowT));
  function armSlow() {
    clearTimeout(slowT);
    if (S.slow) { S.slow = false; paintBanners(); }
    S.frameLoaded = false;
    slowT = setTimeout(() => { if (S.alive && !S.frameLoaded) { S.slow = true; paintBanners(); } }, SLOW_MS);
  }
  function frameDone() {
    S.frameLoaded = true; clearTimeout(slowT);
    if (S.slow) { S.slow = false; paintBanners(); }
  }

  function setFrame(bust) {
    S.frameReady = false;
    armSlow();
    S.pendingScroll = bust ? S.lastY : null;
    S.bust = bust ? ++S.bust : S.bust;
    loadingTimer();
    frame.src = renderUrl(id, S.version, S.bust || 0);
  }
  let lt;
  function loadingTimer() {
    clearTimeout(lt);
    view.classList.add("is-loading");
    lt = setTimeout(() => { loading.hidden = false; }, bustDelay());
    setTimeout(() => { if (S.alive) { view.classList.remove("is-loading"); loading.hidden = true; } }, 9000);
  }
  const bustDelay = () => (S.bust ? 350 : 0);
  on(frame, "load", () => { view.classList.remove("is-loading"); loading.hidden = true; clearTimeout(lt); frameDone(); });

  // ---------- deliverable: page switcher ----------
  const multi = () => !!(S.del && S.del.pages.length > 1);
  const delSig = (d) => d.title + "|" + d.pinned + "|" + d.pages.map((p) => p.id + ":" + p.title + ":" + (p.is_cover ? 1 : 0)).join(",");
  async function refreshDel() {
    const did = (S.del && S.del.id) || (S.item && S.item.deliverable && S.item.deliverable.id);
    if (!did) return;
    try {
      const d = await api.deliverable(did);
      if (!S.alive) return;
      const sig = delSig(d);
      if (sig !== S.delSig || !S.del) { S.delSig = sig; S.del = d; paintBar(); paintPages(); }
    } catch (_) { /* the page still works without its switcher */ }
  }
  const goPage = (pid) => { if (S.del && pid && pid !== id) app.navigate(deliverableHash(S.del.id, pid), true); };
  const stepPage = (n) => { if (!multi()) return; const i = S.del.pages.findIndex((p) => p.id === id); const j = Math.max(0, Math.min(S.del.pages.length - 1, i + n)); if (j !== i) goPage(S.del.pages[j].id); };
  function paintPages() {
    const show = multi() && !S.min;
    pagesBar.hidden = !show;
    if (!show) { clear(pagesBar); return; }
    const d = S.del;
    const at = d.pages.findIndex((p) => p.id === id) + 1;
    const more = h("button", { class: "icon-btn", type: "button", "data-act": "deliverable-menu", "aria-label": "Actions for this artifact", "aria-haspopup": "menu", html: icon("more") });
    more.addEventListener("click", () => openDeliverableMenu(more, dctxFor()));
    const count = h("span", { class: "page-count", "aria-live": "polite", text: (at || 1) + " of " + d.pages.length });
    if (d.pages.length > PAGE_TABS_MAX) {
      // many pages: previous / next buttons around a picker that lists every page, numbered, with its full title
      const cur = d.pages[Math.max(0, at - 1)];
      const prev = h("button", { class: "icon-btn page-step page-prev", type: "button", "aria-label": "Previous page", title: "Previous page (←)", disabled: at <= 1, html: icon("back") });
      const next = h("button", { class: "icon-btn page-step page-next", type: "button", "aria-label": "Next page", title: "Next page (→)", disabled: at >= d.pages.length, html: icon("chevron") });
      prev.addEventListener("click", () => stepPage(-1));
      next.addEventListener("click", () => stepPage(1));
      const pick = h("button", { class: "page-pick", type: "button", "aria-haspopup": "menu", "aria-expanded": "false", "data-act": "page-list", title: cur.title, "aria-label": "Page " + (at || 1) + " of " + d.pages.length + ": " + cur.title + ". Choose a page" },
        h("span", { class: "page-tab-n", text: String(at || 1) }),
        h("span", { class: "page-pick-title", text: cur.title }),
        h("span", { class: "page-pick-caret", "aria-hidden": "true", text: "▾" }));
      pick.addEventListener("click", () => openPageList(pick, d));
      pagesBar.replaceChildren(prev, pick, next, count, more);
      return;
    }
    const tabs = h("div", { class: "page-tabs", role: "tablist", "aria-label": "Pages of " + d.title }, d.pages.map((p, i) =>
      h("button", { class: "page-tab", role: "tab", type: "button", "aria-selected": String(p.id === id), tabindex: p.id === id ? "0" : "-1", title: (i + 1) + ". " + p.title, data: { page: p.id }, onclick: () => goPage(p.id) },
        h("span", { class: "page-tab-n", text: String(i + 1) }), p.is_cover ? h("span", { class: "cover-mark", text: "Cover" }) : null, h("span", { class: "page-tab-title", text: p.title }))));
    tabs.addEventListener("keydown", (e) => {
      const i = d.pages.findIndex((p) => p.id === id);
      const to = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? d.pages.length - 1 : null;
      if (to === null || to < 0 || to >= d.pages.length) return;
      e.preventDefault(); e.stopPropagation();
      goPage(d.pages[to].id);
    });
    pagesBar.replaceChildren(tabs, count, more);
    const on = tabs.querySelector('[aria-selected="true"]');
    if (on) { const l = on.offsetLeft - (tabs.clientWidth - on.offsetWidth) / 2; tabs.scrollLeft = Math.max(0, l); }
  }
  // The full page list (numbered, whole titles, current one marked); ↑/↓ move, Enter opens, Esc closes.
  function openPageList(anchor, d) {
    anchor.setAttribute("aria-expanded", "true");
    openPopover(anchor, (pop, { close }) => {
      pop.classList.add("menu");
      d.pages.forEach((p, i) => pop.append(h("button", { class: "mi page-opt", role: "menuitem", type: "button", "aria-current": p.id === id ? "page" : null, data: { page: p.id }, onclick: () => { close(); goPage(p.id); } },
        h("span", { class: "page-tab-n", text: String(i + 1) }), h("span", { class: "mi-label", text: p.title }), p.is_cover ? h("span", { class: "cover-mark", text: "Cover" }) : null, p.id === id ? ic("check") : null)));
      const here = pop.querySelector('[aria-current="page"]');
      if (here) setTimeout(() => { here.focus({ preventScroll: true }); here.scrollIntoView({ block: "nearest" }); }, 0);
    }, {
      className: "page-list-pop", role: "menu", focusFirst: false,
      onClose: () => anchor.setAttribute("aria-expanded", "false"),
      place: (pop, r) => {
        const vw = window.innerWidth, vh = window.innerHeight;
        const w = Math.min(560, vw - 16);
        pop.style.width = w + "px";
        pop.style.left = Math.round(Math.max(8, Math.min(r.left, vw - w - 8))) + "px";
        pop.style.top = Math.round(r.bottom + 4) + "px";
        pop.style.maxHeight = Math.max(160, vh - r.bottom - 16) + "px";
      },
    });
  }
  function dctxFor() {
    return {
      del: S.del, where: "viewer", navigate: app.navigate,
      changed: (d) => { S.del = d; S.delSig = delSig(d); paintBar(); paintPages(); },
      removed: () => app.navigate("#/", true),
      restored: (d) => app.navigate(deliverableHash(d.id, id), true),
      merged: (d) => app.navigate(deliverableHash(d.id, id), true),
    };
  }

  // ---------- bar + banners ----------
  function paintBar() {
    const it = S.item;
    nameBtn.textContent = multi() ? S.del.title : it.title;
    const v = S.version;
    subEl.textContent = (multi() ? it.title + " · " : "") + (v ? "Viewing v" + v + " of " + it.current_version : edited(it.updated_at) + " · v" + it.current_version);
    if (it.share) subEl.append(" · ", h("span", { class: "public-badge" }, ic("globe", 14), " Public"));
    const open = S.threads.filter((t) => t.status === "open").length || (S.threads.length ? 0 : it.open_comments || 0);
    const badge = commentBtn.querySelector(".tb-badge");
    // one count on screen at a time: the toolbar badge only while the Comments panel (which shows it) is closed
    const panelVisible = !!(S.panelEl && S.panelEl.isConnected && (S.panelEl !== panel || isWide()));
    badge.hidden = !open || S.commentMode || panelVisible; badge.textContent = String(open);
    commentBtn.setAttribute("aria-label", "Comment" + (open ? ", " + open + " open" : ""));
    commentBtn.disabled = !!v;
    commentBtn.title = v ? "Go back to the latest version to comment" : "Comment (C)";
    commentBtn.classList.toggle("active", S.commentMode);
    commentBtn.setAttribute("aria-pressed", String(S.commentMode));
    commentBtn.querySelector(".tb-label").textContent = S.commentMode ? "Exit comments" : "Comment";
    const wantIcon = S.commentMode ? "close" : "comment";
    if (commentBtn.dataset.icon !== wantIcon) { commentBtn.dataset.icon = wantIcon; commentBtn.querySelector(".ico").replaceWith(ic(wantIcon)); }
    commentBtn.setAttribute("aria-label", S.commentMode ? "Exit comments" : "Comment" + (open ? ", " + open + " open" : ""));
    footComment.disabled = !!v; footComment.title = v ? "Go back to the latest version to comment" : "Comment";
    footComment.setAttribute("aria-label", "Comment" + (open ? ", " + open + " open" : ""));
    const fb = footComment.querySelector(".cfoot-badge"); fb.hidden = !open; fb.textContent = String(open);
    footThreads.hidden = !S.threads.length;
    paintBanners();
  }

  function paintBanners() {
    clear(banners);
    const it = S.item; if (!it) return;
    if (S.version) {
      banners.append(h("div", { class: "banner info", role: "status", "data-banner": "old" }, h("span", { class: "b-text", text: "Viewing v" + S.version }),
        h("button", { class: "btn small", type: "button", text: "Restore this version", onclick: () => restoreVersion(ctxFor(), it, S.version, null) }),
        h("a", { class: "btn small", href: "#/a/" + encodeURIComponent(id), text: "Back to latest" })));
    }
    if (it.source_status === "missing") banners.append(h("div", { class: "banner warn", role: "status", "data-banner": "missing" }, ic("alert", 18), h("span", { class: "b-text", text: "The source file is missing. Showing the last saved copy." })));
    const dec = lastDecisions();
    if (dec) {
      banners.append(h("div", { class: "banner info", role: "status", "data-banner": "decisions" }, ic("check", 18),
        h("span", { class: "b-text", text: "Decisions sent " + clock(dec.last.ts) + (dec.count > 1 ? " (sent " + dec.count + " times; the latest answer counts)" : "") }),
        h("button", { class: "btn small", type: "button", "data-act": "see-decisions", text: "View", onclick: () => openThreads(dec.thread.id, true) })));
    }
    if (S.slow) {
      banners.append(h("div", { class: "banner warn", role: "status", "data-banner": "slow" }, ic("alert", 18), h("span", { class: "b-text", text: "This page is taking a long time to load." }),
        h("button", { class: "btn small", type: "button", "data-act": "reload-frame", text: "Reload", onclick: () => setFrame(true) })));
    }
    if (S.errorMsg && !S.errorDismissed) {
      banners.append(h("div", { class: "banner err", role: "alert", "data-banner": "error" }, ic("alert", 18), h("span", { class: "b-text", text: "This page hit an error" }),
        h("button", { class: "btn small", type: "button", "data-act": "fix", text: "Ask Hermes to fix it", onclick: askFix }),
        h("button", { class: "icon-btn tiny", type: "button", "aria-label": "Dismiss", onclick: () => { S.errorDismissed = true; paintBanners(); }, html: icon("close", 16) })));
    }
  }

  // The error text comes from the page itself (untrusted). Never send it for the user: put it in the Ask box, as quoted
  // text they can read and edit, and let them press Ask themselves.
  function askFix() {
    const msg = plain(S.errorMsg, 300);
    S.errorDismissed = true; paintBanners();
    S.drafts.ask = "The page reported this error (text from the page itself): “" + msg + "”\nPlease find the cause and fix it.";
    S.tab = "ask"; S.askTarget = null; S.selected = null;
    openThreads(null, false, "ask");
    setTimeout(() => { const ta = S.panelEl && S.panelEl.querySelector('[data-draft="ask"]'); if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); } }, 0);
    toast("Check the error text, then press Ask Hermes");
  }

  // ---------- rename inline ----------
  function startRename() {
    if (!S.item) return;
    const input = h("input", { class: "vt-edit", type: "text", value: multi() ? S.del.title : S.item.title, maxlength: "200", "aria-label": "Title", enterkeyhint: "done" });
    nameBtn.replaceWith(input);
    input.focus(); input.select();
    let done = false;
    const finish = async (save) => {
      if (done) return; done = true;
      const t = input.value.trim();
      input.replaceWith(nameBtn);
      if (save && multi() && t && t !== S.del.title) {  // several pages: the title on the bar is the deliverable's
        try { S.del = await api.patchDeliverable(S.del.id, { title: t }); S.delSig = delSig(S.del); paintBar(); paintPages(); toast("Renamed to " + short(S.del.title)); } catch (e) { toast(e.detail || "Couldn't rename."); }
      } else if (save && !multi() && t && t !== S.item.title) {
        try { S.item = await api.patch(id, { title: t }); S.item.versions = S.item.versions; applyInstallMeta(S.item); paintBar(); toast("Renamed to " + short(S.item.title)); } catch (e) { toast(e.detail || "Couldn't rename."); }
      }
    };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); finish(true); } else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(false); } });
    input.addEventListener("blur", () => finish(true));
  }
  nameBtn.addEventListener("click", startRename);

  // ---------- frame messaging ----------
  const post = (type, data) => { try { frame.contentWindow && frame.contentWindow.postMessage(Object.assign({ source: "artifact-hub", type }, data || {}), "*"); } catch (_) {} };

  on(window, "message", (e) => {
    if (e.source !== frame.contentWindow) return;
    const d = e.data;
    if (!d || d.source !== "artifact-hub" || typeof d.type !== "string") return;
    switch (d.type) {
      case "ready":
        S.frameReady = true; frameDone(); loading.hidden = true; view.classList.remove("is-loading");
        post("mode", { comment: S.commentMode });
        sendPins();
        if (S.pendingScroll) { post("scrollto", { y: S.pendingScroll }); S.pendingScroll = null; }
        break;
      case "pick": { // only while the parent itself turned comment mode on from a trusted click or key
        const a = cleanAnchor(d.anchor);
        if (S.commentMode && S.commentTrusted && a) openComposer(a, cleanRect(d.rect));
        break;
      }
      case "qrsend": // a Desk quick-reply button was tapped in the page (its bridge only sends this on a Desk page)
        sendQuickReply(d);
        break;
      case "decisions":
        sendDecisions(d);
        break;
      case "pinclick":
        if (typeof d.tid === "string" && S.threads.some((t) => t.id === d.tid)) openThreads(d.tid, true);
        break;
      case "clusterclick":
        if (Array.isArray(d.tids) && d.tids.length) openClusterList(d.tids.filter((x) => typeof x === "string" && S.threads.some((t) => t.id === x)).slice(0, 50), cleanRect(d.rect));
        break;
      case "anchors":
        if (Array.isArray(d.positions)) { S.positions = new Map(d.positions.slice(0, 500).filter((p) => p && typeof p.tid === "string").map((p) => [p.tid, p.rect ? cleanRect(p.rect) : null])); if (S.panelEl) renderPanel(); }
        break;
      case "error":
        if (!S.errorMsg && typeof d.message === "string") { S.errorMsg = plain(d.message, 300); paintBanners(); }
        break;
      case "scroll":
        if (typeof d.y === "number" && Number.isFinite(d.y)) S.lastY = d.y;
        break;
      case "key": // the frame may only ask to close things (Esc). It cannot toggle comment or present mode.
        if (d.key === "Escape") { if (!this_onEscape()) { /* nothing to close */ } }
        break;
      case "modeexit": // the bridge leaves comment mode itself on Esc
        if (S.commentMode) setCommentMode(false, true);
        break;
      case "mode":
        if (d.comment === false && S.commentMode) setCommentMode(false, true);
        break;
    }
  });

  // ---------- decisions forms ----------
  // The page can't post (sandboxed, no network), so its bridge asks us. We clean and cap the data, POST it once, tell the page
  // how it went, and show "Decisions sent <time>" (the banner is built from the thread, so it survives a reload).
  let decBusy = false;
  async function sendDecisions(d) {
    const rid = typeof d.rid === "string" ? d.rid.slice(0, 60) : "";
    const reply = (r) => post("decisions-result", Object.assign({ rid }, r));
    if (!S.item || S.item.archived || S.version) { const error = "Open the latest version of this page to send decisions."; toast(error); reply({ ok: false, error }); return; }
    const c = cleanDecisions(d);
    if (c.error) { toast(c.error); reply({ ok: false, error: c.error }); return; }
    if (decBusy) { reply({ ok: false, error: "Already sending." }); return; }
    decBusy = true;
    try {
      const res = await api.submitDecisions(id, c.body);
      mergeThread(res.thread);
      const at = res.message && res.message.ts;
      toast(res.resubmitted ? "Decisions sent again at " + clock(at) + ". The latest answer replaces the earlier one." : "Decisions sent at " + clock(at));
      reply({ ok: true, at, resubmitted: !!res.resubmitted });
    } catch (e) { const error = e.detail || "Couldn't send the decisions."; toast(error); reply({ ok: false, error }); }
    finally { decBusy = false; }
  }
  // the latest decisions message of this page's decisions thread, if any
  function lastDecisions() {
    const t = S.threads.find((x) => x.kind === "decisions");
    const ms = t ? (t.messages || []).filter((m) => m.kind === "decisions") : [];
    return t && ms.length ? { thread: t, last: ms[ms.length - 1], count: ms.length } : null;
  }

  // ---------- Desk quick replies ----------
  // The page can't post (sandboxed, no network), so its bridge asks us. We only act on a dated, un-archived Desk page at
  // the latest version, for one of the four fixed reply texts, anchored to one id'd row, once per row per 2 s.
  const qrLast = new Map();
  async function sendQuickReply(d) {
    const text = typeof d.text === "string" ? d.text.trim() : "";
    const a = cleanAnchor(d.anchor);
    if (!S.item || S.item.archived || S.version || !isQuickReplyItem(id) || !a || !/^#[A-Za-z][\w-]*$/.test(a.selector)) return;
    const mark = rlMark(text, a.selector);   // a right-list mark text, on its own mark row only
    if (!mark && !QUICK_REPLIES.includes(text)) return;
    if (mark && mark.ask) { // needs the "what": open the composer on that row, prefilled; nothing is sent until he posts
      openComposer(a, null, { prefill: text + ": " });
      return;
    }
    const now = Date.now();
    if (qrLast.has(a.selector) && now - qrLast.get(a.selector) < QR_GUARD_MS) return; // double tap
    qrLast.set(a.selector, now);
    try {
      const res = await api.addComment(id, { anchor: Object.assign({}, a, { version: S.item.current_version }), body: text, send_to_agent: false });
      mergeThread(res.thread);
      const tid = res.thread.id;
      toast("Sent: " + text, { ms: QR_UNDO_MS, action: { label: "Undo", fn: async () => {
        try {
          await api.deleteThread(id, tid);
          S.threads = S.threads.filter((t) => t.id !== tid); paintAll();
          qrLast.delete(a.selector);
          toast("Undone");
        } catch (e) { toast(e.status === 409 ? "Hermes already has that answer, so it can't be undone." : (e.detail || "Couldn't undo.")); }
      } } });
    } catch (e) { qrLast.delete(a.selector); toast(e.detail || "Couldn't send that."); }
  }

  // Pin numbers count the open threads in the order they were made (1..N), then any resolved ones, so the numbers on
  // the page and in the panel always add up to what you can see.
  const numbered = () => {
    const by = (a, b) => String(a.created_at).localeCompare(String(b.created_at));
    const anchored = S.threads.filter((t) => t.anchor);
    const open = anchored.filter((t) => t.status === "open").sort(by);
    const rest = anchored.filter((t) => t.status !== "open").sort(by);
    return new Map(open.concat(rest).map((t, i) => [t.id, i + 1]));
  };
  // The frame draws the pins; it can't read our CSS, so hand it the same accent the panel avatars use.
  function pinStyle() {
    const cs = getComputedStyle(document.documentElement);
    const v = (k, d) => cs.getPropertyValue(k).trim() || d;
    return { accent: v("--accent", "#b4532f"), ink: v("--accent-ink", "#ffffff"), soft: v("--accent-soft", "rgba(180, 83, 47, 0.1)") };
  }
  function sendPins() {
    const nums = numbered();
    const cur = S.item ? S.item.current_version : 0;
    post("pins", { showResolved: S.showResolved, active: S.selected, style: pinStyle(), pins: S.threads.filter((t) => t.anchor).map((t) => ({
      tid: t.id, n: nums.get(t.id), anchor: t.anchor, status: t.status, old: !!(t.anchor.version && cur && t.anchor.version < cur) })) });
  }

  function setBox(el, left, top, width, height, position) {
    const px = (n) => Math.round(num(n)) + "px";
    if (position) el.style.position = position;
    el.style.left = px(left); el.style.top = px(top); el.style.width = px(width); el.style.height = px(height);
  }

  // ---------- comment mode ----------
  function setCommentMode(on, fromFrame, trusted) {
    if (on && S.version) { toast("Go back to the latest version to comment."); return; }
    S.commentMode = on;
    S.commentTrusted = !!on && trusted === true;
    if (!fromFrame) post("mode", { comment: on });
    if (isWide()) S.panelOpen = on;
    syncFoot();
    if (!on) { closeComposer(); }
    view.classList.toggle("commenting", on);
    syncPanel();
    paintBar();
  }

  // The footer is shown by CSS at <= 820 px; this only picks which half of it (idle: Comment / Threads, or comment mode: hint / Threads / Exit).
  function syncFoot() {
    cbar.hidden = !S.commentMode || !isNarrow();
    footIdle.hidden = S.commentMode;
    document.documentElement.classList.toggle("has-cbar", isNarrow());
  }

  function syncPanel() {
    const show = isWide() && S.panelOpen;
    panel.hidden = !show;
    view.classList.toggle("with-panel", show);
    if (show) { S.panelEl = panel; renderPanel(); }
    else if (S.panelEl === panel) S.panelEl = null;
    // The frame is resized by the panel: tell nothing, the bridge repositions pins itself.
  }

  commentBtn.addEventListener("click", (e) => setCommentMode(!S.commentMode, false, e.isTrusted));
  footComment.addEventListener("click", (e) => setCommentMode(true, false, e.isTrusted));   // enters comment mode in place: the frame keeps its scroll position
  footThreads.addEventListener("click", () => openThreads(null));
  cbar.querySelector('[data-act="done"]').addEventListener("click", () => setCommentMode(false));
  cbar.querySelector('[data-act="threads"]').addEventListener("click", () => openThreads(null));

  // composer (popover on desktop, sheet on phone)
  let composer = null;
  function closeComposer() { if (composer) { const c = composer; composer = null; c.close(); } pending.hidden = true; }

  // opts.prefill: start the text box with this (a right-list mark asking "what?"). With no rect (a quick-reply tap sends none) the
  // composer sits mid-page and there is no dotted outline, since nothing was picked by position.
  function openComposer(anchor, rect, opts) {
    opts = opts || {};
    closeComposer();
    anchor = Object.assign({}, anchor, { version: S.item.current_version });
    const fr = frame.getBoundingClientRect();
    rect = rect ? cleanRect(rect) : { x: fr.width * 0.1, y: fr.height * 0.35, width: fr.width * 0.8, height: 44 };
    const r = { left: fr.left + rect.x, top: fr.top + rect.y, width: rect.width, height: rect.height };
    r.right = r.left + r.width; r.bottom = r.top + r.height;
    // dotted outline over the picked element while writing (numbers only: nothing from the frame is parsed as CSS)
    const sr = stage.getBoundingClientRect();
    if (opts.prefill) pending.hidden = true;
    else { setBox(pending, r.left - sr.left, r.top - sr.top, r.width, r.height); pending.hidden = false; }
    const label = (anchor.text || anchor.selector || "this element").replace(/\s+/g, " ").slice(0, 70);
    const form = buildComposer({ label, prefill: opts.prefill, onCancel: () => closeComposer(), onPost: async (text, send, btn) => {
      btn.disabled = true;
      try {
        const res = await api.addComment(id, { anchor, body: text, send_to_agent: send });
        if (send) markHintSeen();
        mergeThread(res.thread); trackJob(res.job);
        closeComposer();
        toast(send ? "Sent to Hermes" : "Comment added");
        if (isWide() && S.panelOpen) selectThread(res.thread.id, false);
      } catch (e) { btn.disabled = false; toast(e.detail || "Couldn't post that comment."); }
    } });
    if (isPhone()) {
      const sh = openSheet({ title: "Comment", className: "sheet-composer", render: (b) => b.append(form.el), onClose: () => { if (composer && composer.sheet === sh) { composer = null; pending.hidden = true; } } });
      composer = { sheet: sh, close: () => sh.close() };
      if (opts.prefill) focusEnd(form.el.querySelector("textarea"));
    } else {
      const virt = h("div", { class: "virt-anchor" });
      setBox(virt, r.left, r.top, Math.max(1, r.width), Math.max(1, r.height), "fixed");
      virt.style.pointerEvents = "none";
      document.body.append(virt);
      const pop = openPopover(virt, (el) => { el.classList.add("composer"); el.append(form.el); }, { role: "dialog", className: "composer-pop", focusFirst: false, place: (el, rr) => {
        const sr = stage.getBoundingClientRect(), w = el.offsetWidth, hh = el.offsetHeight, vh = window.innerHeight, g = 12;
        const clampTop = (t) => Math.round(Math.max(sr.top + 8, Math.min(t, vh - hh - 8)));
        const cx = rr.left + (typeof anchor.xpct === "number" ? anchor.xpct : 0.5) * rr.width;
        if (rr.width < sr.width * 0.4 && rr.right + g + w <= sr.right - 8) { el.style.left = Math.round(rr.right + g) + "px"; el.style.top = clampTop(rr.top) + "px"; }
        else if (rr.width < sr.width * 0.4 && rr.left - g - w >= sr.left + 8) { el.style.left = Math.round(rr.left - g - w) + "px"; el.style.top = clampTop(rr.top) + "px"; }
        else {
          // wide element: sit just under the click point, not centred on the whole element
          const left = Math.round(Math.max(sr.left + 8, Math.min(cx - 40, sr.right - w - 8)));
          let top = rr.bottom + g; if (top + hh > vh - 8) top = rr.top - g - hh;
          el.style.left = left + "px"; el.style.top = clampTop(top) + "px";
        }
      }, restoreFocus: false, onClose: () => { virt.remove(); if (composer && composer.pop === pop) { composer = null; pending.hidden = true; } } });
      composer = { pop, close: () => pop.close() };
      const pta = pop.el.querySelector("textarea");
      if (opts.prefill) focusEnd(pta); else pta.focus();
    }
  }
  function focusEnd(ta) { if (!ta) return; const go = () => { try { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); } catch (_) {} }; go(); setTimeout(go, 60); }

  function buildComposer({ label, prefill, onCancel, onPost }) {
    const ta = h("textarea", { class: "field", rows: "3", placeholder: prefill ? "Say what it was" : "Describe what to change, or ask a question", "aria-label": "Comment", maxlength: "4000" });
    if (prefill) ta.value = prefill;
    const send = h("input", { type: "checkbox", checked: true, id: "snd" + Math.random().toString(36).slice(2, 6) });
    const post = h("button", { class: "btn primary", type: "button", text: "Post", "data-act": "post" });
    const submit = () => { const t = ta.value.trim(); if (!t) { ta.focus(); return; } onPost(t, send.checked, post); };
    post.addEventListener("click", submit);
    ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); } else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onCancel(); } });
    const el = h("div", { class: "composer-form" },
      h("div", { class: "composer-on muted small", text: "On: " + label }),
      ta,
      h("label", { class: "check", for: send.id }, send, h("span", { text: "Send to Hermes" })),
      hintSeen() ? null : h("p", { class: "hint small muted", "data-hint": "send", text: SEND_HINT }),
      h("div", { class: "btn-row" }, h("button", { class: "btn", type: "button", text: "Cancel", onclick: onCancel }), post));
    return { el };
  }

  // ---------- threads ----------
  function mergeThread(t) {
    if (!t) return;
    const i = S.threads.findIndex((x) => x.id === t.id);
    if (i >= 0) S.threads[i] = t; else S.threads.push(t);
    paintAll();
  }
  function paintAll() { paintBar(); paintBanners(); sendPins(); if (S.panelEl) renderPanel(); }

  async function refreshThreads() {
    try { const r = await api.comments(id); S.threads = r.threads || []; paintAll(); } catch (_) {}
  }

  const jobsRunning = (tid) => { for (const j of S.jobs.values()) if (j.thread_id === tid && (j.status === "queued" || j.status === "running")) return j; return null; };
  // how many other requests are in front of this job (server value from /poll, else position in what we know)
  function jobAhead(j) {
    if (j.status !== "queued") return 0;
    if (typeof j.ahead === "number") return j.ahead;
    let n = 0;
    for (const o of S.jobs.values()) { if (o.id === j.id) break; if (o.status === "queued" || o.status === "running") n += 1; }
    return n;
  }
  function jobLabel(j) {
    const n = jobAhead(j);
    return j.status === "queued" && n > 0 ? "Queued behind " + n + " other request" + (n === 1 ? "" : "s") : "Hermes is working…";
  }
  async function cancelJob(j) {
    try {
      const r = await api.cancelJob(id, j.id);
      S.jobs.set(r.id, r);
      toast("Cancelled");
      renderPanel();
    } catch (e) { toast(e.status === 409 ? "That request already started." : (e.detail || "Couldn't cancel.")); tick(true); }
  }
  const SEND_HINT = "Hermes replies here and can edit the page";
  const hintSeen = () => { try { return localStorage.getItem("ah.sendHint") === "1"; } catch (_) { return true; } };
  const markHintSeen = () => { try { localStorage.setItem("ah.sendHint", "1"); } catch (_) {} };

  function trackJob(job) {
    if (!job || !job.id) return;
    S.jobs.set(job.id, job);
    if (S.panelEl) renderPanel();
    const t = setInterval(async () => {
      if (!S.alive) { clearInterval(t); return; }
      try {
        const j = await api.job(id, job.id);
        const prev = S.jobs.get(j.id) || {};
        S.jobs.set(j.id, Object.assign({}, prev, j, j.status === "queued" ? {} : { ahead: 0 }));
        if (j.status !== "queued" && j.status !== "running") {
          clearInterval(t); timers.delete(t);
          await refreshThreads();
          tick(true);
        } else if (S.panelEl) renderPanel();
      } catch (e) { if (e.status === 404) { clearInterval(t); timers.delete(t); } }
    }, 2000);
    timers.add(t);
  }

  function selectThread(tid, focusFrame) {
    S.selected = tid;
    const t = S.threads.find((x) => x.id === tid);
    if (t) { S.tab = t.anchor ? "comments" : "ask"; S.askTarget = !t.anchor && t.status === "open" ? tid : null; }
    sendPins(); // the active pin lifts and gets a ring
    if (S.panelEl) {
      renderPanel();
      const el = S.panelEl.querySelector(`.thread[data-tid="${CSS.escape(tid)}"]`);
      if (el) el.scrollIntoView({ block: "nearest" });
    }
    if (focusFrame && t && t.anchor) post("focus", { tid });
  }
  function deselectThread() { S.selected = null; S.askTarget = null; sendPins(); renderPanel(); }

  function openThreads(tid, fromPin, tab) {
    const want = tid && S.threads.find((t) => t.id === tid);
    if (want && want.status === "resolved" && want.anchor && !S.showResolved) { S.showResolved = true; sendPins(); }
    if (tab) S.tab = tab;
    if (isWide()) { S.panelOpen = true; syncPanel(); }
    else if (!S.panelEl || !S.panelEl.isConnected) {
      const sh = openSheet({ title: "", ariaLabel: "Comments", className: "sheet-threads", focus: false, render: (b) => { S.panelEl = b; }, onClose: () => { S.panelEl = null; S.panelSheet = null; } });
      S.panelSheet = sh;
      sh && renderPanel();
    }
    if (tid) selectThread(tid, !fromPin);
    else renderPanel();
  }

  // "+N" badge: a small list of the threads stacked on one element
  function openClusterList(tids, rect) {
    const nums = numbered();
    const items = tids.map((tid) => S.threads.find((t) => t.id === tid)).filter(Boolean);
    const build = (el, close) => el.append(
      h("div", { class: "cluster-title", text: items.length + " comments on this element" }),
      h("ul", { class: "cluster-list" }, items.map((t) => h("li", {}, h("button", { class: "cluster-item", type: "button", "data-tid": t.id, onclick: () => { close(); openThreads(t.id, false); } },
        h("span", { class: "tnum", text: String(nums.get(t.id) || "") }),
        h("span", { class: "grow", text: (t.messages[0] && t.messages[0].body) || "" }))))));
    if (isPhone()) { openSheet({ title: items.length + " comments here", className: "sheet-cluster", render: (b, { close }) => build(b, close) }); return; }
    const fr = frame.getBoundingClientRect();
    rect = cleanRect(rect);
    const virt = h("div", { class: "virt-anchor" });
    setBox(virt, fr.left + rect.x, fr.top + rect.y, rect.width || 26, rect.height || 26, "fixed");
    virt.style.pointerEvents = "none";
    document.body.append(virt);
    openPopover(virt, (el, { close }) => { el.classList.add("cluster-pop"); build(el, close); }, { role: "dialog", className: "cluster-pop-wrap", onClose: () => virt.remove(), restoreFocus: false });
  }

  const panelTab = (key, label, count) => h("button", { class: "seg-b" + (S.tab === key ? " on" : ""), type: "button", role: "tab", "aria-selected": String(S.tab === key), "data-tab": key, onclick: () => { if (S.tab !== key) { S.tab = key; S.selected = null; S.askTarget = null; sendPins(); renderPanel(); } } },
    label, count ? h("span", { class: "count", text: String(count) }) : null);

  function renderPanel() {
    const host = S.panelEl; if (!host || !host.isConnected) return;
    const ae = document.activeElement;
    const keep = ae && host.contains(ae) && ae.dataset && ae.dataset.draft ? { key: ae.dataset.draft, a: ae.selectionStart, b: ae.selectionEnd } : null;
    const nums = numbered();
    const anchored = S.threads.filter((t) => t.anchor), page = S.threads.filter((t) => !t.anchor);
    const open = anchored.filter((t) => t.status === "open");   // in pin order: 1, 2, 3 ...
    const resolved = anchored.filter((t) => t.status === "resolved");

    const head = h("div", { class: "panel-head" },
      h("div", { class: "seg panel-tabs", role: "tablist", "aria-label": "Comments and questions" }, panelTab("comments", "Comments", open.length), panelTab("ask", "Ask", 0)),
      isWide()
        ? h("button", { class: "icon-btn", type: "button", "aria-label": "Close comments", "data-act": "close-panel", onclick: () => { setCommentMode(false); S.panelOpen = false; syncPanel(); }, html: icon("close") })
        : h("button", { class: "icon-btn", type: "button", "aria-label": "Close", "data-act": "close-sheet", onclick: () => { if (S.panelSheet) S.panelSheet.close(); }, html: icon("close") }));

    let content;
    if (S.tab === "ask") {
      const target = S.askTarget && S.threads.find((t) => t.id === S.askTarget && t.status === "open");
      const chip = target ? h("div", { class: "reply-chip" }, h("span", { class: "grow small muted", text: "Replying to “" + String((target.messages[0] || {}).body || "").replace(/\s+/g, " ").slice(0, 48) + "”" }),
        h("button", { class: "icon-btn tiny", type: "button", "aria-label": "Start a new question instead", "data-act": "ask-new", onclick: () => { S.askTarget = null; S.selected = null; sendPins(); renderPanel(); }, html: icon("close", 16) })) : null;
      const ask = h("div", { class: "ask" }, chip,
        textareaDraft("ask", target ? "Reply to Hermes" : "Ask about this page", 2),
        h("button", { class: "btn small primary", type: "button", "data-act": "ask", text: target ? "Reply" : "Ask Hermes", onclick: (e) => sendAsk(e.currentTarget, target) }));
      const pageOpen = page.filter((t) => t.status === "open").reverse(), pageDone = page.filter((t) => t.status === "resolved").reverse();
      const ordered = pageOpen.concat(S.showResolvedAsks ? pageDone : []);
      const empty = !ordered.length ? h("div", { class: "empty small-empty", "data-empty": "ask" }, h("p", { class: "muted", text: "Ask Hermes about the whole page. Questions and answers show up here." })) : null;
      const doneToggle = pageDone.length ? h("div", { class: "panel-sub" }, h("label", { class: "switch", title: "Show answered and resolved questions" }, h("input", { type: "checkbox", checked: S.showResolvedAsks, "data-act": "show-resolved-asks", onchange: (e) => { S.showResolvedAsks = e.target.checked; renderPanel(); } }), h("span", { class: "switch-ui" }), h("span", { class: "small", text: "Show resolved (" + pageDone.length + ")" }))) : null;
      content = [ask, doneToggle, h("div", { class: "threads" }, ordered.map((t) => threadCard(t, null)), empty)];
    } else {
      const toggle = h("label", { class: "switch", title: "Show resolved threads" }, h("input", { type: "checkbox", checked: S.showResolved, "data-act": "show-resolved", onchange: (e) => { S.showResolved = e.target.checked; sendPins(); renderPanel(); } }), h("span", { class: "switch-ui" }), h("span", { class: "small", text: "Show resolved" + (resolved.length ? " (" + resolved.length + ")" : "") }));
      const list = open.concat(S.showResolved ? resolved : []);
      const empty = !list.length ? h("div", { class: "empty small-empty", "data-empty": "threads" },
        h("p", { class: "muted", text: anchored.length ? "No open comments. Nice." : (S.commentMode ? "Click anything on the page to leave a comment." : "No comments yet. Turn on Comment, then click anything on the page.") })) : null;
      content = [h("div", { class: "panel-sub" }, toggle), h("div", { class: "threads" }, list.map((t) => threadCard(t, nums.get(t.id))), empty)];
    }
    host.replaceChildren(head, ...content.filter(Boolean));
    if (keep) { const el = host.querySelector(`[data-draft="${CSS.escape(keep.key)}"]`); if (el) { el.focus({ preventScroll: true }); try { el.setSelectionRange(keep.a, keep.b); } catch (_) {} } }
  }

  async function sendAsk(btn, target) {
    const t = (S.drafts.ask || "").trim(); if (!t) return;
    btn.disabled = true;
    try {
      const r = target ? await api.reply(id, target.id, { body: t, send_to_agent: true }) : await api.addComment(id, { anchor: null, body: t, send_to_agent: true });
      S.drafts.ask = "";
      mergeThread(r.thread); trackJob(r.job); selectThread(r.thread.id, false);
    } catch (er) { btn.disabled = false; toast(er.detail || "Couldn't send that."); }
  }

  function textareaDraft(key, placeholder, rows) {
    const ta = h("textarea", { class: "field", rows: String(rows || 2), placeholder, "aria-label": placeholder, "data-draft": key });
    ta.value = S.drafts[key] || "";
    ta.addEventListener("input", () => { S.drafts[key] = ta.value; });
    ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); ta.closest(".ask, .reply")?.querySelector('button[data-act="ask"], button[data-act="reply"]')?.click(); } });
    return ta;
  }

  function messageEl(m) {
    const mine = m.author !== "hermes";
    return h("div", { class: "msg " + (mine ? "me" : "hermes") },
      h("div", { class: "msg-head" }, h("strong", { text: mine ? "You" : "Hermes" }), h("span", { class: "muted small", text: ago(m.ts) })),
      mine ? h("div", { class: "msg-body", text: m.body }) : markdownEl(m.body, "msg-body md"));
  }

  function threadCard(t, n) {
    const first = t.messages[0] || { body: "" };
    const last = t.messages[t.messages.length - 1] || first;
    const sel = S.selected === t.id;
    const working = jobsRunning(t.id);
    const orphan = t.anchor && S.positions.has(t.id) && S.positions.get(t.id) == null && t.status === "open";
    const oldV = t.anchor && t.anchor.version && S.item && t.anchor.version < S.item.current_version;
    const ctxText = t.kind === "decisions" ? "Decisions sent from the page" : t.anchor ? (t.anchor.text ? "On “" + String(t.anchor.text).replace(/\s+/g, " ").slice(0, 36) + "”" : "") : "About this page";
    // collapsed row: the thread's first message as its title, then who spoke last, a one-line preview of that
    // message and how many replies there are
    const replies = Math.max(0, t.messages.length - 1);
    const who = last.author === "hermes" ? "Hermes" : "You";
    const preview = String(last.body || "").replace(/\s+/g, " ").trim().slice(0, 70);
    const meta = replies ? who + ": " + preview + " · " + replies + (replies === 1 ? " reply" : " replies") : who + " · " + ago(first.ts);
    const sub = working && !sel
      ? h("span", { class: "working" }, h("span", { class: "spinner sm" }), jobLabel(working))
      : sel ? ctxText : h("span", { class: "thead-line", text: meta });
    const head = h("button", { class: "thread-head", type: "button", "aria-expanded": String(sel), onclick: () => (S.selected === t.id ? deselectThread() : selectThread(t.id, true)) },
      h("span", { class: "tnum" + (t.anchor ? "" : " page") + (oldV ? " old" : ""), html: t.anchor ? "" : icon("doc", 14), text: t.anchor ? String(n) : null }),
      h("span", { class: "thead-main" },
        // when expanded the first message is shown below as a message, so it is not repeated as a title
        sel ? null : h("span", { class: "thead-text", text: first.body }),
        h("span", { class: "thead-sub muted small" }, sub,
          orphan ? h("span", { class: "chip warn", text: "Element changed" }) : null,
          oldV ? h("span", { class: "chip", title: "This comment was left on an older version", text: "on v" + t.anchor.version }) : null)),
      t.status === "resolved" ? h("span", { class: "chip ok", text: "Resolved" }) : null);
    const card = h("div", { class: "thread" + (sel ? " selected" : "") + (t.status === "resolved" ? " resolved" : ""), data: { tid: t.id } }, head);
    if (sel) {
      const inlineReply = t.anchor && t.status === "open";
      const quote = t.anchor && t.anchor.text ? String(t.anchor.text).replace(/\s+/g, " ").trim().slice(0, 80) : "";
      card.append(h("div", { class: "thread-body" },
        quote ? h("div", { class: "thread-quote muted small", "data-quote": "anchor", text: "“" + quote + "”" }) : null,
        t.messages.map(messageEl),
        working ? h("div", { class: "working-line", role: "status" }, h("span", { class: "spinner sm" }), h("span", { text: jobLabel(working) }),
          working.status === "queued" && jobAhead(working) > 0 ? h("button", { class: "link-small", type: "button", "data-act": "cancel-job", text: "Cancel", onclick: () => cancelJob(working) }) : null) : null,
        inlineReply ? h("div", { class: "reply" },
          textareaDraft(t.id, "Reply", 2),
          h("div", { class: "reply-row" },
            h("label", { class: "check small" }, h("input", { type: "checkbox", checked: S.drafts["snd" + t.id] !== false, "data-snd": t.id, onchange: (e) => { S.drafts["snd" + t.id] = e.target.checked; } }), h("span", { text: "Send to Hermes" })),
            h("button", { class: "btn small primary", type: "button", "data-act": "reply", text: "Reply", onclick: (e) => replyTo(t, e.currentTarget) })),
          hintSeen() ? null : h("p", { class: "hint small muted", "data-hint": "send", text: SEND_HINT })) : null,
        h("div", { class: "thread-actions" },
          t.status === "open"
            ? h("button", { class: "btn small", type: "button", "data-act": "resolve", text: "Resolve", onclick: () => setStatus(t, "resolved") })
            : h("button", { class: "btn small", type: "button", "data-act": "reopen", text: "Reopen", onclick: () => setStatus(t, "open") }))));
    }
    return card;
  }

  async function replyTo(t, btn) {
    const text = (S.drafts[t.id] || "").trim(); if (!text) return;
    btn.disabled = true;
    try {
      const send = S.drafts["snd" + t.id] !== false;
      const r = await api.reply(id, t.id, { body: text, send_to_agent: send });
      S.drafts[t.id] = "";
      if (send) markHintSeen();
      mergeThread(r.thread); trackJob(r.job);
    } catch (e) { btn.disabled = false; toast(e.detail || "Couldn't send that reply."); }
  }

  async function setStatus(t, status) {
    try {
      const r = await api.setThread(id, t.id, status);
      if (status === "resolved" && S.selected === t.id) { S.selected = null; S.askTarget = null; }
      mergeThread(r.thread);
      if (status === "resolved") toast("Thread resolved", { action: { label: "Undo", fn: () => setStatus(r.thread, "open") } });
    } catch (e) { toast(e.detail || "Couldn't update the thread."); }
  }

  // ---------- poll / live reload ----------
  let ticking = false;
  async function tick(force) {
    if (!S.item || ticking || (document.visibilityState !== "visible" && !force)) return;
    ticking = true;
    try {
      const p = await api.poll(id);
      if (!S.alive) return;
      const sig = p.current_version + "|" + p.open_comments + "|" + (p.jobs || []).map((j) => j.id + j.status).join(",");
      let jobsChanged = false;
      for (const j of p.jobs || []) { const o = S.jobs.get(j.id); if (!o || o.status !== j.status || o.ahead !== j.ahead) { S.jobs.set(j.id, Object.assign({}, o || {}, j)); jobsChanged = true; } }
      // jobs we thought were running but the server no longer lists as active: finished elsewhere
      for (const [jid, j] of S.jobs) if ((j.status === "queued" || j.status === "running") && !(p.jobs || []).some((x) => x.id === jid)) { S.jobs.set(jid, Object.assign({}, j, { status: "done" })); }
      if (p.current_version !== S.latestSeen) {
        const was = S.latestSeen; S.latestSeen = p.current_version;
        S.item = await api.item(id);
        if (S.del) refreshDel();
        if (!S.version) { setFrame(true); toast("Updated to v" + p.current_version); }
        else toast("A newer version (v" + p.current_version + ") is available");
        paintBar();
        refreshThreads();
      } else if (sig !== S.sig) {
        if (S.sig) { const tid = null; await refreshThreads(); }
        S.item.updated_at = p.updated_at || S.item.updated_at;
        S.item.open_comments = p.open_comments;
        paintBar();
      }
      S.sig = sig;
      if (S.del && ++S.dn % 5 === 0) refreshDel();
      if (jobsChanged && S.panelEl) renderPanel();
      subEl.textContent = S.version ? "Viewing v" + S.version + " of " + S.item.current_version : edited(S.item.updated_at) + " · v" + S.item.current_version;
    } catch (_) { /* transient: next tick retries */ } finally { ticking = false; }
  }
  on(document, "visibilitychange", () => { if (document.visibilityState === "visible") tick(true); });

  // ---------- menu / share / present ----------
  function ctxFor() {
    return {
      item: S.item, where: "viewer", version: S.version,
      navigate: app.navigate,
      changed: (it) => { S.item = Object.assign({}, S.item, it); applyInstallMeta(S.item); paintBar(); if (S.del) refreshDel(); },
      refresh: () => { tick(true); S.latestSeen = S.item.current_version; setFrame(true); refreshThreads(); toast("Refreshed"); },
      flag: flagOK ? () => flagScreen({ kind: "item", id, title: S.item.title, frame, protocol: "item", version: S.version || S.item.current_version, dataTime: S.item.updated_at }) : undefined,
      rename: multi() ? undefined : startRename,   // several pages: the bar's title is the deliverable's, so a page renames in a sheet
      moved: (d) => app.navigate(deliverableHash(d.id, id), true),
      removed: () => app.navigate(multi() ? deliverableHash(S.del.id) : "#/", true),
      restoredTo: () => app.navigate("#/a/" + encodeURIComponent(id), true),
    };
  }
  let flagOK = false;
  flagAvailable().then((ok) => { flagOK = ok; });   // false on a server without the screen-feedback route: the menu item stays hidden
  const openMore = (anchor) => { if (S.item) openItemMenu(anchor, Object.assign(ctxFor(), { restored: () => app.navigate("#/a/" + encodeURIComponent(id), true) })); };
  moreBtn.addEventListener("click", () => openMore(moreBtn));
  footMore.addEventListener("click", () => openMore(footMore));
  shareBtn.addEventListener("click", () => { if (S.item) shareSheet(ctxFor()); });
  presentBtn.addEventListener("click", () => present(!S.presenting));

  async function present(on) {
    if (on === S.presenting) return;
    S.presenting = on;
    view.classList.toggle("presenting", on);
    exitPresent.hidden = !on;
    if (on) {
      closeComposer(); if (S.commentMode) setCommentMode(false);
      let real = false;
      try { if (stage.requestFullscreen) await stage.requestFullscreen(); else if (stage.webkitRequestFullscreen) stage.webkitRequestFullscreen(); } catch (_) {}
      await new Promise((r) => setTimeout(r, 60));
      real = !!(document.fullscreenElement || document.webkitFullscreenElement);
      view.classList.toggle("fake-fs", !real);
      setTimeout(() => { try { frame.focus(); } catch (_) {} }, 50);
    } else {
      view.classList.remove("fake-fs");
      if (document.fullscreenElement) { try { await document.exitFullscreen(); } catch (_) {} }
    }
  }
  on(document, "fullscreenchange", () => { if (!document.fullscreenElement && S.presenting) present(false); });
  exitPresent.addEventListener("click", () => present(false));

  // ---------- keys ----------
  on(document, "keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target;
    if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
    if (document.querySelector(".sheet")) return;
    if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && multi() && !S.commentMode && !S.presenting && !e.shiftKey && !(t && t.closest && t.closest(".page-tabs"))) { e.preventDefault(); stepPage(e.key === "ArrowRight" ? 1 : -1); return; }
    if (e.key === "c" && !S.version && S.item) { e.preventDefault(); setCommentMode(!S.commentMode, false, e.isTrusted); }
    else if (e.key === "p" && S.item) { e.preventDefault(); present(!S.presenting); }
  });

  on(window, "resize", () => { if (S.alive) { if (isWide() !== (S.panelEl === panel) && (S.commentMode || S.panelOpen)) { S.panelEl = null; syncPanel(); } syncFoot(); } });

  syncFoot();
  load();

  function this_onEscape() { return api2.onEscape(); }
  const api2 = {
    onEscape() {
      if (S.presenting) { present(false); return true; }
      if (composer) { closeComposer(); return true; }
      if (S.commentMode) { setCommentMode(false); return true; }
      if (S.panelOpen && isWide()) { S.panelOpen = false; syncPanel(); return true; }
      return false;
    },
    unmount() {
      S.alive = false;
      timers.forEach((t) => clearInterval(t));
      cleanups.forEach((f) => f());
      clearTimeout(lt);
      document.documentElement.classList.remove("has-cbar");
      closeComposer(); closePopover();
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      resetInstallMeta();
    },
  };
  return api2;
}
