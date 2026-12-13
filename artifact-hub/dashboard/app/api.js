// Shared fetch layer. Exports fetchJSON so other modules (spaces.js) can reuse it without globals.

export const BASE = location.pathname.split("/dashboard-plugins/")[0] || "";
export const API = BASE + "/api/plugins/artifact-hub";
export const SPACES_API = BASE + "/api/plugins/hermes-spaces";
export const APP_PATH = location.pathname;

export class ApiError extends Error {
  constructor(status, error, detail) {
    super(detail || error || "Request failed");
    this.status = status;
    this.error = error || "error";
    this.detail = detail || "";
  }
}

// Loop guard: if we were just sent to /login and came back still signed out, show the button instead of redirecting again.
function redirectToLogin() {
  try { localStorage.setItem("ah.return", location.hash || "#/"); } catch (_) {}
  let recent = false;
  try { recent = Date.now() - (+sessionStorage.getItem("ah.redirected") || 0) < 20000; sessionStorage.setItem("ah.redirected", String(Date.now())); } catch (_) {}
  window.dispatchEvent(new CustomEvent("ah:signin", { detail: { auto: !recent } }));
  if (!recent) location.assign(BASE + "/login?next=" + encodeURIComponent(APP_PATH));
}

export function loginUrl() { return BASE + "/login?next=" + encodeURIComponent(APP_PATH); }

export async function fetchJSON(url, opts) {
  const o = Object.assign({ credentials: "same-origin" }, opts || {});
  const headers = Object.assign({ Accept: "application/json" }, o.headers || {});
  if (o.body !== undefined && o.body !== null && typeof o.body === "object" && !(o.body instanceof FormData) && !(o.body instanceof Blob)) {
    o.body = JSON.stringify(o.body);
    headers["Content-Type"] = "application/json";
  }
  if (o.method && o.method.toUpperCase() !== "GET" && !headers["Content-Type"]) headers["Content-Type"] = "application/json";  // the API refuses writes without it (415)
  o.headers = headers;
  let res;
  try {
    res = await fetch(url, o);
  } catch (_) {
    throw new ApiError(0, "offline", "Can't reach your Hermes server. Check your connection and try again.");
  }
  if (res.status === 401) {
    redirectToLogin();
    throw new ApiError(401, "unauthenticated", "Sign in to continue.");
  }
  let data = null;
  const text = await res.text();
  if (text) { try { data = JSON.parse(text); } catch (_) { data = null; } }
  if (!res.ok) {
    const detail = data && (data.detail || data.error);
    throw new ApiError(res.status, (data && data.error) || "http_" + res.status, typeof detail === "string" ? detail : res.status >= 500 ? "Your Hermes server had a problem (" + res.status + "). Try again in a moment." : "Request failed (" + res.status + ").");
  }
  try { sessionStorage.removeItem("ah.redirected"); } catch (_) {}
  return data == null ? {} : data;
}

const json = (method, body) => ({ method, body: body || {} });

export const api = {
  health: () => fetchJSON(API + "/health"),
  items: (archived) => fetchJSON(API + "/items" + (archived ? "?archived=1" : "")),
  item: (id) => fetchJSON(API + "/items/" + encodeURIComponent(id)),
  poll: (id) => fetchJSON(API + "/items/" + encodeURIComponent(id) + "/poll"),
  patch: (id, body) => fetchJSON(API + "/items/" + encodeURIComponent(id), json("PATCH", body)),
  duplicate: (id, title) => fetchJSON(API + "/items/" + encodeURIComponent(id) + "/duplicate", json("POST", title ? { title } : {})),
  restore: (id, version) => fetchJSON(API + "/items/" + encodeURIComponent(id) + "/restore", json("POST", { version })),
  share: (id) => fetchJSON(API + "/items/" + encodeURIComponent(id) + "/share"),
  createShare: (id, expires_in_days) => fetchJSON(API + "/items/" + encodeURIComponent(id) + "/share", json("POST", { expires_in_days })),
  shareExpiry: (id, expires_in_days) => fetchJSON(API + "/items/" + encodeURIComponent(id) + "/share", json("POST", { expires_in_days, change_expiry: true })),
  updateShare: (id) => fetchJSON(API + "/items/" + encodeURIComponent(id) + "/share/update", json("POST", {})),
  stopShare: (id) => fetchJSON(API + "/items/" + encodeURIComponent(id) + "/share", { method: "DELETE" }),
  activity: (id) => fetchJSON(API + "/items/" + encodeURIComponent(id) + "/activity?limit=100"),
  comments: (id) => fetchJSON(API + "/items/" + encodeURIComponent(id) + "/comments"),
  addComment: (id, body) => fetchJSON(API + "/items/" + encodeURIComponent(id) + "/comments", json("POST", body)),
  submitDecisions: (id, body) => fetchJSON(API + "/items/" + encodeURIComponent(id) + "/decisions", json("POST", body)),
  reply: (id, tid, body) => fetchJSON(API + "/items/" + encodeURIComponent(id) + "/comments/" + encodeURIComponent(tid) + "/reply", json("POST", body)),
  deleteThread: (id, tid) => fetchJSON(API + "/items/" + encodeURIComponent(id) + "/comments/" + encodeURIComponent(tid), json("DELETE")),
  setThread: (id, tid, status) => fetchJSON(API + "/items/" + encodeURIComponent(id) + "/comments/" + encodeURIComponent(tid), json("PATCH", { status })),
  cancelJob: (id, jid) => fetchJSON(API + "/items/" + encodeURIComponent(id) + "/jobs/" + encodeURIComponent(jid), { method: "DELETE" }),
  job: (id, jid) => fetchJSON(API + "/items/" + encodeURIComponent(id) + "/jobs/" + encodeURIComponent(jid)),
  thumbnail: (id, body) => fetchJSON(API + "/items/" + encodeURIComponent(id) + "/thumbnail", json("POST", body)),
  projects: () => fetchJSON(API + "/projects"),
  feedback: (text, itemId) => fetchJSON(API + "/feedback", json("POST", itemId ? { text, item_id: itemId } : { text })),
  spaces: () => fetchJSON(SPACES_API + "/spaces"),
  // deliverables: what the Artifacts page lists; each holds pages (the items above)
  deliverables: (archived, q, project) => fetchJSON(API + "/deliverables" + (archived || q || project ? "?" : "") + [archived ? "archived=1" : "", q ? "q=" + encodeURIComponent(q) : "", project ? "project=" + encodeURIComponent(project) : ""].filter(Boolean).join("&")),
  deliverable: (id) => fetchJSON(API + "/deliverables/" + encodeURIComponent(id)),
  patchDeliverable: (id, body) => fetchJSON(API + "/deliverables/" + encodeURIComponent(id), json("PATCH", body)),
  mergeDeliverable: (id, into) => fetchJSON(API + "/deliverables/" + encodeURIComponent(id) + "/merge", json("POST", { into })),
  movePage: (itemId, body) => fetchJSON(API + "/items/" + encodeURIComponent(itemId) + "/move", json("POST", body)),
};

export const renderUrl = (id, v, bust) => API + "/items/" + encodeURIComponent(id) + "/render" + (v || bust ? "?" : "") + (v ? "v=" + v : "") + (v && bust ? "&" : "") + (bust ? "r=" + bust : "");
export const exportUrl = (id, fmt, v) => API + "/items/" + encodeURIComponent(id) + "/export?fmt=" + fmt + (v ? "&v=" + v : "");
export const manifestUrl = (id) => API + "/items/" + encodeURIComponent(id) + "/manifest.json";
export const iconUrl = (id, size) => API + "/items/" + encodeURIComponent(id) + "/icon-" + (size || 192) + ".png";

export const deliverableHash = (did, pid) => "#/d/" + encodeURIComponent(did) + (pid ? "?p=" + encodeURIComponent(pid) : "");

export function viewerUrl(item) {
  return (item && item.viewer_url) || location.origin + APP_PATH + "#/a/" + encodeURIComponent(item.id);
}
