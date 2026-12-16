// Small helpers: DOM builder, time formatting, icons. No dependencies.

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const k of Object.keys(attrs)) {
      const v = attrs[k];
      if (v === false || v == null) continue;
      if (k === "class") el.className = v;
      else if (k === "html") el.innerHTML = v; // only ever called with static strings (icons)
      else if (k === "text") el.textContent = v;
      else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
      else if (k === "data") for (const d of Object.keys(v)) el.dataset[d] = v[d];
      else if (v === true) el.setAttribute(k, "");
      else el.setAttribute(k, v);
    }
  }
  append(el, kids);
  return el;
}

export function append(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k.nodeType ? k : document.createTextNode(String(k)));
  }
  return el;
}

export const $ = (sel, root) => (root || document).querySelector(sel);
export const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

export function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }

// ---------- time ----------
export function parseTs(ts) {
  if (!ts) return null;
  if (typeof ts === "number") return new Date(ts < 1e12 ? ts * 1000 : ts);
  const d = new Date(ts);
  return isNaN(d) ? null : d;
}

export function ago(ts) {
  const d = parseTs(ts);
  if (!d) return "";
  const s = Math.max(0, (Date.now() - d.getTime()) / 1000);
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return m + (m === 1 ? " min ago" : " min ago");
  const hr = Math.round(s / 3600);
  if (hr < 24) return hr + (hr === 1 ? " hour ago" : " hours ago");
  const dy = Math.round(s / 86400);
  if (dy < 14) return dy + (dy === 1 ? " day ago" : " days ago");
  return d.toLocaleDateString([], { month: "short", day: "numeric", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

export function edited(ts) {
  const a = ago(ts);
  return a === "just now" ? "Edited just now" : /ago$/.test(a) ? "Edited " + a : a ? "Edited " + a : "";
}

export function clock(ts) {
  const d = parseTs(ts);
  return d ? d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
}

// ---------- misc ----------
export function initials(title) {
  const w = String(title || "?").replace(/[^\p{L}\p{N}\s]/gu, " ").trim().split(/\s+/).filter(Boolean);
  if (!w.length) return "?";
  return (w.length === 1 ? w[0].slice(0, 2) : w[0][0] + w[1][0]).toUpperCase();
}

// a title short enough for a toast
export function short(title, n) { const t = String(title || "").replace(/\s+/g, " ").trim(); return t.length > (n || 28) ? t.slice(0, (n || 28) - 1) + "…" : t; }

export function hash(s) { let x = 0; for (const c of String(s)) x = (x * 31 + c.charCodeAt(0)) | 0; return Math.abs(x); }

export function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

export function parseHash(hashStr) {
  const raw = String(hashStr == null ? location.hash : hashStr).replace(/^#/, "") || "/";
  const qi = raw.indexOf("?");
  const path = (qi < 0 ? raw : raw.slice(0, qi)).replace(/\/+$/, "") || "/";
  const params = {};
  if (qi >= 0) for (const kv of raw.slice(qi + 1).split("&")) {
    if (!kv) continue;
    const i = kv.indexOf("=");
    try { params[decodeURIComponent(i < 0 ? kv : kv.slice(0, i))] = i < 0 ? "" : decodeURIComponent(kv.slice(i + 1).replace(/\+/g, " ")); } catch (_) {}
  }
  return { path, params };
}

// ---------- icons (24px grid, stroke) ----------
const P = {
  back: '<path d="M15 5l-7 7 7 7"/>',
  comment: '<path d="M4 5.5A2.5 2.5 0 016.5 3h11A2.5 2.5 0 0120 5.5v8a2.5 2.5 0 01-2.5 2.5H11l-4.5 4v-4h0A2.5 2.5 0 014 13.5z"/>',
  present: '<rect x="3" y="4.500" width="18" height="12.500" rx="2.500"/><path d="M10 8.500v5l4.200-2.500z" fill="currentColor"/><path d="M9 20.500h6"/>',
  share: '<path d="M12 15V3.5M7.5 8L12 3.5 16.5 8"/><path d="M5 12v6.5A1.5 1.5 0 006.5 20h11a1.5 1.5 0 001.5-1.5V12"/>',
  more: '<circle cx="5.5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
  link: '<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 00-5.7 0l-3 3A4 4 0 0011 18.7l1-1"/>',
  popout: '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v4.5A1.5 1.5 0 0116.5 20h-11A1.5 1.5 0 014 18.5v-11A1.5 1.5 0 015.5 6H10"/>',
  external: '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v4.5A1.5 1.5 0 0116.5 20h-11A1.5 1.5 0 014 18.5v-11A1.5 1.5 0 015.5 6H10"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.4 3.8 5.3 3.8 8.5S14.500 18.100 12 20.500C9.500 18.100 8.200 15.200 8.200 12S9.500 5.900 12 3.500z"/>',
  pin: '<path d="M14.500 3.500l6 6-2.500.8-3.200 3.200.4 4.100-1.400 1.400-3.700-3.700L5 20.500l-1-1 4.200-4.600-3.700-3.700 1.400-1.400 4.100.4 3.200-3.200z"/>',
  install: '<rect x="5" y="3" width="14" height="18" rx="3"/><path d="M12 8v6M9 11.500l3 3 3-3"/>',
  rename: '<path d="M4 20h4L19.500 8.500a2.100 2.100 0 00-3-3L5 17z"/><path d="M14.500 7.500l3 3"/>',
  image: '<rect x="3.500" y="4.500" width="17" height="15" rx="2.500"/><circle cx="9" cy="10" r="1.600"/><path d="M4 17l5-4.500 4 3.500 3-2.500 4.500 4"/>',
  copy: '<rect x="8.500" y="8.500" width="11" height="11" rx="2"/><path d="M15.500 8.500V6.500A2 2 0 0013.500 4.500h-7A2 2 0 004.500 6.500v7a2 2 0 002 2h2"/>',
  folder: '<path d="M3.500 7.500A2 2 0 015.500 5.500h4l2 2.500h7a2 2 0 012 2v7.500a2 2 0 01-2 2h-13a2 2 0 01-2-2z"/>',
  refresh: '<path d="M19.500 12a7.500 7.500 0 11-2.300-5.400"/><path d="M19.500 4.500v4h-4"/>',
  flag: '<path d="M5 21V4"/><path d="M5 4.500h11.500l-2.200 3.800 2.200 3.800H5"/>',
  feedback: '<path d="M4 5.500A2.500 2.500 0 016.500 3h11A2.500 2.500 0 0120 5.500v9a2.500 2.500 0 01-2.500 2.500H9.500L5 21v-4h-.5"/><path d="M12 7v4.500M12 13.800v.2"/>',
  archive: '<rect x="3.500" y="4.500" width="17" height="4.500" rx="1.500"/><path d="M5 9v8.500A2 2 0 007 19.500h10a2 2 0 002-2V9M10 13h4"/>',
  activity: '<path d="M3.500 12h4l2.500-6.500 4 13 2.500-6.500h4"/>',
  download: '<path d="M12 4v11M7.500 11L12 15.500 16.500 11"/><path d="M5 19.500h14"/>',
  chevron: '<path d="M9 5l7 7-7 7"/>',
  check: '<path d="M5 12.500l4.500 4.500L19 7.500"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="10.500" cy="10.500" r="6.500"/><path d="M15.500 15.500L20 20"/>',
  doc: '<path d="M7 3.500h7l4.500 4.500v11A1.500 1.500 0 0117 20.500H7A1.500 1.500 0 015.500 19V5A1.500 1.500 0 017 3.500z"/><path d="M14 3.500V8h4.500M8.500 13h7M8.500 16.500h5"/>',
  sparkle: '<path d="M12 3.500l1.800 5.200 5.200 1.800-5.200 1.800L12 17.500l-1.800-5.200L5 10.500l5.200-1.800z"/><path d="M18.500 16.500l.7 1.800 1.800.7-1.800.7-.7 1.800-.7-1.800-1.800-.7 1.800-.7z"/>',
  undo: '<path d="M9 7L4.500 11.500 9 16"/><path d="M5 11.500h8.500a5.500 5.500 0 010 11"/>',
  info: '<circle cx="12" cy="12" r="8.500"/><path d="M12 11v5M12 7.800v.2"/>',
  alert: '<path d="M12 4l9 15.500H3z"/><path d="M12 10v4.500M12 17v.2"/>',
  version: '<circle cx="12" cy="12" r="8.500"/><path d="M12 7.500V12l3 2"/>',
  bolt: '<path d="M13 3L5.500 13.500H12L11 21l7.500-10.500H12z"/>',
  fit: '<path d="M4 9V5.500A1.500 1.500 0 015.500 4H9M15 4h3.500A1.500 1.500 0 0120 5.500V9M20 15v3.500a1.500 1.500 0 01-1.500 1.500H15M9 20H5.500A1.500 1.500 0 014 18.500V15"/>',
  user: '<circle cx="12" cy="8.500" r="3.500"/><path d="M5 20c.8-3.500 3.500-5.500 7-5.500s6.200 2 7 5.500"/>',
};

export function icon(name, size) {
  const s = size ? ` style="width:${size}px;height:${size}px"` : "";
  return `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"${s}>${P[name] || ""}</svg>`;
}

export const ic = (name, size) => h("span", { class: "ico", html: icon(name, size) });
