/* MOCK bridge: a minimal stand-in for Worker A's bridge, implementing only the spec's postMessage protocol. Tests only. */
(function () {
  var S = "artifact-hub", sent = {}, errs = 0, mode = false, pins = [], showResolved = false, host, root, box, layer, hov = null;
  function post(type, o) { try { parent.postMessage(Object.assign({ source: S, type: type }, o || {}), "*"); } catch (_) {} }
  function mk() {
    if (host) return;
    host = document.createElement("div"); host.setAttribute("data-ah", "");
    host.style.cssText = "position:absolute;top:0;left:0;width:0;height:0;z-index:2147483647";
    (document.body || document.documentElement).appendChild(host);
    root = host.attachShadow({ mode: "open" });
    root.innerHTML = '<style>.o{position:fixed;pointer-events:none;border:2px solid #b4532f;border-radius:4px;background:rgba(180,83,47,.1);display:none}' +
      '.m{position:absolute;min-width:20px;height:20px;border-radius:10px;background:#b4532f;color:#fff;font:600 12px/20px system-ui;text-align:center;cursor:pointer;padding:0 5px;box-sizing:border-box}' +
      '.m.r{background:#777}</style><div class="o"></div><div class="l"></div>';
    box = root.querySelector(".o"); layer = root.querySelector(".l");
  }
  function sel(el) {
    if (!el || el === document.body) return "body";
    if (el.id && /^[A-Za-z][\w-]*$/.test(el.id)) return "#" + el.id;
    var parts = [];
    while (el && el.nodeType === 1 && el !== document.body) {
      if (el.id && /^[A-Za-z][\w-]*$/.test(el.id)) { parts.unshift("#" + el.id); break; }
      var i = 1, s = el; while ((s = s.previousElementSibling)) if (s.tagName === el.tagName) i++;
      parts.unshift(el.tagName.toLowerCase() + ":nth-of-type(" + i + ")"); el = el.parentElement;
    }
    return parts.join(" > ");
  }
  function find(a) {
    var el = null; try { el = document.querySelector(a.selector); } catch (_) {}
    if (!el && a.text) { var all = document.body.querySelectorAll("*"); for (var i = 0; i < all.length; i++) if (!all[i].children.length && all[i].textContent.trim().slice(0, 120) === a.text) { el = all[i]; break; } }
    return el;
  }
  function inHost(t) { return t === host || (t && t.closest && t.closest("[data-ah]")); }
  document.addEventListener("mousemove", function (e) {
    if (!mode) return; mk(); var el = e.target; if (inHost(el)) return; hov = el;
    var r = el.getBoundingClientRect(); box.style.cssText = "display:block;left:" + r.left + "px;top:" + r.top + "px;width:" + r.width + "px;height:" + r.height + "px";
  }, true);
  document.addEventListener("click", function (e) {
    if (!mode || inHost(e.target)) return;
    e.preventDefault(); e.stopPropagation();
    var el = e.target, r = el.getBoundingClientRect();
    post("pick", {
      anchor: { selector: sel(el), text: (el.innerText || el.textContent || "").trim().slice(0, 120), xpct: r.width ? (e.clientX - r.left) / r.width : 0.5, ypct: r.height ? (e.clientY - r.top) / r.height : 0.5, snippet: el.outerHTML.slice(0, 2000) },
      rect: { x: r.left, y: r.top, width: r.width, height: r.height, left: r.left, top: r.top, right: r.right, bottom: r.bottom }
    });
  }, true);
  document.addEventListener("keydown", function (e) { if (!mode && !/^(INPUT|TEXTAREA)$/.test((e.target || {}).tagName || "") && (e.key === "Escape" || e.key === "c" || e.key === "p")) post("key", { key: e.key }); });
  document.addEventListener("keydown", function (e) { if (mode && e.key === "Escape") { setMode(false); post("modeexit", {}); } }, true);
  function setMode(on) { mode = !!on; mk(); document.documentElement.style.cursor = mode ? "crosshair" : ""; if (!mode) box.style.display = "none"; }
  function draw() {
    if (!layer) return; layer.innerHTML = ""; var positions = [];
    pins.forEach(function (p) {
      var el = find(p.anchor || {}), rect = null;
      if (el && (p.status !== "resolved" || showResolved)) {
        var r = el.getBoundingClientRect(); rect = { x: r.left, y: r.top, width: r.width, height: r.height };
        var m = document.createElement("div"); m.className = "m" + (p.status === "resolved" ? " r" : ""); m.textContent = p.n; m.setAttribute("data-tid", p.tid);
        m.style.left = (r.right + scrollX - 12) + "px"; m.style.top = (r.top + scrollY - 10) + "px";
        m.addEventListener("click", function (ev) { ev.stopPropagation(); post("pinclick", { tid: p.tid }); });
        layer.appendChild(m);
      } else if (!el) rect = null;
      positions.push({ tid: p.tid, rect: rect });
    });
    post("anchors", { positions: positions });
  }
  window.addEventListener("message", function (e) {
    var d = e.data; if (e.source !== parent || !d || d.source !== S) return;
    if (d.type === "mode") setMode(d.comment);
    else if (d.type === "pins") { mk(); pins = d.pins || []; showResolved = !!d.showResolved; draw(); }
    else if (d.type === "focus") { var p = pins.filter(function (x) { return x.tid === d.tid; })[0], el = p && find(p.anchor || {}); if (el) { el.scrollIntoView({ block: "center" }); mk(); var r = el.getBoundingClientRect(); box.style.cssText = "display:block;left:" + r.left + "px;top:" + r.top + "px;width:" + r.width + "px;height:" + r.height + "px"; setTimeout(function () { if (!mode) box.style.display = "none"; }, 1200); } }
    else if (d.type === "scrollto") window.scrollTo(0, d.y || 0);
  });
  var tick = 0; window.addEventListener("scroll", function () { if (tick) return; tick = setTimeout(function () { tick = 0; post("scroll", { y: scrollY }); }, 100); }, { passive: true });
  window.addEventListener("error", function (e) { if (errs++ < 3) post("error", { message: String(e.message || e) }); });
  window.addEventListener("unhandledrejection", function (e) { if (errs++ < 3) post("error", { message: String(e.reason) }); });
  function ready() { post("ready", { height: document.documentElement.scrollHeight, title: document.title }); }
  if (document.readyState === "complete") ready(); else window.addEventListener("load", ready);
})();
