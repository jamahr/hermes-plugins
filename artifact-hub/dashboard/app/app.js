// Artifacts: hash router, sign-in handling, Spaces route glue. Entry module.
import { h, icon, parseHash } from "./util.js";
import { fetchJSON, BASE, SPACES_API, APP_PATH, loginUrl } from "./api.js";
import { toast, closeTopSheet, sheetOpen, closePopover } from "./ui.js";
import { mountHub, mountArchived } from "./hub.js";
import { mountViewer } from "./viewer.js";

export { fetchJSON, toast };

const root = document.getElementById("app");
// A Space's own entry page (app/s/<id>/index.html, made by tests/webapp/make_space_pages.py) carries data-space=<id>: its own title,
// icon and manifest for "Add to Home Screen" (iOS takes them from the page that is open). The hub page has no such attribute.
const SPACE_PAGE = document.documentElement.getAttribute("data-space") || "";
let current = null;
let depth = 0;

const app = {
  navigate(hash, replace) {
    if (replace) history.replaceState({ ah: depth }, "", hash);
    else { depth += 1; history.pushState({ ah: depth }, "", hash); }
    route();
  },
  back() {
    if (history.state && typeof history.state.ah === "number" && history.state.ah > 0) history.back();
    else app.navigate("#/", true);
  },
};

// ---------- sign-in ----------
window.addEventListener("ah:signin", (e) => {
  const auto = e.detail && e.detail.auto;
  if (current && current.unmount) { try { current.unmount(); } catch (_) {} current = null; }
  root.replaceChildren(h("div", { class: "center-screen", "data-state": "signin" },
    h("img", { class: "logo", src: new URL("icon.svg", import.meta.url).href, alt: "" }),
    h("h1", { text: "Sign in to see your artifacts" }),
    h("p", { class: "muted", text: auto ? "Taking you to your Hermes dashboard sign-in…" : "This page uses your Hermes dashboard sign-in. Safari keeps you signed in for 30 days." }),
    h("a", { class: "btn primary", href: loginUrl(), text: "Sign in" })));
});

// ---------- Spaces route ----------
function mountSpaceRoute(container, spaceId) {
  let handle = null, alive = true;
  const titleEl = h("div", { class: "vt-name static", text: "Space" });
  const back = h("a", { class: "icon-btn back", href: "#/", "aria-label": "Back to Artifacts", html: icon("back") });
  back.addEventListener("click", (e) => { e.preventDefault(); app.back(); });
  const host = h("div", { class: "space-host" });
  container.replaceChildren(h("div", { class: "viewer space" }, h("header", { class: "vbar" }, back, h("div", { class: "vt" }, titleEl, h("div", { class: "vt-sub", text: "Space" }))), h("div", { class: "vbody" }, host)));
  const ctx = {
    apiBase: SPACES_API,
    renderBase: BASE + "/api/plugins/artifact-hub",
    fetchJSON,
    toast,
    navigate: (hash) => app.navigate(hash),
    setTitle: (t) => { titleEl.textContent = t || "Space"; host.classList.add("titled"); if (!SPACE_PAGE) document.title = (t || "Space") + " · Artifacts"; },
    theme: window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
  };
  (async () => {
    const m = await import("./spaces.js").catch(() => null);
    if (!alive) return;
    if (m && typeof m.mountSpace === "function") {
      try { handle = await m.mountSpace(host, spaceId, ctx); } catch (e) { if (alive) host.replaceChildren(stub("This Space couldn't open", (e && (e.error || e.message)) || "Try again in a moment.")); }
    } else host.replaceChildren(stub("Spaces viewer coming", "Spaces will open here soon. For now they stay in the desktop app."));
    if (!alive && handle && handle.unmount) handle.unmount();
  })();
  return { unmount() { alive = false; if (handle && handle.unmount) { try { handle.unmount(); } catch (_) {} } if (!SPACE_PAGE) document.title = "Artifacts"; } };
}

// On the hub page, a Space that has its own entry page opens there (one replace, no extra history entry), so that "Add to Home Screen"
// sees that page's icon and name. A Space without one (a new Space before the script ran) opens in place with its own title.
async function ownPageUrl(spaceId) {
  try {
    // s/index.json lists the Spaces that have a page of their own (one small file that always exists: no 404 in the console for the rest)
    const res = await fetch(new URL("s/index.json", location.href), { cache: "no-store", credentials: "same-origin" });
    if (!res.ok || !/json/i.test(res.headers.get("content-type") || "")) return null;
    const list = await res.json();
    if (!list || !Array.isArray(list.spaces) || !list.spaces.includes(spaceId)) return null;
    return new URL("s/" + encodeURIComponent(spaceId) + "/index.html", location.href).href + "#/s/" + encodeURIComponent(spaceId);
  } catch (_) { return null; }
}

function mountSpaceEntry(container, spaceId) {
  let inner = null, gone = false;
  (async () => {
    const url = SPACE_PAGE ? null : await ownPageUrl(spaceId);
    if (gone) return;
    if (url) { location.replace(url); return; }
    inner = mountSpaceRoute(container, spaceId);
  })();
  return { unmount() { gone = true; if (inner) inner.unmount(); } };
}

function stub(title, text) {
  return h("div", { class: "center-screen", "data-state": "spaces-stub" }, h("h1", { text: title }), h("p", { class: "muted", text }), h("a", { class: "btn primary", href: "#/", text: "Back to Artifacts" }));
}

// ---------- router ----------
function route() {
  if (current && current.unmount) { try { current.unmount(); } catch (_) {} }
  current = null;
  closePopover();
  while (sheetOpen()) closeTopSheet();
  const { path, params } = parseHash();
  window.scrollTo(0, 0);
  document.documentElement.classList.remove("in-viewer");
  let m;
  if ((m = /^\/d\/([^/]+)$/.exec(path))) { document.documentElement.classList.add("in-viewer"); current = mountViewer(root, app, null, params, { did: decodeURIComponent(m[1]) }); }
  else if ((m = /^\/a\/([^/]+)$/.exec(path))) { document.documentElement.classList.add("in-viewer"); current = mountViewer(root, app, decodeURIComponent(m[1]), params); }
  else if ((m = /^\/s\/([^/]+)$/.exec(path))) { document.documentElement.classList.add("in-viewer"); current = mountSpaceEntry(root, decodeURIComponent(m[1])); }
  else if (path === "/archived") current = mountArchived(root, app);
  else current = mountHub(root, app);
}

window.addEventListener("hashchange", () => {
  if (!history.state || typeof history.state.ah !== "number") history.replaceState({ ah: depth + 1 }, "");
  depth = history.state.ah;
  route();
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (sheetOpen()) { e.preventDefault(); closeTopSheet(); return; }
  if (current && current.onEscape && current.onEscape()) e.preventDefault();
});

// Back from sign-in: restore the route the user asked for.
try {
  const ret = localStorage.getItem("ah.return");
  if (ret && (!location.hash || location.hash === "#/" || location.hash === "#")) history.replaceState(null, "", ret);
  if (ret) localStorage.removeItem("ah.return");
} catch (_) {}

history.replaceState({ ah: 0 }, "");
depth = 0;
if (!location.hash) history.replaceState({ ah: 0 }, "", SPACE_PAGE ? "#/s/" + encodeURIComponent(SPACE_PAGE) : "#/");
route();
