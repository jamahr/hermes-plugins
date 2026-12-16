// "This screen isn't working": one sheet, one box, one Send. Opened from the ⋯ menu of an artifact page, a Desk page or a Space.
// At the moment of the tap the page's own bridge is asked for a cleaned copy of what it shows (the frame is a sandboxed,
// opaque-origin document: this host can never read it, and the frame can never file anything by itself). Send posts his words,
// the optional reasons, the state and that copy to /screen-feedback; the server files it under that screen's FEEDBACK.md.
import { h } from "./util.js";
import { API, fetchJSON } from "./api.js";
import { openSheet, toast } from "./ui.js";

export const CHIPS = ["Can't tell if it's good or bad", "Don't know what you want from me", "Too much text", "Looks wrong or out of date"];
export const FLAG_LABEL = "This screen isn't working";
const SNAP_MS = 2500;
const DRAFT_KEY = "ah.flagdraft";
const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const phone = () => window.matchMedia("(max-width: 820px)").matches;
const dark = () => window.matchMedia("(prefers-color-scheme: dark)").matches;

// An older server has no route: the menu item stays hidden. The probe is the server's own /health (it exists on every version, so
// there is no 404 in the console); `features` lists "screen-feedback" only when this server has the route.
const probes = new Map();
export function flagAvailable(api = API) {
  if (!probes.has(api)) probes.set(api, fetch(api + "/health", { credentials: "same-origin", headers: { Accept: "application/json" } })
    .then((r) => (r.ok ? r.json() : null)).then((j) => !!(j && Array.isArray(j.features) && j.features.includes("screen-feedback")), () => false));
  return probes.get(api);
}

// Ask the frame for its cleaned copy. Only a reply from that frame's window with our id counts. Resolves null on silence or refusal.
export function requestSnapshot(frame, protocol) {
  return new Promise((resolve) => {
    const id = rid();
    let done = false, timer = 0;
    const finish = (v) => { if (done) return; done = true; clearTimeout(timer); window.removeEventListener("message", on); resolve(v); };
    const on = (e) => {
      const d = e.data;
      if (!frame || e.source !== frame.contentWindow || !d || typeof d !== "object" || d.id !== id) return;
      const ok = protocol === "space" ? d.type === "hermes-space-snapshot" : d.source === "artifact-hub" && d.type === "snapshot";
      if (ok) finish(d.snap && typeof d.snap === "object" ? d.snap : null);
    };
    window.addEventListener("message", on);
    timer = setTimeout(() => finish(null), SNAP_MS);
    try {
      frame.contentWindow.postMessage(protocol === "space" ? { type: "hermes-space-snapshot-request", id } : { source: "artifact-hub", type: "snapshot-request", id }, "*");
    } catch (_) { finish(null); }
  });
}

const str = (v, n) => String(typeof v === "string" ? v : "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim().slice(0, n);
const int = (v) => { const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : 0; return Math.max(0, Math.min(1e6, n)); };

// opts: { kind: 'item'|'space', id, title, frame, protocol: 'item'|'space', version?, dataTime?, hash?, apiBase? (the artifact-hub API; default: this app's) }
export function flagScreen(opts) {
  const snapP = requestSnapshot(opts.frame, opts.protocol);   // taken NOW, before the sheet covers anything and before he types
  const at = new Date();
  let busy = false;

  const build = async () => {
    const s = (await snapP) || {};
    const st = {
      hash: str(opts.hash || location.hash, 300), tab: str(s.tab, 80), sheet: str(s.sheet, 120), selected: Array.isArray(s.selected) ? s.selected.slice(0, 6).map((x) => str(x, 80)).filter(Boolean) : [],
      scroll_x: int(s.sx), scroll_y: int(s.sy), viewport: { w: int(window.innerWidth), h: int(window.innerHeight) },
      frame: { w: int(s.vw || (opts.frame && opts.frame.clientWidth)), h: int(s.vh || (opts.frame && opts.frame.clientHeight)) },
      theme: s.dark === true || (s.dark === undefined && dark()) ? "dark" : "light", device: phone() ? "phone" : "desktop",
      data_time: str(s.data_time || opts.dataTime, 40), client_time: at.toISOString(), page: str(s.title, 120),
    };
    if (opts.version) st.version = int(opts.version);
    const snapshot = s.html ? { html: String(s.html), sx: int(s.sx), sy: int(s.sy), vw: int(s.vw), vh: int(s.vh), dark: s.dark === true } : null;
    return { st, snapshot };
  };
  const captured = build();

  openSheet({
    title: FLAG_LABEL, className: "sheet-sm sheet-flag",
    render: (body, { close }) => {
      const ta = h("textarea", { class: "field", rows: "4", maxlength: "2000", placeholder: "What's wrong? Type it, or use your keyboard's mic.", "aria-label": "What is wrong with this screen", autocomplete: "off", enterkeyhint: "send" });
      const picked = new Set();
      const status = h("p", { class: "flag-status small", role: "status", "aria-live": "polite" });
      const send = h("button", { class: "btn primary flag-send", type: "button", text: "Send", disabled: true });
      const sync = () => { send.disabled = busy || !(ta.value.trim() || picked.size); };
      try { const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null"); if (d && d.k === opts.kind + ":" + opts.id && typeof d.t === "string" && Date.now() - (d.at || 0) < 864e5) ta.value = d.t.slice(0, 2000); } catch (_) {}
      const keep = () => { try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ k: opts.kind + ":" + opts.id, t: ta.value, at: Date.now() })); } catch (_) {} };
      const chips = h("div", { class: "flag-chips", role: "group", "aria-label": "Quick reasons (optional)" }, CHIPS.map((label) => {
        const b = h("button", { class: "chip-btn", type: "button", "aria-pressed": "false", text: label });
        b.addEventListener("click", () => { const on = !picked.has(label); if (on) picked.add(label); else picked.delete(label); b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); sync(); });
        return b;
      }));
      ta.addEventListener("input", () => { keep(); sync(); });
      ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !send.disabled) { e.preventDefault(); send.click(); } });
      send.addEventListener("click", async () => {
        if (busy) return;
        busy = true; sync(); send.textContent = "Sending…"; status.textContent = ""; status.classList.remove("err");
        try {
          const { st, snapshot } = await captured;
          const payload = { surface: { kind: opts.kind, id: opts.id, title: str(opts.title, 160) }, words: ta.value.trim(), chips: [...picked], state: st };
          if (snapshot) payload.snapshot = snapshot;
          const res = await fetchJSON((opts.apiBase || API) + "/screen-feedback", { method: "POST", body: payload });
          try { localStorage.removeItem(DRAFT_KEY); } catch (_) {}
          close();
          toast(res.message || "Filed. Hermes will pick it up.", { ms: 6000 });
        } catch (e) {
          busy = false; send.textContent = "Send"; sync(); keep();
          status.classList.add("err");
          status.textContent = (e && e.status === 0 ? "Couldn't reach your Hermes server. " : "Couldn't send. " + (e && e.detail ? e.detail + " " : "")) + "Your words are still here: tap Send to try again.";
        }
      });
      body.append(
        ta, h("p", { class: "flag-hint small muted", text: "Tap any that fit (optional). Nothing is sent until you tap Send." }), chips,
        h("p", { class: "flag-note small muted", text: "Sent with your words: which screen this is, what was open on it (tab, sheet, how far you scrolled), the size and theme, and a picture Hermes redraws on the server. It goes into this screen's feedback log for Hermes to pick up, and nothing leaves your Hermes server. No screenshot needed." }),
        status,
        h("div", { class: "btn-row" }, h("button", { class: "btn", type: "button", text: "Cancel", onclick: () => close() }), send));
      sync();
    },
  });
}
