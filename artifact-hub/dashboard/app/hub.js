// The hub: pinned + recent deliverables (one card each, pages inside), Spaces, search, filters, archived view.
import { h, ic, icon, clear, edited, ago, debounce, $ } from "./util.js";
import { api, deliverableHash } from "./api.js";
import { openItemMenu, placeholderEl, errorBlock } from "./menu.js";
import { openDeliverableMenu, renameDeliverableSheet, pagesLabel } from "./deliverables.js";
import { toast } from "./ui.js";

const cache = { items: null, spaces: undefined, at: 0 };  // items = deliverables (the name stays for the hub's cache shape)

function thumbEl(item) {
  const box = h("div", { class: "card-thumb", "data-layout": item.layout === "deck" ? "deck" : "page" });
  if (item.thumb_url) {
    const img = h("img", { src: item.thumb_url + (item.thumb_url.includes("?") ? "&" : "?") + "v=" + (item.current_version || 1), alt: "", loading: "lazy", decoding: "async" });
    img.addEventListener("error", () => { img.replaceWith(placeholderEl(item)); });
    box.append(img);
  } else box.append(placeholderEl(item));
  return box;
}

function card(item, app, onChange, q) {
  const href = deliverableHash(item.id);
  const multi = item.page_count > 1;
  const thumb = h("a", { class: "card-link", href, tabindex: "-1", "aria-hidden": "true" }, thumbEl(item));
  if (item.open_comments > 0) thumb.querySelector(".card-thumb").append(h("span", { class: "badge", title: item.open_comments + " open comment" + (item.open_comments === 1 ? "" : "s") }, ic("comment", 14), String(item.open_comments)));
  if (item.pinned) thumb.querySelector(".card-thumb").append(h("span", { class: "pinmark", "aria-label": "Pinned", html: icon("pin", 14) }));
  const kind = multi ? pagesLabel(item.page_count) : item.layout === "deck" ? "Deck" : "Page";
  thumb.querySelector(".card-thumb").append(h("span", { class: "kind kind-" + (multi ? "pages" : item.layout === "deck" ? "deck" : "page"), "data-kind": kind, text: kind }));
  const more = h("button", { class: "icon-btn more", type: "button", "aria-label": "More actions for " + item.title, "aria-haspopup": "menu", html: icon("more") });
  more.addEventListener("click", (e) => {
    e.preventDefault();
    if (multi) { openDeliverableMenu(more, { del: item, where: "hub", navigate: app.navigate, changed: () => onChange(), removed: () => onChange(), restored: () => onChange(), merged: () => onChange() }); return; }
    // one page: the card's menu is that page's full menu (Share, Export, Duplicate…); Rename names the deliverable, Move to… files the page elsewhere
    const page = Object.assign({}, item.pages[0], { project: item.project, created_at: item.created_at, deliverable: { id: item.id, title: item.title, page_count: 1, is_cover: true } });
    openItemMenu(more, { item: page, where: "hub", navigate: app.navigate, changed: () => onChange(), removed: () => onChange(), restored: () => onChange(), refresh: () => onChange(true), moved: () => onChange(),
      rename: () => renameDeliverableSheet({ del: item, changed: () => onChange() }) });
  });
  const hits = q ? (item.matched_pages || []).filter((x) => !String(item.title).toLowerCase().includes(q)) : [];
  return h("article", { class: "card" + (multi ? " multi" : ""), data: { id: item.id, item: item.cover_id, pages: String(item.page_count) } }, thumb,
    h("div", { class: "card-body" },
      h("div", { class: "card-text" },
        h("a", { class: "card-title", href, text: item.title }),
        item.share ? h("span", { class: "chip public-badge" }, ic("globe", 14), " Public") : null,
        h("div", { class: "card-meta" }, multi ? pagesLabel(item.page_count) + " · " : null, edited(item.updated_at), item.project ? h("span", { class: "proj", text: " · " + item.project }) : null),
        hits.length ? h("div", { class: "card-match small muted", "data-match": "page", text: "Page: " + hits.map((x) => x.title).slice(0, 2).join(", ") + (hits.length > 2 ? " +" + (hits.length - 2) : "") }) : null),
      more));
}

function skeletonGrid() {
  return h("div", { class: "grid", "aria-hidden": "true" }, Array.from({ length: 6 }, () => h("div", { class: "card skel" }, h("div", { class: "card-thumb sk" }), h("div", { class: "card-body" }, h("div", { class: "card-text" }, h("span", { class: "sk sk-a" }), h("span", { class: "sk sk-b" }))))));
}

function spaceRow(s) {
  const STATUS_WORDS = { ok: "Healthy", good: "Healthy", normal: "Healthy", warn: "Needs a look", watch: "Needs a look", bad: "Needs attention", error: "Needs attention", act: "Act this week" };
  const rawStatus = s.status && String(s.status).length < 48 ? String(s.status) : null;
  const status = rawStatus ? (STATUS_WORDS[rawStatus.toLowerCase()] || rawStatus.charAt(0).toUpperCase() + rawStatus.slice(1)) : null;
  const icon0 = s.icon && /\p{Extended_Pictographic}/u.test(String(s.icon)) ? String(s.icon) : null;
  const when = ago(s.artifact_updated_at || s.data_updated_at || s.updated_at);
  return h("a", { class: "space-row", href: "#/s/" + encodeURIComponent(s.id), data: { id: s.id } },
    h("span", { class: "space-ic", text: icon0 || (s.title || "?").slice(0, 1).toUpperCase() }),
    h("span", { class: "space-main" },
      h("span", { class: "space-title", text: s.title || s.id }),
      h("span", { class: "space-sub", text: s.headline || "Live Space" }),
      h("span", { class: "space-meta" }, status ? h("span", { class: "chip" + (/need|alert|error|fail|warn/i.test(status) ? " warn" : /normal|ok|good|healthy|fresh/i.test(status) ? " ok" : ""), text: status }) : null, when ? h("span", { class: "muted small", text: "Updated " + when }) : null)),
    h("span", { class: "chev", html: icon("chevron", 16) }));
}

export function mountHub(root, app) {
  const state = { filter: localStorage.getItem("ah.filter") || "all", q: "" };
  let alive = true;
  const title = h("h1", { text: "Artifacts" });
  const archivedBtn = h("a", { class: "link-btn", href: "#/archived" }, ic("archive", 18), h("span", { text: "Archived" }));
  const input = h("input", { class: "search-input", type: "search", placeholder: "Search artifacts", "aria-label": "Search artifacts", autocomplete: "off", enterkeyhint: "search", spellcheck: "false" });
  const clearBtn = h("button", { class: "icon-btn clear", type: "button", "aria-label": "Clear search", hidden: true, html: icon("close", 18) });
  const search = h("label", { class: "search" }, ic("search", 18), input, h("kbd", { class: "kbd", text: "/" }), clearBtn);
  const chips = h("div", { class: "chips", role: "tablist", "aria-label": "Filter" }, [["all", "All"], ["artifacts", "Artifacts"], ["spaces", "Spaces"]].map(([id, label]) =>
    h("button", { class: "chip-btn", type: "button", role: "tab", data: { f: id }, text: label, onclick: () => { state.filter = id; localStorage.setItem("ah.filter", id); paint(); } })));
  const body = h("div", { class: "hub-body" });
  const wrap = h("div", { class: "hub" }, h("header", { class: "hub-head" }, h("div", { class: "title-row" }, title, archivedBtn), search, chips), body);
  root.replaceChildren(wrap);

  input.addEventListener("input", debounce(() => { state.q = input.value.trim(); clearBtn.hidden = !input.value; paint(); }, 90));
  clearBtn.addEventListener("click", () => { input.value = ""; state.q = ""; clearBtn.hidden = true; paint(); input.focus(); });
  input.addEventListener("keydown", (e) => { if (e.key === "Escape" && input.value) { e.stopPropagation(); clearBtn.click(); } else if (e.key === "Escape") input.blur(); });

  function matches(t, extra) { const q = state.q.toLowerCase(); return !q || String(t || "").toLowerCase().includes(q) || String(extra || "").toLowerCase().includes(q); }
  // a deliverable matches by its title, its project, or the title of any page inside it
  const delMatches = (d) => matches(d.title, d.project) || (d.pages || []).some((p) => matches(p.title));
  const delWithHits = (d) => Object.assign({}, d, { matched_pages: state.q ? (d.pages || []).filter((p) => matches(p.title)).map((p) => ({ id: p.id, title: p.title })) : [] });

  function paint() {
    chips.querySelectorAll(".chip-btn").forEach((b) => { const on = b.dataset.f === state.filter; b.classList.toggle("on", on); b.setAttribute("aria-selected", on); });
    if (!cache.items) return;
    const items = cache.items.filter(delMatches).map(delWithHits);
    const spaces = (cache.spaces || []).filter((s) => matches(s.title, s.headline));
    const showA = state.filter !== "spaces", showS = state.filter !== "artifacts" && cache.spaces && cache.spaces.length;
    clear(body);
    let any = false;
    const onChange = (silent) => { load(true); };
    if (showA && !cache.items.length && !state.q) { any = true; body.append(emptyState()); }
    if (showA) {
      const pinned = items.filter((i) => i.pinned), recent = items.filter((i) => !i.pinned);
      if (pinned.length) { any = true; body.append(section("Pinned", pinned.length, h("div", { class: "grid", data: { section: "pinned" } }, pinned.map((i) => card(i, app, onChange, state.q.toLowerCase()))))); }
      if (recent.length) { any = true; body.append(section(pinned.length ? "Recent" : "Recent", recent.length, h("div", { class: "grid", data: { section: "recent" } }, recent.map((i) => card(i, app, onChange, state.q.toLowerCase()))))); }
    }
    if (showS && spaces.length) { any = true; body.append(section("Spaces", spaces.length, h("div", { class: "space-list" }, spaces.map(spaceRow)))); }
    if (!any) body.append(emptyState());
  }

  function section(name, n, content) {
    return h("section", { class: "sec", "aria-label": name }, h("h2", { class: "sec-title" }, name, h("span", { class: "count", text: String(n) })), content);
  }

  function emptyState() {
    if (state.q) return h("div", { class: "empty", "data-empty": "search" }, h("div", { class: "empty-ic", html: icon("search", 28) }), h("h3", { text: "No matches for “" + state.q + "”" }), h("p", { class: "muted", text: "Try a different word, or clear the search." }), h("button", { class: "btn", type: "button", text: "Clear search", onclick: () => clearBtn.click() }));
    if (state.filter === "spaces") return h("div", { class: "empty", "data-empty": "spaces" }, h("div", { class: "empty-ic", html: icon("sparkle", 28) }), h("h3", { text: "No Spaces yet" }), h("p", { class: "muted", text: "Spaces are live pages Hermes keeps up to date. They show up here once you have one." }));
    return h("div", { class: "empty", "data-empty": "all" }, h("div", { class: "empty-ic", html: icon("doc", 28) }), h("h3", { text: "Nothing here yet" }),
      h("p", { class: "muted", text: "Ask Hermes for a page or deck; it shows up here." }),
      h("p", { class: "example", text: "Try: “Make a one-page explainer on how our nightly sync works.”" }));
  }

  let loading = false;
  async function load(force) {
    if (loading) return;
    loading = true;
    if (!cache.items) body.replaceChildren(skeletonGrid());
    try {
      const [items, spaces] = await Promise.all([api.deliverables(false), cache.spaces === null && !force ? Promise.resolve(null) : api.spaces().then((r) => r.spaces || []).catch(() => null)]);
      if (!alive) return;
      cache.items = items.deliverables || [];
      if (spaces !== null || cache.spaces === undefined) cache.spaces = spaces;
      cache.at = Date.now();
      paint();
    } catch (e) {
      if (!alive || e.status === 401) return;
      if (cache.items) { toast(e.detail || "Couldn't refresh."); paint(); }
      else body.replaceChildren(errorBlock(e, () => load(true)));
    } finally { loading = false; }
  }

  const onKey = (e) => {
    if (e.key === "/" && !/^(INPUT|TEXTAREA|SELECT)$/.test((e.target.tagName || "")) && !e.metaKey && !e.ctrlKey) { e.preventDefault(); input.focus(); }
  };
  const onVis = () => { if (document.visibilityState === "visible" && Date.now() - cache.at > 30000) load(true); };
  document.addEventListener("keydown", onKey);
  document.addEventListener("visibilitychange", onVis);
  paint();
  load(true);
  return { unmount() { alive = false; document.removeEventListener("keydown", onKey); document.removeEventListener("visibilitychange", onVis); }, reload: () => load(true) };
}

// ---------- archived ----------
export function mountArchived(root, app) {
  let alive = true;
  const body = h("div", { class: "hub-body" });
  const back = h("a", { class: "icon-btn", href: "#/", "aria-label": "Back to Artifacts", html: icon("back") });
  back.addEventListener("click", (e) => { e.preventDefault(); app.back(); });
  root.replaceChildren(h("div", { class: "hub" }, h("header", { class: "hub-head" }, h("div", { class: "title-row" }, h("div", { class: "title-back" }, back, h("h1", { text: "Archived" })))), body));
  async function load() {
    body.replaceChildren(skeletonGrid());
    try {
      const r = await api.deliverables(true);
      if (!alive) return;
      const items = r.deliverables || [];
      if (!items.length) { body.replaceChildren(h("div", { class: "empty", "data-empty": "archived" }, h("div", { class: "empty-ic", html: icon("archive", 28) }), h("h3", { text: "Nothing archived" }), h("p", { class: "muted", text: "Archived artifacts wait here until you restore them." }))); return; }
      body.replaceChildren(h("ul", { class: "arch-list" }, items.map((it) => h("li", { class: "arch-row", data: { id: it.id, item: it.cover_id } },
        h("div", { class: "arch-main" }, h("div", { class: "arch-title", text: it.title }), h("div", { class: "muted small", text: (it.page_count > 1 ? pagesLabel(it.page_count) + " · " : "") + edited(it.updated_at) })),
        h("button", { class: "btn small", type: "button", text: "Restore", onclick: async (e) => {
          e.currentTarget.disabled = true;
          try { await api.patchDeliverable(it.id, { archived: false }); cache.items = null; toast("Restored “" + it.title + "”", { action: { label: "Open", fn: () => app.navigate(deliverableHash(it.id)) } }); load(); } catch (er) { e.currentTarget.disabled = false; toast(er.detail || "Couldn't restore."); }
        } })))));
    } catch (e) { if (alive && e.status !== 401) body.replaceChildren(errorBlock(e, load)); }
  }
  load();
  return { unmount() { alive = false; } };
}

export function invalidateHub() { cache.items = null; }
