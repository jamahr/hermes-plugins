// UI primitives: toast, sheets (bottom sheet on phone, dialog on desktop), popovers, confirm.
import { h, $$, ic } from "./util.js";

export const isPhone = () => window.matchMedia("(max-width: 639px)").matches;
export const isWide = () => window.matchMedia("(min-width: 900px)").matches;

// ---------- toast ----------
let toastEl, toastTimer;
export function toast(msg, opts) {
  opts = opts || {};
  if (!toastEl) {
    toastEl = h("div", { id: "toast", role: "status", "aria-live": "polite" });
    document.body.append(toastEl);
  }
  clearTimeout(toastTimer);
  const hide = () => { toastEl.classList.remove("show"); };
  toastEl.replaceChildren(h("span", { class: "toast-msg", text: msg }));
  if (opts.action) {
    toastEl.append(h("button", { class: "toast-action", type: "button", text: opts.action.label, onclick: () => { hide(); opts.action.fn(); } }));
  }
  toastEl.classList.toggle("has-action", !!opts.action);
  toastEl.classList.add("show");
  // Placement never covers a title. Desktop viewer: the bar's empty middle (so it never lands on the page), else just
  // under the bar. Hub: top-centre. Phone: above the bottom safe area when no sheet is open, else under the bar.
  const inViewer = document.documentElement.classList.contains("in-viewer");
  const order = isPhone() ? (sheetOpen() ? ["pos-under"] : ["at-bottom", "pos-under"])
    : inViewer ? ["pos-bar", "pos-under", "at-bottom"] : ["", "at-bottom"];
  const apply = (cls) => { toastEl.classList.remove("pos-bar", "pos-under", "at-bottom"); if (cls) toastEl.classList.add(cls); };
  const covers = () => {
    const t = toastEl.getBoundingClientRect();
    const hit = (r) => r.width > 1 && r.height > 1 && r.left < t.right && r.right > t.left && r.top < t.bottom && r.bottom > t.top;
    const textHit = (e) => { const g = document.createRange(); g.selectNodeContents(e); return Array.from(g.getClientRects()).some(hit); };
    const titles = isPhone() && !inViewer ? ".hub h1" : ".card-title, .space-title, .arch-title, .vt-name, .vt-sub, .hub h1";
    return Array.from(document.querySelectorAll(titles)).some(textHit)
      || Array.from(document.querySelectorAll(".vbar .tb")).some((e) => hit(e.getBoundingClientRect()));
  };
  const free = order.find((cls) => { apply(cls); return !covers(); });
  apply(free === undefined ? order[0] : free);
  toastTimer = setTimeout(hide, opts.ms || (opts.action ? 5000 : 2200));
}

// ---------- on-screen keyboard (iOS): lift sheets above it ----------
function trackKeyboard() {
  const vv = window.visualViewport;
  if (!vv) return;
  const set = () => {
    const kb = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    document.documentElement.style.setProperty("--kb", kb > 80 ? kb + "px" : "0px");
  };
  vv.addEventListener("resize", set);
  vv.addEventListener("scroll", set);
  set();
}
trackKeyboard();

// ---------- sheets ----------
const stack = [];
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function openSheet(opts) {
  opts = opts || {};
  const prev = document.activeElement;
  const backdrop = h("div", { class: "sheet-backdrop" });
  const closeBtn = h("button", { class: "icon-btn sheet-x", type: "button", "aria-label": "Close", html: ic("close").innerHTML });
  const titleId = "sh" + Math.random().toString(36).slice(2, 7);
  const head = h("div", { class: "sheet-head" },
    h("div", { class: "grab", "aria-hidden": "true" }),
    h("div", { class: "sheet-title-row" },
      opts.back ? h("button", { class: "icon-btn", type: "button", "aria-label": "Back", onclick: opts.back, html: ic("back").innerHTML }) : null,
      h("h2", { class: "sheet-title", id: titleId, text: opts.title || "" }),
      closeBtn));
  const body = h("div", { class: "sheet-body" });
  const sheet = h("div", { class: "sheet " + (opts.className || ""), role: "dialog", "aria-modal": "true", "aria-labelledby": opts.ariaLabel ? null : titleId, "aria-label": opts.ariaLabel || null, tabindex: "-1" }, head, body);
  if (opts.title == null || opts.title === "") head.classList.add("no-title");
  const entry = { sheet, close };
  let closed = false;

  function close(result) {
    if (closed) return;
    closed = true;
    const i = stack.indexOf(entry);
    if (i >= 0) stack.splice(i, 1);
    sheet.classList.add("out");
    backdrop.classList.add("out");
    setTimeout(() => { sheet.remove(); backdrop.remove(); }, 140);
    if (prev && prev.isConnected && prev.focus) { try { prev.focus({ preventScroll: true }); } catch (_) {} }
    if (opts.onClose) opts.onClose(result);
  }
  entry.close = close;
  closeBtn.addEventListener("click", () => close());
  backdrop.addEventListener("click", () => close());
  sheet.addEventListener("keydown", (e) => {
    if (e.key !== "Tab") return;
    const f = $$(FOCUSABLE, sheet).filter((x) => x.offsetParent !== null);
    if (!f.length) { e.preventDefault(); return; }
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && (document.activeElement === first || document.activeElement === sheet)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });

  // drag the grab area down to dismiss (phone)
  let y0 = null;
  head.addEventListener("pointerdown", (e) => { if (!isPhone() || e.target.closest("button")) return; y0 = e.clientY; head.setPointerCapture(e.pointerId); sheet.style.transition = "none"; });
  head.addEventListener("pointermove", (e) => { if (y0 == null) return; sheet.style.transform = "translateY(" + Math.max(0, e.clientY - y0) + "px)"; });
  const end = (e) => {
    if (y0 == null) return;
    const dy = e.clientY - y0; y0 = null; sheet.style.transition = "";
    if (dy > 90) close(); else sheet.style.transform = "";
  };
  head.addEventListener("pointerup", end);
  head.addEventListener("pointercancel", end);

  document.body.append(backdrop, sheet);
  if (opts.render) opts.render(body, { close, sheet, setTitle: (t) => { sheet.querySelector(".sheet-title").textContent = t; } });
  stack.push(entry);
  requestAnimationFrame(() => {
    if (opts.focus === false) { try { sheet.focus({ preventScroll: true }); } catch (_) {} }
    else {
      const target = (opts.focusSel && sheet.querySelector(opts.focusSel)) || sheet.querySelector("textarea, input:not([type=file]):not([type=checkbox])") || sheet.querySelector(".sheet-body " + FOCUSABLE.split(", ").join(", .sheet-body ")) || sheet;
      try { target.focus({ preventScroll: true }); } catch (_) {}
    }
  });
  return entry;
}

export function closeTopSheet() {
  const top = stack[stack.length - 1];
  if (!top) return false;
  top.close();
  return true;
}
export const sheetOpen = () => stack.length > 0;

export function confirmSheet({ title, body, confirmLabel, danger }) {
  return new Promise((resolve) => {
    let answered = false;
    const done = (v, close) => { answered = true; resolve(v); close(); };
    openSheet({
      title,
      className: "sheet-sm",
      onClose: () => { if (!answered) resolve(false); },
      render: (el, { close }) => {
        el.append(h("p", { class: "sheet-text", text: body }),
          h("div", { class: "btn-row" },
            h("button", { class: "btn", type: "button", text: "Cancel", onclick: () => done(false, close) }),
            h("button", { class: "btn " + (danger ? "danger" : "primary"), type: "button", text: confirmLabel || "Confirm", "data-confirm": "1", onclick: () => done(true, close) })));
      },
      focusSel: "[data-confirm]",
    });
  });
}

// ---------- popover (desktop menus, comment composer) ----------
let activePop = null;
export function closePopover() { if (activePop) { activePop.close(); } }

export function placeNear(el, rect, { gap = 8, prefer = "below", margin = 10 } = {}) {
  const vw = window.innerWidth, vh = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  const w = el.offsetWidth, hgt = el.offsetHeight;
  let left = rect.left + rect.width / 2 - w / 2;
  left = Math.max(margin, Math.min(left, vw - w - margin));
  let top;
  const below = rect.bottom + gap, above = rect.top - gap - hgt;
  if (prefer === "below") top = below + hgt + margin <= vh ? below : above >= margin ? above : Math.max(margin, Math.min(below, vh - hgt - margin));
  else top = above >= margin ? above : below + hgt + margin <= vh ? below : Math.max(margin, Math.min(below, vh - hgt - margin));
  el.style.left = Math.round(left) + "px";
  el.style.top = Math.round(top) + "px";
}

export function openPopover(anchor, build, opts) {
  closePopover();
  opts = opts || {};
  const pop = h("div", { class: "pop " + (opts.className || ""), role: opts.role || "menu" });
  document.body.append(pop);
  const rect = () => anchor.getBoundingClientRect();
  const entry = { el: pop, close };
  function position() {
    const r = rect();
    if (opts.place) opts.place(pop, r);
    else if (opts.alignRight) {
      pop.style.left = "0px"; pop.style.top = "0px";
      const w = pop.offsetWidth, vw = window.innerWidth;
      let left = Math.min(Math.max(10, r.right - w), vw - w - 10);
      let top = r.bottom + 6;
      const vh = window.innerHeight;
      if (top + pop.offsetHeight + 10 > vh) top = Math.max(10, r.top - 6 - pop.offsetHeight);
      pop.style.left = left + "px"; pop.style.top = top + "px";
    } else placeNear(pop, r, { prefer: opts.prefer || "below" });
  }
  function close() {
    if (activePop !== entry) return;
    activePop = null;
    pop.remove();
    document.removeEventListener("pointerdown", onDown, true);
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("resize", position);
    if (opts.onClose) opts.onClose();
    if (anchor.isConnected && opts.restoreFocus !== false) { try { anchor.focus({ preventScroll: true }); } catch (_) {} }
  }
  const onDown = (e) => { if (!pop.contains(e.target) && !anchor.contains(e.target)) close(); };
  const onKey = (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (opts.role === "dialog") return;
    const items = $$('[role="menuitem"]:not([disabled])', pop);
    if (!items.length) return;
    const i = items.indexOf(document.activeElement);
    if (e.key === "ArrowDown") { e.preventDefault(); items[(i + 1) % items.length].focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
    else if (e.key === "Home") { e.preventDefault(); items[0].focus(); }
    else if (e.key === "End") { e.preventDefault(); items[items.length - 1].focus(); }
  };
  activePop = entry;
  build(pop, { close, reposition: position });
  position();
  document.addEventListener("pointerdown", onDown, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("resize", position);
  if (opts.focusFirst !== false) {
    const first = pop.querySelector('[role="menuitem"], textarea, input, button');
    if (first) first.focus({ preventScroll: true });
  }
  return entry;
}

export function copyText(text) {
  const fallback = () => {
    const ta = h("textarea", { style: "position:fixed;opacity:0;left:-999px" });
    ta.value = text; document.body.append(ta); ta.select();
    let ok = false; try { ok = document.execCommand("copy"); } catch (_) {}
    ta.remove(); return ok;
  };
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).then(() => true, () => fallback());
  return Promise.resolve(fallback());
}
