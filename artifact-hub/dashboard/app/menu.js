// The ⋯ actions menu (order and labels follow the spec) and the sheets it opens.
import { h, ic, icon, clear, edited, ago, clock, short } from "./util.js";
import { api, exportUrl, viewerUrl, manifestUrl, iconUrl, loginUrl } from "./api.js";
import { openSheet, openPopover, closePopover, confirmSheet, toast, isPhone, copyText } from "./ui.js";
import qrcode from "./vendor/qrcode.js";
import { moveToSheet, splitOut, setCover } from "./deliverables.js";
import { FLAG_LABEL } from "./flag.js";

// ctx: { item, where: "hub"|"viewer", version, navigate(hash), changed(item), refresh(), rename?(), removed(item), flag?() }  (flag: the viewer sets it when the server has the screen-feedback route)

export function openItemMenu(anchor, ctx) {
  const build = (root, { close, reposition }) => {
    let view = "main";
    const run = (fn) => () => { close(); setTimeout(fn, 0); };
    function item(iconName, label, fn, extra, cls) {
      return h("button", { class: "mi" + (cls ? " " + cls : ""), role: "menuitem", type: "button", onclick: fn, "data-act": label },
        ic(iconName), h("span", { class: "mi-label", text: label }), extra || null);
    }
    function render() {
      clear(root);
      const it = ctx.item;
      const multi = !!(it.deliverable && it.deliverable.page_count > 1);
      if (view === "export") {
        root.append(
          h("button", { class: "mi mi-back", role: "menuitem", type: "button", onclick: () => { view = "main"; render(); reposition(); } }, ic("back"), h("span", { class: "mi-label", text: "Export" })),
          h("div", { class: "mdiv" }),
          item("doc", "HTML", run(() => doExport(ctx, "html"))),
          item("doc", "PDF", run(() => doExport(ctx, "pdf"))),
          item("image", "PNG", run(() => doExport(ctx, "png"))));
        const first = root.querySelector('[role="menuitem"]:not(.mi-back)'); if (first && document.activeElement === document.body) first.focus();
        return;
      }
      // on a phone the sheet header already says "Edited 18 min ago"; don't say it twice
      if (!isPhone()) root.append(h("div", { class: "mhead", text: edited(it.updated_at) || "Edited" }));
      // DOM append() turns a literal null into the text "null" (it showed between "Move to…" and "Move to project…"): drop the absent items first
      root.append(...[
        ctx.flag ? item("flag", FLAG_LABEL, run(() => ctx.flag()), null, "mi-flag") : null,
        ctx.flag ? h("div", { class: "mdiv" }) : null,
        item("share", "Share", run(() => shareSheet(ctx))),
        item("activity", "Activity", run(() => activitySheet(ctx))),
        item("download", "Export", () => { view = "export"; render(); reposition(); }, h("span", { class: "mi-chev", html: icon("chevron") })),
        item("link", "Copy link", run(() => copyLink(ctx))),
        item("popout", "Pop out", run(() => popOut(ctx))),
        item("globe", "Open in web", run(() => openInWeb(ctx))),
        h("div", { class: "mdiv" }),
        item("pin", it.pinned ? "Unpin" : "Pin", run(() => togglePin(ctx))),
        item("install", "Install as app", run(() => installSheet(ctx))),
        item("rename", "Rename", run(() => (ctx.rename ? ctx.rename() : renameSheet(ctx)))),
        item("image", "Edit thumbnail", run(() => thumbSheet(ctx))),
        item("copy", "Duplicate", run(() => duplicate(ctx))),
        item("folder", "Move to…", run(() => moveToSheet(ctx))),
        multi ? item("popout", "Split out", run(() => splitOut(ctx))) : null,
        multi && !it.deliverable.is_cover ? item("image", "Set as cover", run(() => setCover(ctx))) : null,
        item("folder", "Move to project…", run(() => moveSheet(ctx))),
        item("refresh", "Refresh", run(() => ctx.refresh && ctx.refresh())),
        item("feedback", "Give feedback", run(() => feedbackSheet(ctx))),
        item("archive", "Archive", run(() => archive(ctx)), null, "danger")].filter(Boolean));
    }
    render();
  };

  if (isPhone()) {
    openSheet({ title: edited(ctx.item.updated_at) || "Edited", className: "sheet-menu", render: (body, { close }) => {
      const fake = { close, reposition() {} };
      const box = h("div", { class: "menu-body", role: "menu" });
      body.append(box);
      build(box, fake);
    }, focus: false });
  } else {
    openPopover(anchor, (pop, api2) => { pop.classList.add("menu"); build(pop, api2); }, { alignRight: true, className: "menu-pop", role: "menu" });
  }
}

// ---------- simple actions ----------
export function itemUrl(ctx) { return viewerUrl(ctx.item); }

async function copyLink(ctx) {
  const ok = await copyText(itemUrl(ctx));
  toast(ok ? "Link copied" : "Couldn't copy. Long-press the link in Share instead.");
}

function popOut(ctx) {
  const w = window.open(itemUrl(ctx) + "?chrome=min", "_blank", "popup,width=1200,height=800");
  if (!w) toast("Pop-up blocked. Allow pop-ups for this site and try again.");
}

function openInWeb(ctx) {
  const w = window.open(itemUrl(ctx), "_blank", "noopener");
  if (!w) toast("Couldn't open a new tab. Allow pop-ups and try again.");
}

async function togglePin(ctx) {
  try {
    const it = await api.patch(ctx.item.id, { pinned: !ctx.item.pinned });
    ctx.changed && ctx.changed(it);
    toast((it.pinned ? "Pinned: " : "Unpinned: ") + short(it.title));
  } catch (e) { toast(e.detail || "Couldn't update the pin."); }
}

async function duplicate(ctx) {
  toast("Duplicating…");
  try {
    const it = await api.duplicate(ctx.item.id);
    toast("Duplicated as “" + it.title + "”");
    ctx.navigate("#/a/" + encodeURIComponent(it.id));
  } catch (e) { toast(e.detail || "Couldn't duplicate."); }
}

async function archive(ctx) {
  const ok = await confirmSheet({ title: "Archive this artifact?", body: "“" + ctx.item.title + "” moves to Archived. You can restore it any time.", confirmLabel: "Archive" });
  if (!ok) return;
  try {
    await api.patch(ctx.item.id, { archived: true });
    ctx.removed && ctx.removed(ctx.item);
    toast("Archived: " + short(ctx.item.title), { action: { label: "Undo", fn: async () => {
      try { await api.patch(ctx.item.id, { archived: false }); toast("Restored: " + short(ctx.item.title)); ctx.restored ? ctx.restored(ctx.item) : ctx.refresh && ctx.refresh(); } catch (e) { toast(e.detail || "Couldn't undo."); }
    } } });
  } catch (e) { toast(e.detail || "Couldn't archive."); }
}

async function doExport(ctx, fmt) {
  const label = fmt.toUpperCase();
  const fallback = (ctx.item.title || "artifact").replace(/[^\w-]+/g, "-").toLowerCase() + "." + fmt;
  const save = (href, name) => { const a = h("a", { href, download: name, rel: "noopener" }); document.body.append(a); a.click(); a.remove(); };
  if (fmt === "html") {
    // Never a same-origin blob of agent HTML: let the browser download the server response, which is an attachment with
    // the frame's sandbox CSP and nosniff, so even a browser that navigates instead of saving gets an inert document.
    save(exportUrl(ctx.item.id, fmt, ctx.version), fallback);
    toast("Exporting " + label + "…", { ms: 2500 });
    return;
  }
  toast("Preparing " + label + "…", { ms: 30000 });
  try {
    const res = await fetch(exportUrl(ctx.item.id, fmt, ctx.version), { credentials: "same-origin" });
    if (res.status === 401) { location.assign(loginUrl()); return; }
    if (!res.ok) throw new Error("export " + res.status);
    const blob = new Blob([await res.arrayBuffer()], { type: "application/octet-stream" });  // not a document type, whatever the server said
    const cd = res.headers.get("Content-Disposition") || "";
    const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(cd);
    let name = fallback;
    try { if (m) name = decodeURIComponent(m[1]); } catch (_) { /* keep the fallback */ }
    const url = URL.createObjectURL(blob);
    save(url, name);
    setTimeout(() => URL.revokeObjectURL(url), 20000);
    toast(label + " ready: " + name);
  } catch (_) {
    toast("Couldn't export " + label + ". Try again, or export HTML.", { ms: 4000 });
  }
}

// ---------- Share ----------
export function qrSvg(text) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount(), q = 3;
  let d = "";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += "M" + (c + q) + " " + (r + q) + "h1v1h-1z";
  const s = n + q * 2;
  return `<svg class="qr" viewBox="0 0 ${s} ${s}" role="img" aria-label="QR code for the link" shape-rendering="crispEdges"><rect width="${s}" height="${s}" fill="#fff"/><path d="${d}" fill="#111"/></svg>`;
}

export function shareSheet(ctx) {
  openSheet({ title: "Share", className: "sheet-share", render: async (body) => {
    body.append(skeleton(2));
    let share;
    try { share = (await api.share(ctx.item.id)).share; }
    catch (e) { clear(body); body.append(errorBlock(e)); return; }
    const expiryDays = (s) => { if (!s || !s.expires_at) return null; const remaining = (new Date(s.expires_at).getTime() - Date.now()) / 86400000; return remaining <= 1 ? 1 : remaining <= 7 ? 7 : 30; };
    let days = expiryDays(share);
    const refreshItem = async () => { const it = await api.item(ctx.item.id); ctx.item = it; ctx.changed && ctx.changed(it); };
    function draw() {
      clear(body);
      const selector = h("select", { class: "field", "aria-label": "Who can see this" },
        h("option", { value: "private", text: "Only me (sign in)" }),
        h("option", { value: "public", text: "Anyone with the link" }));
      selector.value = share ? "public" : "private";
      const expiry = h("select", { class: "field", "aria-label": "Link expiry" },
        [["", "Never"], ["1", "1 day"], ["7", "7 days"], ["30", "30 days"]].map(([value, text]) => h("option", { value, text })));
      expiry.value = days == null ? "" : String(days);
      expiry.onchange = async () => {
        days = expiry.value ? Number(expiry.value) : null;
        if (share) {
          try { share = (await api.shareExpiry(ctx.item.id, days)).share; await refreshItem(); }
          catch (e) { toast(e.detail || "Couldn't change expiry."); days = expiryDays(share); }
          draw();
        }
      };
      selector.onchange = async () => {
        if (selector.value === "public" && !share) {
          const ok = await confirmSheet({ title: "Share publicly?", body: "Anyone with this link can view this version. They can't comment or see anything else.", confirmLabel: "Share" });
          if (ok) { try { share = (await api.createShare(ctx.item.id, days)).share; await refreshItem(); } catch (e) { toast(e.detail || "Couldn't share."); } }
        } else if (selector.value === "private" && share) {
          const ok = await confirmSheet({ title: "Stop sharing?", body: "Anyone with the link will lose access.", confirmLabel: "Stop sharing", danger: true });
          if (ok) { try { await api.stopShare(ctx.item.id); share = null; await refreshItem(); } catch (e) { toast(e.detail || "Couldn't stop sharing."); } }
        }
        draw();
      };
      body.append(h("label", {}, h("span", { text: "Who can see this" }), selector));
      body.append(h("label", {}, h("span", { text: "Link expiry" }), expiry));
      const url = share ? share.url : itemUrl(ctx);
      const input = h("input", { class: "field mono", type: "text", readonly: true, value: url, "aria-label": "Link", onfocus: (e) => e.target.select() });
      const copy = h("button", { class: "btn primary", type: "button", text: "Copy", onclick: async () => { const ok = await copyText(url); copy.textContent = ok ? "Copied" : "Copy"; } });
      body.append(h("div", { class: "share-link" }, input, copy),
        h("div", { class: "qr-wrap" }, h("div", { class: "qr-box", html: qrSvg(url) }), h("p", { class: "muted small", text: "Scan with your phone camera to open this page." })));
      if (share) {
        body.append(h("p", { class: "muted small", text: share.expires_at ? "Expires " + new Date(share.expires_at).toLocaleString() : "Link never expires" }));
        if (share.version < ctx.item.current_version) body.append(h("p", { text: "Link shows v" + share.version + "; latest is v" + ctx.item.current_version }),
          h("button", { class: "btn", type: "button", text: "Update link to latest", onclick: async () => { try { share = (await api.updateShare(ctx.item.id)).share; await refreshItem(); draw(); } catch (e) { toast(e.detail || "Couldn't update link."); } } }));
        body.append(h("button", { class: "btn danger", type: "button", text: "Stop sharing", onclick: () => { selector.value = "private"; selector.onchange(); } }));
      } else body.append(h("p", { class: "muted small", text: "Private: opens after signing in to your Hermes dashboard." }));
    }
    draw();
  } });
}

// ---------- Activity ----------
const EV_ICON = { shared: "globe", share_updated: "globe", unshared: "globe", published: "sparkle", version: "version", renamed: "rename", pinned: "pin", archived: "archive", restored: "undo", duplicated: "copy", moved: "folder", comment: "comment", reply: "sparkle", resolved: "check", reopened: "undo", job_error: "alert", thumbnail: "image" };

export function activitySheet(ctx) {
  openSheet({ title: "Activity", className: "sheet-activity", render: async (body, { close }) => {
    const tabs = h("div", { class: "seg", role: "tablist" });
    const panel = h("div", { class: "act-panel" });
    body.append(tabs, panel);
    panel.append(skeleton(4));
    let full, events;
    try { [full, events] = await Promise.all([api.item(ctx.item.id), api.activity(ctx.item.id)]); }
    catch (e) { clear(panel); panel.append(errorBlock(e, () => { close(); activitySheet(ctx); })); return; }
    const cur = full.current_version;
    const act = (kind, n) => (kind === "view"
      ? h("button", { class: "btn small", type: "button", text: "View", "data-view": n, onclick: () => { close(); ctx.navigate("#/a/" + encodeURIComponent(full.id) + (n === cur ? "" : "?v=" + n)); } })
      : h("button", { class: "btn small", type: "button", text: "Restore", "data-restore": n, onclick: () => restoreVersion(ctx, full, n, close) }));
    const tab = (id, label) => h("button", { role: "tab", type: "button", class: "seg-b", "data-tab": id, text: label, onclick: () => show(id) });
    const tl = tab("timeline", "Timeline"), vs = tab("versions", "Versions (" + (full.versions || []).length + ")");
    tabs.append(tl, vs);
    function show(id) {
      tl.classList.toggle("on", id === "timeline"); vs.classList.toggle("on", id === "versions");
      tl.setAttribute("aria-selected", id === "timeline"); vs.setAttribute("aria-selected", id === "versions");
      clear(panel);
      if (id === "timeline") {
        const evs = (events && events.events) || [];
        if (!evs.length) { panel.append(h("p", { class: "muted pad", text: "Nothing has happened yet." })); return; }
        panel.append(h("ol", { class: "timeline" }, evs.map((e) => h("li", { class: "tl-item", "data-type": e.type },
          h("span", { class: "tl-dot", html: icon(EV_ICON[e.type] || "activity", 16) }),
          h("div", { class: "tl-main" }, h("div", { class: "tl-sum", text: e.summary || e.type }), h("div", { class: "tl-when muted small", text: ago(e.ts) + " · " + clock(e.ts) })),
          e.version != null && ["version", "published", "restored"].includes(e.type) ? h("div", { class: "tl-act" }, act("view", e.version), e.version !== cur ? act("restore", e.version) : null) : null))));
      } else {
        const list = (full.versions || []).slice().sort((a, b) => b.n - a.n);
        panel.append(h("ul", { class: "versions" }, list.map((v) => h("li", { class: "ver", "data-n": v.n },
          h("div", { class: "ver-main" },
            h("div", { class: "ver-title" }, h("strong", { text: "v" + v.n }), v.n === cur ? h("span", { class: "chip", text: "Current" }) : null),
            h("div", { class: "muted small", text: ago(v.ts) + (v.by ? " · " + v.by : "") + (v.note ? " · " + v.note : "") })),
          h("div", { class: "tl-act" }, act("view", v.n), v.n !== cur ? act("restore", v.n) : null)))));
      }
    }
    show("timeline");
  } });
}

async function restoreVersion(ctx, full, n, close) {
  const ok = await confirmSheet({ title: "Restore v" + n + "?", body: "This saves v" + n + " as a new version. Nothing is deleted, so you can go back again.", confirmLabel: "Restore" });
  if (!ok) return;
  try {
    const it = await api.restore(full.id, n);
    toast("Restored v" + n + " as v" + it.current_version);
    close && close();
    ctx.restoredTo && ctx.restoredTo(it);
  } catch (e) { toast(e.detail || "Couldn't restore."); }
}
export { restoreVersion };

// ---------- Install as app ----------
export function applyInstallMeta(item) {
  const set = (rel, href, extra) => {
    let l = document.querySelector('link[data-ah="' + rel + '"]');
    if (!l) { l = document.createElement("link"); l.setAttribute("data-ah", rel); l.rel = rel; document.head.append(l); }
    l.href = href; if (extra) for (const k in extra) l.setAttribute(k, extra[k]);
  };
  const orig = document.querySelector('link[rel="manifest"]:not([data-ah])');
  if (orig) orig.disabled = true, orig.remove(), (window.__ahHubManifest = orig.getAttribute("href"));
  set("manifest", manifestUrl(item.id), { crossorigin: "use-credentials" });
  const oldTouch = document.querySelector('link[rel="apple-touch-icon"]:not([data-ah])'); if (oldTouch) { window.__ahHubTouch = oldTouch.getAttribute("href"); oldTouch.remove(); }
  set("apple-touch-icon", iconUrl(item.id, 192));
  document.title = item.title;
  const t = document.querySelector('meta[name="apple-mobile-web-app-title"]'); if (t) t.setAttribute("content", String(item.title).slice(0, 30));
}

export function resetInstallMeta() {
  document.querySelectorAll('link[data-ah]').forEach((l) => l.remove());
  const head = document.head;
  if (!document.querySelector('link[rel="manifest"]')) head.append(h("link", { rel: "manifest", href: window.__ahHubManifest || "manifest.json" }));
  if (!document.querySelector('link[rel="apple-touch-icon"]')) head.append(h("link", { rel: "apple-touch-icon", href: window.__ahHubTouch || "icon-180.png" }));
  const t = document.querySelector('meta[name="apple-mobile-web-app-title"]'); if (t) t.setAttribute("content", "Artifacts");
  document.title = "Artifacts";
}

export function installSheet(ctx) {
  if (ctx.where === "hub") { ctx.navigate("#/a/" + encodeURIComponent(ctx.item.id) + "?install=1"); return; }
  applyInstallMeta(ctx.item);
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const mac = /Macintosh/.test(ua) && !ios;
  const chrome = /Chrome\//.test(ua);
  const rows = [
    { id: "ios", title: "iPhone or iPad (Safari)", text: "Tap Share, then Add to Home Screen.", on: ios },
    { id: "chrome", title: "Mac or PC (Chrome)", text: "Open ⋮, then Cast, save and share, then Install page as app.", on: !ios && chrome },
    { id: "safari", title: "Mac (Safari)", text: "Choose File, then Add to Dock.", on: mac && !chrome },
  ].sort((a, b) => Number(b.on) - Number(a.on));
  openSheet({ title: "Install as app", className: "sheet-install", render: (body) => {
    body.append(
      h("div", { class: "install-head" }, h("div", { class: "install-icon", text: ctx.item.title.slice(0, 1).toUpperCase() }), h("div", {}, h("strong", { text: ctx.item.title }), h("div", { class: "muted small", text: "Opens as its own window, straight to this page." }))),
      h("ul", { class: "steps" }, rows.map((r) => h("li", { class: "step" + (r.on ? " on" : ""), "data-id": r.id }, h("span", { class: "step-title" }, h("strong", { text: r.title }), r.on ? h("span", { class: "chip accent", text: "Your device" }) : null), h("span", { class: "muted", text: r.text })))),
      h("div", { class: "note", html: icon("info", 18) }, h("span", { text: "A Home Screen app signs in once separately from Safari. It stays signed in for about 30 days of use." })));
  } });
}

// ---------- Rename ----------
export function renameSheet(ctx) {
  openSheet({ title: "Rename", className: "sheet-sm", render: (body, { close }) => {
    const input = h("input", { class: "field", type: "text", value: ctx.item.title, maxlength: "120", "aria-label": "Title", enterkeyhint: "done" });
    const save = async () => {
      const t = input.value.trim();
      if (!t || t === ctx.item.title) { close(); return; }
      try { const it = await api.patch(ctx.item.id, { title: t }); ctx.changed && ctx.changed(it); close(); toast("Renamed to " + short(it.title)); } catch (e) { toast(e.detail || "Couldn't rename."); }
    };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); save(); } });
    body.append(input, h("div", { class: "btn-row" }, h("button", { class: "btn", type: "button", text: "Cancel", onclick: () => close() }), h("button", { class: "btn primary", type: "button", text: "Save", onclick: save })));
    setTimeout(() => input.select(), 30);
  } });
}

// ---------- Edit thumbnail ----------
export function thumbSheet(ctx) {
  openSheet({ title: "Edit thumbnail", className: "sheet-thumb", render: (body, { close }) => {
    const it = ctx.item;
    const preview = h("div", { class: "thumb-prev" });
    const showThumb = (url) => { clear(preview); preview.append(url ? h("img", { src: url + (url.includes("?") ? "&" : "?") + "t=" + Date.now(), alt: "Current thumbnail" }) : placeholderEl(it)); };
    showThumb(it.thumb_url);
    const file = h("input", { type: "file", accept: "image/png,image/jpeg,image/webp", hidden: true, "data-upload": "1" });
    const busy = (b) => body.classList.toggle("busy", b);
    const done = (r) => { it.thumb_url = r.thumb_url || it.thumb_url; showThumb(it.thumb_url); ctx.changed && ctx.changed(Object.assign({}, it, { thumb_url: it.thumb_url })); toast("Thumbnail updated: " + short(it.title)); busy(false); };
    const fail = (e) => { busy(false); toast((e && e.detail) || "Couldn't update the thumbnail."); };
    file.addEventListener("change", async () => {
      const f = file.files && file.files[0]; if (!f) return;
      busy(true);
      try { done(await api.thumbnail(it.id, { data_url: await downscale(f) })); } catch (e) { fail(e); }
      file.value = "";
    });
    body.append(preview,
      h("div", { class: "btn-col" },
        h("button", { class: "btn primary", type: "button", "data-capture": "1", text: "Use current view", onclick: async () => { busy(true); try { done(await api.thumbnail(it.id, { mode: "capture" })); } catch (e) { fail(e); } } }),
        h("button", { class: "btn", type: "button", text: "Upload image", onclick: () => file.click() }), file),
      h("p", { class: "muted small", text: "“Use current view” takes a fresh picture of the page. Uploads are resized to fit." }),
      h("div", { class: "btn-row" }, h("button", { class: "btn", type: "button", text: "Done", onclick: () => close() })));
  } });
}

async function downscale(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej({ detail: "That file isn't an image we can read." }); i.src = url; });
    const k = Math.min(1, 600 / img.width, 375 / img.height);
    const c = h("canvas", { width: Math.max(1, Math.round(img.width * k)), height: Math.max(1, Math.round(img.height * k)) });
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/png");
  } finally { URL.revokeObjectURL(url); }
}

export function placeholderEl(item) {
  const hue = [14, 205, 150, 262, 42, 334, 178, 96][Math.abs(hashCode(item.title + item.id)) % 8];
  const ini = (() => { const w = String(item.title || "?").replace(/[^\p{L}\p{N}\s]/gu, " ").trim().split(/\s+/).filter(Boolean); return (w.length < 2 ? (w[0] || "?").slice(0, 2) : w[0][0] + w[1][0]).toUpperCase(); })();
  return h("div", { class: "ph", style: `--hue:${hue}` }, h("span", { text: ini }));
}
function hashCode(s) { let x = 2166136261; for (const c of String(s)) { x ^= c.charCodeAt(0); x = Math.imul(x, 16777619); } return x; }

// ---------- Move to… ----------
export function moveSheet(ctx) {
  openSheet({ title: "Move to project…", className: "sheet-move", render: async (body, { close }) => {
    body.append(skeleton(4));
    let list;
    try { list = (await api.projects()).projects || []; } catch (e) { clear(body); body.append(errorBlock(e, () => { close(); moveSheet(ctx); })); return; }
    clear(body);
    const cur = ctx.item.project || null;
    const row = (name, label) => h("button", { class: "row-btn", type: "button", "data-project": name || "", onclick: async () => {
      try { const it = await api.patch(ctx.item.id, { project: name }); ctx.changed && ctx.changed(it); close(); toast(name ? "Moved " + short(ctx.item.title, 20) + " to " + name : "Removed from project: " + short(ctx.item.title)); } catch (e) { toast(e.detail || "Couldn't move."); }
    } }, ic("folder"), h("span", { class: "grow", text: label }), (cur === name) ? h("span", { class: "tick", html: icon("check") }) : null);
    body.append(h("div", { class: "list" }, row(null, "No project"), list.map((p) => row(p, p))));
  } });
}

// ---------- Give feedback ----------
export function feedbackSheet(ctx) {
  openSheet({ title: "Give feedback", className: "sheet-sm", render: (body, { close }) => {
    const ta = h("textarea", { class: "field", rows: "4", placeholder: "What would make Artifacts better? Mention anything that felt slow or confusing.", "aria-label": "Feedback" });
    const send = h("button", { class: "btn primary", type: "button", text: "Send", onclick: async () => {
      const text = ta.value.trim(); if (!text) { ta.focus(); return; }
      send.disabled = true;
      try { await api.feedback(text, ctx.item && ctx.item.id); close(); toast("Thanks, that's saved"); } catch (e) { send.disabled = false; toast(e.detail || "Couldn't send."); }
    } });
    body.append(ta, h("div", { class: "btn-row" }, h("button", { class: "btn", type: "button", text: "Cancel", onclick: () => close() }), send));
  } });
}

// ---------- shared bits ----------
export function skeleton(n) {
  return h("div", { class: "skel-list", "aria-hidden": "true" }, Array.from({ length: n || 3 }, () => h("div", { class: "skel-row" }, h("span", { class: "sk sk-a" }), h("span", { class: "sk sk-b" }))));
}

export function errorBlock(err, retry) {
  return h("div", { class: "empty", role: "alert" },
    h("div", { class: "empty-ic", html: icon("alert", 28) }),
    h("h3", { text: err && err.status === 0 ? "You're offline" : "Something went wrong" }),
    h("p", { class: "muted", text: (err && (err.detail || err.message)) || "Try again in a moment." }),
    retry ? h("button", { class: "btn primary", type: "button", text: "Try again", onclick: retry }) : null);
}
