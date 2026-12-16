/* "This screen isn't working": answers the host page's request for a cleaned copy of what this frame shows right now.
   Included in the artifact bridge (render.py) and in the Space bridge (spaces_render.py). The frame never sends this on its own: it
   answers only a request that comes from its parent window (the hub page, after Andrew's tap), with the same id. The copy has no
   script, frame, object, base, meta refresh, inline handler or javascript: URL; form values are baked in; the server redraws it with
   scripts off. Never throws into the page. */
(function () {
  "use strict";
  try {
    if (window.__ahSnapshotProbe) return;
    window.__ahSnapshotProbe = true;
    var MAX_HTML = 1400000;
    function txt(el, n) { return String((el && (el.innerText || el.textContent)) || "").replace(/\s+/g, " ").trim().slice(0, n || 80); }
    function clean(root) {
      var kill = root.querySelectorAll("script,noscript,iframe,frame,frameset,object,embed,applet,base,[data-artifact-hub],[data-artifact-hub-host],meta[http-equiv]");
      for (var i = 0; i < kill.length; i++) if (kill[i].parentNode) kill[i].parentNode.removeChild(kill[i]);
      var all = root.querySelectorAll("*");
      for (var j = 0; j < all.length; j++) {
        var at = all[j].attributes;
        for (var k = at.length - 1; k >= 0; k--) {
          var nm = at[k].name.toLowerCase(), v = String(at[k].value || "");
          if (nm.indexOf("on") === 0 || ((nm === "href" || nm === "src" || nm === "action" || nm === "formaction" || nm === "xlink:href") && /^\s*javascript:/i.test(v))) all[j].removeAttribute(at[k].name);
        }
      }
    }
    function bake(src, dst) {
      var a = src.querySelectorAll("input,textarea,select"), b = dst.querySelectorAll("input,textarea,select");
      for (var i = 0; i < a.length && i < b.length; i++) {
        var s = a[i], d = b[i], t = (s.type || "").toLowerCase();
        if (s.tagName === "TEXTAREA") d.textContent = s.value;
        else if (s.tagName === "SELECT") { for (var o = 0; o < s.options.length; o++) { if (s.options[o].selected) d.options[o].setAttribute("selected", ""); else d.options[o].removeAttribute("selected"); } }
        else if (t === "checkbox" || t === "radio") { if (s.checked) d.setAttribute("checked", ""); else d.removeAttribute("checked"); }
        else if (t !== "password" && t !== "file") d.setAttribute("value", s.value);
        else d.removeAttribute("value");
      }
    }
    function bakeCanvas(src, dst) {
      var a = src.querySelectorAll("canvas"), b = dst.querySelectorAll("canvas");
      for (var i = 0; i < a.length && i < b.length && i < 8; i++) {
        try { var img = document.createElement("img"); img.setAttribute("src", a[i].toDataURL("image/png")); img.setAttribute("style", "width:" + a[i].clientWidth + "px;height:" + a[i].clientHeight + "px;display:block"); b[i].parentNode.replaceChild(img, b[i]); } catch (e) {}
      }
    }
    function snap() {
      var de = document.documentElement, clone = de.cloneNode(true);
      // a scrolled inner box keeps its position as data-ah-scroll on the copy; the server applies it after loading the copy
      var orig = de.querySelectorAll("*"), cl = clone.querySelectorAll("*"), nsc = 0;
      for (var i = 0; i < orig.length && i < cl.length; i++) {
        var o = orig[i];
        if (o.scrollTop > 0 && o.scrollHeight > o.clientHeight && nsc < 40 && o !== document.body && o !== de) { cl[i].setAttribute("data-ah-scroll", String(Math.round(o.scrollTop))); nsc++; }
      }
      bake(de, clone); bakeCanvas(de, clone); clean(clone);
      var html = "<!DOCTYPE html>" + clone.outerHTML;
      var sheetEl = document.querySelector("#sheet.on,#sheet.open,.sheet.on,.sheet.open,dialog[open],[aria-modal=true]:not([hidden])");
      var heading = sheetEl && (sheetEl.querySelector("#sh-title,h1,h2,h3,[role=heading]") || sheetEl);
      var sel = [], picks = document.querySelectorAll("[role=tab][aria-selected=true],[aria-current=page],[aria-current=true],.tab.on,.tab.active,.seg-b.on,[data-tab].on,[data-kid].on");
      for (var p = 0; p < picks.length && sel.length < 6; p++) { var t = txt(picks[p], 60); if (t) sel.push(t); }
      var latest = (window.SPACE && window.SPACE.latest) || {};
      return {
        html: html.length > MAX_HTML ? "" : html, too_big: html.length > MAX_HTML,
        sx: Math.max(0, Math.round(window.pageXOffset || 0)), sy: Math.max(0, Math.round(window.pageYOffset || 0)),
        vw: Math.round(window.innerWidth || 0), vh: Math.round(window.innerHeight || 0),
        dark: !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches),
        tab: sel[0] || "", selected: sel, sheet: sheetEl ? txt(heading, 120) : "", title: txt(document.querySelector("title"), 120),
        data_time: String(latest.collected_at || latest.generated_at || latest.updated_at || "").slice(0, 40)
      };
    }
    window.addEventListener("message", function (e) {
      try {
        var d = e.data;
        if (e.source !== window.parent || !d || typeof d !== "object" || typeof d.id !== "string" || d.id.length > 60) return;
        if (d.source === "artifact-hub" && d.type === "snapshot-request") window.parent.postMessage({ source: "artifact-hub", type: "snapshot", id: d.id, snap: snap() }, "*");
        else if (d.type === "hermes-space-snapshot-request") window.parent.postMessage({ type: "hermes-space-snapshot", id: d.id, snap: snap() }, "*");
      } catch (err) {
        try { window.parent.postMessage({ source: "artifact-hub", type: "snapshot", id: String((e.data || {}).id || ""), snap: null, error: String(err).slice(0, 120) }, "*"); } catch (e2) {}
      }
    });
  } catch (e) {}
})();
