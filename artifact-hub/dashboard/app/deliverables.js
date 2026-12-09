// Deliverables: the card menu, and the page actions (Move to…, Split out, Set as cover) the viewer's ⋯ menu offers.
// A deliverable is what the Artifacts page lists; it holds one or more pages (the items the viewer opens).
import { h, ic, icon, clear, edited, short } from "./util.js";
import { api, deliverableHash } from "./api.js";
import { openSheet, openPopover, confirmSheet, toast, isPhone, copyText } from "./ui.js";
import { skeleton, errorBlock } from "./menu.js";

const pagesLabel = (n) => n + (n === 1 ? " page" : " pages");
export { pagesLabel };

// ---------- the deliverable's ⋯ menu (hub card, and the viewer's pages bar) ----------
// ctx: { del, where: "hub"|"viewer", navigate(hash, replace), changed(del), removed(del), restored(del) }
export function openDeliverableMenu(anchor, ctx) {
  const build = (root, { close }) => {
    const run = (fn) => () => { close(); setTimeout(fn, 0); };
    const item = (iconName, label, fn, cls) => h("button", { class: "mi" + (cls ? " " + cls : ""), role: "menuitem", type: "button", onclick: fn, "data-act": label }, ic(iconName), h("span", { class: "mi-label", text: label }));
    const d = ctx.del;
    if (!isPhone()) root.append(h("div", { class: "mhead", text: pagesLabel(d.page_count) + " · " + (edited(d.updated_at) || "Edited") }));
    root.append(
      ctx.where === "hub" ? item("popout", "Open", run(() => ctx.navigate(deliverableHash(d.id)))) : null,
      item("link", "Copy link", run(async () => { toast((await copyText(d.viewer_url)) ? "Link copied" : "Couldn't copy the link."); })),
      h("div", { class: "mdiv" }),
      item("pin", d.pinned ? "Unpin" : "Pin", run(() => togglePin(ctx))),
      item("rename", "Rename", run(() => renameDeliverableSheet(ctx))),
      item("folder", "Move to project…", run(() => projectSheet(ctx))),
      item("copy", "Merge into…", run(() => mergeSheet(ctx))),
      item("archive", d.archived ? "Restore" : "Archive", run(() => archiveDeliverable(ctx)), d.archived ? "" : "danger"));
  };
  if (isPhone()) {
    openSheet({ title: short(ctx.del.title, 40), className: "sheet-menu", render: (body, { close }) => {
      const box = h("div", { class: "menu-body", role: "menu" });
      body.append(box);
      build(box, { close });
    }, focus: false });
  } else {
    openPopover(anchor, (pop, api2) => { pop.classList.add("menu"); build(pop, api2); }, { alignRight: true, className: "menu-pop", role: "menu" });
  }
}

async function togglePin(ctx) {
  try {
    const d = await api.patchDeliverable(ctx.del.id, { pinned: !ctx.del.pinned });
    ctx.changed && ctx.changed(d);
    toast((d.pinned ? "Pinned: " : "Unpinned: ") + short(d.title));
  } catch (e) { toast(e.detail || "Couldn't update the pin."); }
}

async function archiveDeliverable(ctx) {
  const d = ctx.del;
  if (d.archived) {
    try { const r = await api.patchDeliverable(d.id, { archived: false }); toast("Restored: " + short(r.title)); ctx.restored ? ctx.restored(r) : ctx.changed && ctx.changed(r); } catch (e) { toast(e.detail || "Couldn't restore."); }
    return;
  }
  const ok = await confirmSheet({ title: "Archive this artifact?", body: "“" + d.title + "” (" + pagesLabel(d.page_count) + ") moves to Archived. You can restore it any time.", confirmLabel: "Archive" });
  if (!ok) return;
  try {
    await api.patchDeliverable(d.id, { archived: true });
    ctx.removed && ctx.removed(d);
    toast("Archived: " + short(d.title), { action: { label: "Undo", fn: async () => {
      try { await api.patchDeliverable(d.id, { archived: false }); toast("Restored: " + short(d.title)); ctx.restored ? ctx.restored(d) : ctx.changed && ctx.changed(d); } catch (e) { toast(e.detail || "Couldn't undo."); }
    } } });
  } catch (e) { toast(e.detail || "Couldn't archive."); }
}

export function renameDeliverableSheet(ctx) {
  openSheet({ title: "Rename", className: "sheet-sm", render: (body, { close }) => {
    const input = h("input", { class: "field", type: "text", value: ctx.del.title, maxlength: "200", "aria-label": "Title", enterkeyhint: "done" });
    const save = async () => {
      const t = input.value.trim();
      if (!t || t === ctx.del.title) { close(); return; }
      try { const d = await api.patchDeliverable(ctx.del.id, { title: t }); ctx.changed && ctx.changed(d); close(); toast("Renamed to " + short(d.title)); } catch (e) { toast(e.detail || "Couldn't rename."); }
    };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); save(); } });
    body.append(input, h("div", { class: "btn-row" }, h("button", { class: "btn", type: "button", text: "Cancel", onclick: () => close() }), h("button", { class: "btn primary", type: "button", text: "Save", onclick: save })));
    setTimeout(() => input.select(), 30);
  } });
}

function projectSheet(ctx) {
  openSheet({ title: "Move to project…", className: "sheet-move", render: async (body, { close }) => {
    body.append(skeleton(4));
    let list;
    try { list = (await api.projects()).projects || []; } catch (e) { clear(body); body.append(errorBlock(e, () => { close(); projectSheet(ctx); })); return; }
    clear(body);
    const cur = ctx.del.project || null;
    const row = (name, label) => h("button", { class: "row-btn", type: "button", "data-project": name || "", onclick: async () => {
      try { const d = await api.patchDeliverable(ctx.del.id, { project: name }); ctx.changed && ctx.changed(d); close(); toast(name ? "Moved " + short(ctx.del.title, 20) + " to " + name : "Removed from project: " + short(ctx.del.title)); } catch (e) { toast(e.detail || "Couldn't move."); }
    } }, ic("folder"), h("span", { class: "grow", text: label }), cur === name ? h("span", { class: "tick", html: icon("check") }) : null);
    body.append(h("div", { class: "list" }, row(null, "No project"), list.map((p) => row(p, p))));
  } });
}

// A list of the other deliverables to pick from. pick(d) runs when one is chosen.
function pickDeliverable({ title, exclude, onPick, hint }) {
  openSheet({ title, className: "sheet-move sheet-pick", render: async (body, { close }) => {
    body.append(skeleton(4));
    let list;
    try { list = (await api.deliverables(false)).deliverables || []; } catch (e) { clear(body); body.append(errorBlock(e, () => { close(); pickDeliverable({ title, exclude, onPick, hint }); })); return; }
    list = list.filter((d) => d.id !== exclude);
    clear(body);
    if (hint) body.append(h("p", { class: "muted small", text: hint }));
    if (!list.length) { body.append(h("p", { class: "muted pad", text: "There is no other artifact to pick." })); return; }
    const filter = h("input", { class: "field", type: "search", placeholder: "Search artifacts", "aria-label": "Search artifacts", autocomplete: "off" });
    const rows = h("div", { class: "list" });
    const paint = () => {
      const q = filter.value.trim().toLowerCase();
      rows.replaceChildren(...list.filter((d) => !q || d.title.toLowerCase().includes(q) || d.pages.some((p) => (p.title || "").toLowerCase().includes(q))).map((d) =>
        h("button", { class: "row-btn", type: "button", "data-did": d.id, onclick: () => { close(); onPick(d); } }, ic("doc"), h("span", { class: "grow" }, h("span", { class: "row-title", text: d.title }), h("span", { class: "row-sub muted small", text: pagesLabel(d.page_count) })))));
      if (!rows.children.length) rows.append(h("p", { class: "muted pad", text: "No match." }));
    };
    filter.addEventListener("input", paint);
    body.append(filter, rows);
    paint();
  } });
}

export function mergeSheet(ctx) {
  pickDeliverable({ title: "Merge into…", exclude: ctx.del.id, hint: "All pages of “" + short(ctx.del.title, 40) + "” move into the one you pick. Page links keep working.", onPick: async (target) => {
    try {
      const d = await api.mergeDeliverable(ctx.del.id, target.id);
      toast("Merged into " + short(d.title));
      if (ctx.merged) ctx.merged(d); else ctx.changed && ctx.changed(d);
    } catch (e) { toast(e.detail || "Couldn't merge."); }
  } });
}

// ---------- page actions (ctx: { item, navigate, moved(del) }) ----------
export function moveToSheet(ctx) {
  const cur = ctx.item.deliverable && ctx.item.deliverable.id;
  pickDeliverable({ title: "Move to…", exclude: cur, onPick: async (target) => {
    try {
      const d = await api.movePage(ctx.item.id, { deliverable: target.id });
      toast("Moved to " + short(d.title));
      ctx.moved && ctx.moved(d);
    } catch (e) { toast(e.detail || "Couldn't move."); }
  } });
}

export async function splitOut(ctx) {
  try {
    const d = await api.movePage(ctx.item.id, { split: true });
    toast("Split out: " + short(ctx.item.title));
    ctx.moved && ctx.moved(d);
  } catch (e) { toast(e.detail || "Couldn't split it out."); }
}

export async function setCover(ctx) {
  try {
    const d = await api.patchDeliverable(ctx.item.deliverable.id, { cover: ctx.item.id });
    toast("Cover set: " + short(ctx.item.title));
    ctx.moved && ctx.moved(d);
  } catch (e) { toast(e.detail || "Couldn't set the cover."); }
}
