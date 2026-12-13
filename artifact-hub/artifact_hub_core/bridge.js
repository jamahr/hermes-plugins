/* artifact-hub bridge: injected inline by /items/{id}/render. Talks to the viewer page by postMessage only.
   Element picking and selector/text re-anchoring are modelled on MrSakal/hermes-artifacts assets/bridge.js (MIT);
   this file is a smaller, independent implementation. Never throws into the artifact. */
(function () {
  "use strict";
  try {
    if (window.__artifactHubBridge) return;
    window.__artifactHubBridge = true;
    var SRC = "artifact-hub";
    var doc = document, root = doc.documentElement;
    var commentMode = false, pins = [], showResolved = false, hoverEl = null, errors = 0;
    var host, shadow, outline, layer, markers = {}, activeTid = null, tint = { accent: "#b4532f", ink: "#ffffff", soft: "rgba(180,83,47,.12)" };
    var PIN = 24, FAN = 18, NEAR = 24, MAX_FAN = 4, BIG_W = 300, BIG_H = 200, INSET = 4;

    function send(type, data) {
      try {
        var m = { source: SRC, type: type };
        for (var k in data) if (Object.prototype.hasOwnProperty.call(data, k)) m[k] = data[k];
        parent.postMessage(m, "*");
      } catch (e) {}
    }
    function esc(s) { try { return CSS.escape(s); } catch (e) { return String(s).replace(/[^\w-]/g, "\\$&"); } }
    function norm(s) { return String(s || "").replace(/\s+/g, " ").trim(); }
    function isHost(el) { return el === host || (host && host.contains && host.contains(el)); }
    function uniq(sel) { try { return doc.querySelectorAll(sel).length === 1; } catch (e) { return false; } }

    function selectorOf(el) {
      if (!el || el === doc.body || el === root) return "body";
      var parts = [], depth = 0;
      while (el && el.nodeType === 1 && el !== doc.body && el !== root && depth < 10) {
        var piece = null;
        if (el.id && uniq("#" + esc(el.id))) { parts.unshift("#" + esc(el.id)); break; }
        var attrs = el.attributes || [];
        for (var i = 0; i < attrs.length && !piece; i++) {
          var a = attrs[i];
          if (/^data-/.test(a.name) && a.value && a.value.length < 60 && a.name.indexOf("data-artifact-hub") !== 0) {
            var s = el.tagName.toLowerCase() + "[" + a.name + "=\"" + a.value.replace(/["\\]/g, "\\$&") + "\"]";
            if (uniq(s)) piece = s;
          }
        }
        if (piece) { parts.unshift(piece); break; }
        var tag = el.tagName.toLowerCase(), n = 1, sib = el;
        while ((sib = sib.previousElementSibling)) if (sib.tagName === el.tagName) n++;
        parts.unshift(tag + ":nth-of-type(" + n + ")");
        el = el.parentElement; depth++;
      }
      var out = parts.join(" > ");
      return /^(#|[a-z]+\[data-)/.test(out) || !out ? out || "body" : "body > " + out;
    }

    function textOf(el) { return norm(el.innerText || el.textContent).slice(0, 120); }

    function findByText(text) {
      if (!text) return null;
      var key = text.slice(0, 60), best = null, all;
      try { all = doc.body ? doc.body.querySelectorAll("*") : []; } catch (e) { return null; }
      for (var i = 0; i < all.length; i++) {
        var el = all[i];
        if (isHost(el) || /^(SCRIPT|STYLE|NOSCRIPT)$/.test(el.tagName)) continue;
        if (norm(el.innerText || el.textContent).indexOf(key) === 0) best = el; // later = deeper for nested matches
      }
      return best;
    }
    function resolve(anchor) {
      if (!anchor) return null;
      var el = null;
      try { if (anchor.selector) el = doc.querySelector(anchor.selector); } catch (e) {}
      if (el && anchor.text) {
        var t = textOf(el), want = norm(anchor.text);
        if (t !== want && t.indexOf(want.slice(0, 30)) !== 0) {
          var alt = findByText(want);
          if (alt) el = alt;
        }
      } else if (!el && anchor.text) {
        el = findByText(norm(anchor.text));
      }
      return el;
    }

    function ensureHost() {
      if (host && host.isConnected) return;
      host = doc.createElement("div");
      host.setAttribute("data-artifact-hub-host", "");
      host.style.cssText = "all:initial;position:absolute;left:0;top:0;width:0;height:0;overflow:visible;z-index:2147483647;";
      shadow = host.attachShadow({ mode: "open" });
      var st = doc.createElement("style");
      st.textContent =
        ".o{position:fixed;pointer-events:none;border:2px solid var(--a);background:var(--as);border-radius:4px;display:none;box-sizing:border-box;z-index:2}" +
        ".l{position:absolute;left:0;top:0;width:0;height:0;overflow:visible}" +
        ".m{position:absolute;box-sizing:border-box;min-width:24px;height:24px;padding:0 3px;transform:translate(-50%,-50%);border-radius:12px;" +
        "background:var(--a);color:var(--i);font:700 12px/20px -apple-system,system-ui,sans-serif;text-align:center;cursor:pointer;pointer-events:auto;" +
        "box-shadow:0 1px 4px rgba(0,0,0,.35);border:2px solid #fff;user-select:none;z-index:1;transition:transform .12s ease,box-shadow .12s ease}" +
        ".m.solo::after{content:\"\";position:absolute;left:-9px;right:-9px;top:-9px;bottom:-9px}" + // bigger touch target, but never for fanned pins: their expanded areas would cover each other
        ".m.r{background:#8a8a8a;color:#fff}" +
        ".m.old{background:#fff;color:var(--a);border:2px dashed var(--a);box-shadow:0 1px 3px rgba(0,0,0,.25)}" +
        ".m.c{padding:0 7px}" +
        ".m.act{z-index:5;transform:translate(-50%,-50%) scale(1.18);box-shadow:0 0 0 2px #fff,0 0 0 5px var(--a),0 3px 10px rgba(0,0,0,.4)}" +
        ".m.p{animation:pulse .9s ease-out 2}" +
        "@keyframes pulse{0%{box-shadow:0 0 0 0 var(--a)}100%{box-shadow:0 0 0 18px transparent}}";
      host.style.setProperty("--a", tint.accent); host.style.setProperty("--i", tint.ink); host.style.setProperty("--as", tint.soft || "rgba(180,83,47,.12)");
      outline = doc.createElement("div"); outline.className = "o";
      layer = doc.createElement("div"); layer.className = "l"; layer.addEventListener("click", onMarkerClick);
      shadow.appendChild(st); shadow.appendChild(layer); shadow.appendChild(outline);
      root.appendChild(host);
    }

    // 2 px accent outline on the commented element for 2 s (restores whatever inline outline it had)
    var flashEl = null, flashTimer = 0, flashPrev = null;
    function unflash() {
      if (!flashEl) return;
      try {
        flashEl.style.setProperty("outline", flashPrev[0], flashPrev[1]); flashEl.style.setProperty("outline-offset", flashPrev[2], flashPrev[3]);
        if (!flashPrev[0]) flashEl.style.removeProperty("outline"); if (!flashPrev[2]) flashEl.style.removeProperty("outline-offset");
      } catch (e) {}
      flashEl = null; clearTimeout(flashTimer);
    }
    function flash(el) {
      unflash();
      try {
        var st = el.style;
        flashPrev = [st.getPropertyValue("outline"), st.getPropertyPriority("outline"), st.getPropertyValue("outline-offset"), st.getPropertyPriority("outline-offset")];
        flashEl = el;
        st.setProperty("outline", "2px solid " + tint.accent, "important"); st.setProperty("outline-offset", "2px", "important");
        flashTimer = setTimeout(unflash, 2000);
      } catch (e) {}
    }

    function rectOf(el) {
      var r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, width: r.width, height: r.height };
    }

    function applyTint() {
      if (!host) return;
      host.style.setProperty("--a", tint.accent); host.style.setProperty("--i", tint.ink); host.style.setProperty("--as", tint.soft);
    }

    // Rects (viewport coords) of every text line in the document (capped): pins try not to sit on any of them.
    function textRects(root_) {
      var out = [];
      try {
        var w = doc.createTreeWalker(root_ || doc.body, 4), n, count = 0, range = doc.createRange();
        while ((n = w.nextNode()) && count++ < 1500) {
          if (!n.nodeValue || !n.nodeValue.trim()) continue;
          var pe = n.parentElement;
          if (!pe || isHost(pe) || /^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA)$/.test(pe.tagName)) continue;
          range.selectNodeContents(n);
          var rs = range.getClientRects();
          for (var i = 0; i < rs.length; i++) if (rs[i].width > 1 && rs[i].height > 1) out.push(rs[i]);
        }
      } catch (e) {}
      return out;
    }
    function overlap(rects, cx, cy) {   // total area of text lines under a pin centred at (cx, cy)
      var h = PIN / 2, area = 0;
      for (var i = 0; i < rects.length; i++) {
        var r = rects[i];
        var w = Math.min(r.right, cx + h) - Math.max(r.left, cx - h), t = Math.min(r.bottom, cy + h) - Math.max(r.top, cy - h);
        if (w > 1 && t > 1) area += w * t;
      }
      return area;
    }

    // Where a pin for element ``el`` sits (document coords). Small elements: top-right corner, 4px inside; if that lands
    // on text, the first free spot among outside-right / above the corner, else the least-covered one. Large elements
    // (images, charts: > 300x200) keep the click point, where it matters.
    // images, charts, video, embeds: the click point is the point; a big text card is not (it would put the pin on text)
    function mediaLike(el, r) {
      if (/^(IMG|CANVAS|SVG|VIDEO|PICTURE|IFRAME|OBJECT|EMBED)$/i.test(el.tagName)) return true;
      try {
        var m = el.querySelector("img,canvas,svg,video,iframe,picture");
        if (!m) return false;
        var q = m.getBoundingClientRect();
        return q.width * q.height >= 0.5 * r.width * r.height;
      } catch (e) { return false; }
    }

    function baseFor(el, anchor, texts, count) {
      var r = el.getBoundingClientRect(), sx = window.pageXOffset || 0, sy = window.pageYOffset || 0, a = anchor || {}, h = PIN / 2;
      if (r.width > BIG_W && r.height > BIG_H && mediaLike(el, r)) {
        var xp = typeof a.xpct === "number" ? a.xpct : 0.5, yp = typeof a.ypct === "number" ? a.ypct : 0.5;
        var x = Math.min(r.right - h - INSET, Math.max(r.left + h + INSET, r.left + r.width * xp));
        var y = Math.min(r.bottom - h - INSET, Math.max(r.top + h + INSET, r.top + r.height * yp));
        return { x: x + sx, y: y + sy, mode: "click", rect: r };
      }
      var vw = root.clientWidth || window.innerWidth || 0;
      var cl = function (x) { return Math.max(h, Math.min(vw - h, x)); };
      var cands = [
        { x: r.right - INSET - h, y: r.top + INSET + h, mode: "in" },
        { x: cl(r.right + INSET + h), y: Math.max(h, r.top + h), mode: "out" },
        { x: cl(r.right - h), y: Math.max(h, r.top - INSET - h), mode: "above" },
        { x: cl(r.right + INSET + h), y: Math.max(h, r.top - INSET - h), mode: "above" },
        { x: cl(r.right - h), y: Math.max(h, r.bottom + INSET + h), mode: "below" }
      ];
      if (r.width < PIN + 2 * INSET || r.height < PIN + 2 * INSET) cands.shift();
      var best = null, bestScore = Infinity, n = Math.max(1, Math.min(count || 1, MAX_FAN));
      for (var i = 0; i < cands.length; i++) {
        var c = cands[i], dir = c.mode === "out" ? 1 : -1, sc = 0;
        // score the whole fan, not just the first pin
        for (var k = 0; k < n; k++) {
          var px = c.x + dir * k * FAN;
          sc += overlap(texts, px, c.y);
          if (px - h < 0 || px + h > vw) sc += 1e6;
        }
        if (sc < bestScore) { best = c; bestScore = sc; }
        if (sc === 0) break;
      }
      return { x: best.x + sx, y: best.y + sy, mode: best.mode, rect: r };
    }

    function mk(key) {
      var m = markers[key];
      if (m) return m;
      m = doc.createElement("div"); m.className = "m"; m.setAttribute("role", "button");
      layer.appendChild(m); markers[key] = m;
      return m;
    }

    function drawPins() {
      try {
        ensureHost(); applyTint();
        var seen = {}, positions = [];
        var groups = [], texts = pins.length ? textRects() : [];  // groups: [{el, items:[{p, base}]}]
        pins.forEach(function (p) {
          var el = resolve(p.anchor);
          var hidden = p.status === "resolved" && !showResolved;
          positions.push({ tid: p.tid, rect: el ? rectOf(el) : null });
          if (!el || hidden) return;
          var g = null;
          for (var i = 0; i < groups.length; i++) if (groups[i].el === el) g = groups[i];
          if (!g) groups.push(g = { el: el, items: [] });
          g.items.push({ p: p });
        });
        groups.forEach(function (g) {
          var first = g.items[0].p;
          g.base = baseFor(g.el, first.anchor, texts, g.items.length);
          g.items.forEach(function (it) { it.base = g.base.mode === "click" ? baseFor(g.el, it.p.anchor, texts, 1) : g.base; });
        });
        groups.forEach(function (g) {
          var clusters = [];
          g.items.sort(function (a, b) { return (a.p.n || 0) - (b.p.n || 0); });
          g.items.forEach(function (it) {
            var c = null;
            for (var i = 0; i < clusters.length; i++) {
              var q = clusters[i][0].base;
              if (Math.abs(q.x - it.base.x) <= NEAR && Math.abs(q.y - it.base.y) <= NEAR) { c = clusters[i]; break; }
            }
            if (c) c.push(it); else clusters.push([it]);
          });
          clusters.forEach(function (c) {
            var base = c[0].base, dir = base.mode === "out" || base.mode === "click" ? 1 : -1;
            var anyActive = c.some(function (it) { return it.p.tid === activeTid; });
            if (c.length > MAX_FAN) {
              var key = "c:" + c[0].p.tid, m = mk(key);
              m.className = "m c solo" + (anyActive ? " act" : "") + (c.every(function (it) { return it.p.old; }) ? " old" : "");
              m.style.left = Math.round(base.x) + "px"; m.style.top = Math.round(base.y) + "px";
              m.textContent = "+" + c.length; m.setAttribute("aria-label", c.length + " comments here");
              m.dataset.tids = c.map(function (it) { return it.p.tid; }).join(",");
              m.dataset.key = key;
              c.forEach(function (it) { markers["t:" + it.p.tid] && (markers["t:" + it.p.tid].style.display = "none"); });
              seen[key] = 1;
              c.forEach(function (it) { seen["t:" + it.p.tid] = 2; });
              return;
            }
            c.forEach(function (it, i) {
              var key = "t:" + it.p.tid, m = mk(key), p = it.p;
              m.style.display = "block";
              m.className = "m" + (c.length === 1 ? " solo" : "") + (p.status === "resolved" ? " r" : "") + (p.old ? " old" : "") + (p.tid === activeTid ? " act" : "");
              // fan along the corner: #1 sits outermost-left when fanning left, so numbers read 1, 2, 3 left to right
              var off = dir < 0 ? -(c.length - 1 - i) * FAN : i * FAN;
              m.style.left = Math.round(base.x + off) + "px";
              m.style.top = Math.round(base.y) + "px";
              m.style.zIndex = p.tid === activeTid ? "5" : String(1 + i);
              m.textContent = String(p.n);
              m.setAttribute("aria-label", "Comment " + p.n);
              m.dataset.tid = p.tid; delete m.dataset.tids;
              seen[key] = 1;
            });
          });
        });
        Object.keys(markers).forEach(function (k) {
          if (!seen[k]) { markers[k].remove(); delete markers[k]; }
          else if (seen[k] === 2) { markers[k].remove(); delete markers[k]; }
        });
        return positions;
      } catch (e) { return []; }
    }

    // One delegated click handler for single pins and "+N" badges.
    function onMarkerClick(ev) {
      var t = ev.target;
      while (t && t !== layer && !(t.classList && t.classList.contains("m"))) t = t.parentNode || t.host;
      if (!t || t === layer || !t.classList) return;
      ev.stopPropagation(); ev.preventDefault();
      if (t.dataset.tids) {
        var r = t.getBoundingClientRect();
        send("clusterclick", { tids: t.dataset.tids.split(","), rect: { x: r.left, y: r.top, width: r.width, height: r.height } });
      } else if (t.dataset.tid) send("pinclick", { tid: t.dataset.tid });
    }

    var posTimer = 0;
    function schedulePositions() {
      if (posTimer) return;
      posTimer = setTimeout(function () {
        posTimer = 0;
        var pos = drawPins();
        if (pins.length) send("anchors", { positions: pos });
      }, 120);
    }

    function anchorFor(el, ev) {
      var r = el.getBoundingClientRect();
      var snippet = ""; try { snippet = (el.outerHTML || "").slice(0, 2000); } catch (e) {}
      return {
        selector: selectorOf(el), text: textOf(el),
        xpct: r.width ? Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)) : 0.5,
        ypct: r.height ? Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height)) : 0.5,
        snippet: snippet
      };
    }

    function pickTarget(ev) {
      var t = ev.target;
      if (isHost(t)) return null;
      if (t && t.nodeType !== 1) t = t.parentElement;
      return t && t !== root ? t : (doc.body || null);
    }

    function onMove(ev) {
      if (!commentMode) return;
      var t = pickTarget(ev);
      if (!t) return;
      if (cuControl(ev)) { if (outline) outline.style.display = "none"; hoverEl = null; return; }
      hoverEl = t;
      ensureHost();
      var r = t.getBoundingClientRect();
      outline.style.cssText = "display:block;left:" + r.left + "px;top:" + r.top + "px;width:" + r.width + "px;height:" + r.height + "px";
    }
    // ---- Desk quick replies ----
    // The viewer decides per page (window.__artifactHubQr, set in the head only for dated, un-archived Desk items) and the
    // page's [data-qr] buttons ship hidden. A tap/click on a visible one sends ONE "qrsend" message (reply text + the anchor
    // of its enclosing tr[id], the same shape as a row pick); the viewer posts the comment. Works with comment mode on or
    // off. Touch: no preventDefault anywhere, so the browser's own click fires. One send per row per 2 s.
    var QR_ON = !!window.__artifactHubQr, QR_GUARD_MS = 2000, qrLast = {};
    if (QR_ON) { try { root.classList.add("qr-ready"); } catch (e) {} }
    function qrButton(ev) {
      if (!QR_ON) return null;
      var t = ev.target;
      if (t && t.nodeType !== 1) t = t.parentElement;
      var b = t && t.closest ? t.closest("[data-qr]") : null;
      if (!b || isHost(b) || b.hidden || b.disabled || !norm(b.getAttribute("data-qr")) || !b.closest("tr[id]")) return null;
      return b;
    }
    // Desk Catch up: the page's "Catch up" button (#cu-start) and its bottom panel (#cu: Back / Next / Done) are the page's own
    // controls, like the quick-reply buttons: with comment mode on, a tap or click in them reaches the page and is no comment pick.
    // Only on a Desk page the viewer flagged (QR_ON) and only these two exact ids; every other element still picks.
    function cuControl(ev) {
      if (!QR_ON) return false;
      var t = ev.target;
      if (t && t.nodeType !== 1) t = t.parentElement;
      try { return !!(t && t.closest && !isHost(t) && t.closest("#cu, #cu-start")); } catch (e) { return false; }
    }
    // The viewer's own comment bar (.cbar, ~70 px from the bottom, over the frame) covers the bottom of the page while comment mode is
    // on, and with it the Catch up panel's Back / Next buttons. So on a flagged Desk page the panel sits above that bar in comment mode:
    // html.ah-commenting is set with the mode and one rule lifts #cu. (104px = the bar's 58 + 12 + a phone's bottom inset, with room.)
    if (QR_ON) {
      try {
        var cuStyle = doc.createElement("style"); cuStyle.setAttribute("data-artifact-hub", "cu-lift");
        cuStyle.textContent = "html.ah-commenting #cu{bottom:calc(104px + env(safe-area-inset-bottom))!important}";
        (doc.head || root).appendChild(cuStyle);
      } catch (e) {}
    }
    // a control that belongs to the page (quick reply or Catch up): comment mode leaves its events alone
    function pageControl(ev) { return !!(qrButton(ev) || cuControl(ev)); }
    // text of the row as the Desk record has it: the generated "-g" cell (chips, answered state) is not part of the record
    function rowText(tr) {
      var parts = [], kids = tr.children || [];
      for (var i = 0; i < kids.length; i++) if (!/-g$/.test(kids[i].id || "")) parts.push(kids[i].innerText || kids[i].textContent || "");
      return norm(parts.join(" ")).slice(0, 120) || textOf(tr);
    }
    function onQrClick(ev) {
      try {
        var b = qrButton(ev);
        if (!b) return;
        var tr = b.closest("tr[id]"), now = Date.now();
        if (qrLast[tr.id] && now - qrLast[tr.id] < QR_GUARD_MS) return; // double tap
        qrLast[tr.id] = now;
        var a = anchorFor(tr, ev.detail > 0 ? ev : { clientX: tr.getBoundingClientRect().left, clientY: tr.getBoundingClientRect().top });
        a.text = rowText(tr);
        send("qrsend", { text: String(b.getAttribute("data-qr")).slice(0, 60), anchor: a, row: tr.id });
        b.classList.add("qr-sent");
        setTimeout(function () { try { b.classList.remove("qr-sent"); } catch (e) {} }, QR_GUARD_MS);
      } catch (e) {}
    }

    function swallow(ev) {
      if (!commentMode) return;
      var t = pickTarget(ev);
      if (!t) return;
      if (pageControl(ev)) return; // a quick-reply button or the Catch up controls are not a comment pick
      ev.preventDefault(); ev.stopPropagation(); if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
    }
    function onClick(ev) {
      if (!commentMode) return;
      var t = pickTarget(ev);
      if (!t) return;
      if (pageControl(ev)) return; // quick reply: handled by onQrClick; Catch up: the page's own click handler
      ev.preventDefault(); ev.stopPropagation(); if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
      if (Date.now() - lastTouchPick < 600) return; // the click synthesized after a touch pick: already sent
      send("pick", { anchor: anchorFor(t, ev), rect: rectOf(t) });
    }

    // Touch: preventDefault on touchend cancels the browser's synthesized click, so a tap is picked here instead.
    // A tap = one finger, < TAP_MOVE px of travel, < TAP_MS long. Anything else (scroll, pinch) is left alone.
    var TAP_MOVE = 10, TAP_MS = 800, touchStartInfo = null, lastTouchPick = 0;
    function stopOnly(ev) {
      ev.stopPropagation(); if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
    }
    function onTouchStart(ev) {
      try {
        touchStartInfo = null;
        if (!commentMode) return;
        var t = pickTarget(ev);
        if (!t) return; // pins / markers: their own click handler deals with it
        if (pageControl(ev)) return; // quick-reply button / Catch up control: leave the touch alone, the browser's click does the work
        var c = ev.changedTouches && ev.changedTouches[0];
        if (c && ev.touches && ev.touches.length === 1) touchStartInfo = { x: c.clientX, y: c.clientY, at: Date.now(), target: t, moved: false };
        stopOnly(ev); // never preventDefault here: that would block scrolling
      } catch (e) {}
    }
    function onTouchMove(ev) {
      try {
        var s = touchStartInfo, c = ev.changedTouches && ev.changedTouches[0];
        if (!s || !c) return;
        if (ev.touches.length !== 1 || Math.abs(c.clientX - s.x) >= TAP_MOVE || Math.abs(c.clientY - s.y) >= TAP_MOVE) s.moved = true;
      } catch (e) {}
    }
    function onTouchEnd(ev) {
      try {
        var s = touchStartInfo; touchStartInfo = null;
        if (!commentMode) return;
        var t = pickTarget(ev);
        if (!t) return;
        if (pageControl(ev)) return;
        var c = ev.changedTouches && ev.changedTouches[0];
        var tap = s && c && !s.moved && ev.touches.length === 0 && Date.now() - s.at < TAP_MS &&
          Math.abs(c.clientX - s.x) < TAP_MOVE && Math.abs(c.clientY - s.y) < TAP_MOVE;
        if (!tap) { stopOnly(ev); return; }
        ev.preventDefault(); stopOnly(ev);
        lastTouchPick = Date.now();
        send("pick", { anchor: anchorFor(s.target, c), rect: rectOf(s.target) });
      } catch (e) {}
    }
    function onTouchCancel() { touchStartInfo = null; }
    function setMode(on) {
      commentMode = !!on;
      if (QR_ON) { try { root.classList.toggle("ah-commenting", commentMode); } catch (e) {} }
      ensureHost();
      outline.style.display = "none";
      try { root.style.cursor = commentMode ? "crosshair" : ""; } catch (e) {}
    }
    function typing(t) {
      try {
        if (!t || t.nodeType !== 1) return false;
        var tag = t.tagName;
        return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || !!t.isContentEditable ||
          (t.closest && !!t.closest("[contenteditable=''],[contenteditable='true'],[contenteditable='plaintext-only']"));
      } catch (e) { return false; }
    }
    function onKey(ev) {
      if (ev.key === "Escape" && commentMode) { setMode(false); send("modeexit", {}); return; }
      // Only Esc is forwarded (to close things in the viewer): the page cannot drive comment or present mode.
      if (ev.defaultPrevented || ev.metaKey || ev.ctrlKey || ev.altKey || typing(ev.target)) return;
      if (ev.key === "Escape") send("key", { key: "Escape" });
    }

    // Links to "#id" must not follow the base element; handle them in the page.
    function onLinkClick(ev) {
      if (commentMode || ev.defaultPrevented) return;
      var a = ev.target && ev.target.closest ? ev.target.closest("a[href]") : null;
      if (!a) return;
      var raw = a.getAttribute("href") || "";
      if (raw.charAt(0) !== "#" || raw.length < 2) return;
      ev.preventDefault();
      try { location.hash = raw; } catch (e) {}
      try { var t = doc.getElementById(decodeURIComponent(raw.slice(1))); if (t) t.scrollIntoView(); } catch (e) {}
    }

    ["mousedown", "mouseup", "pointerdown", "pointerup", "submit", "dblclick", "contextmenu"].forEach(function (n) {
      doc.addEventListener(n, swallow, true);
    });
    doc.addEventListener("touchstart", onTouchStart, true);
    doc.addEventListener("touchmove", onTouchMove, { capture: true, passive: true });
    doc.addEventListener("touchend", onTouchEnd, true);
    doc.addEventListener("touchcancel", onTouchCancel, true);
    doc.addEventListener("click", onQrClick, true);
    doc.addEventListener("click", onClick, true);
    doc.addEventListener("click", onLinkClick, false);
    doc.addEventListener("mousemove", onMove, true);
    doc.addEventListener("keydown", onKey, true);

    // ---- Decisions forms: window.hub.submitDecisions({study, answers:[{id, question, choice, recommended}], note}) ----
    // The sandboxed page cannot reach the network, so it asks the viewer, which validates, caps and POSTs it. Returns a
    // Promise for {ok, at, resubmitted} (or {ok:false, error}); at most one request per 2 s, answers capped here too.
    var hubSeq = 0, hubWait = {}, hubLast = 0;
    function hubStr(v, n) { return typeof v === "string" || typeof v === "number" ? String(v).slice(0, n) : ""; }
    window.hub = window.hub || {
      submitDecisions: function (p) {
        return new Promise(function (resolve) {
          try {
            var now = Date.now();
            if (now - hubLast < 2000) { resolve({ ok: false, error: "Wait a moment before sending again." }); return; }
            if (!p || typeof p !== "object" || !Array.isArray(p.answers) || !p.answers.length) { resolve({ ok: false, error: "No decisions to send." }); return; }
            hubLast = now;
            var rid = "d" + (++hubSeq) + "-" + now.toString(36);
            var answers = p.answers.slice(0, 40).map(function (a) {
              a = a && typeof a === "object" ? a : {};
              var rec = a.recommended;
              return { id: hubStr(a.id, 80), question: hubStr(a.question, 400), choice: hubStr(a.choice, 300),
                       recommended: typeof rec === "boolean" ? rec : hubStr(rec, 300) };
            });
            var timer = setTimeout(function () { delete hubWait[rid]; resolve({ ok: false, error: "No answer from the viewer." }); }, 20000);
            hubWait[rid] = function (r) { clearTimeout(timer); resolve(r); };
            send("decisions", { rid: rid, study: hubStr(p.study, 200), answers: answers, note: hubStr(p.note, 4000) });
          } catch (e) { resolve({ ok: false, error: "Could not send." }); }
        });
      }
    };

    window.addEventListener("message", function (e) {
      try {
        if (e.source !== parent) return;
        var d = e.data;
        if (!d || d.source !== SRC || typeof d.type !== "string") return;
        if (d.type === "decisions-result") {
          var cb = typeof d.rid === "string" && hubWait[d.rid];
          if (cb) { delete hubWait[d.rid]; cb({ ok: !!d.ok, at: typeof d.at === "string" ? d.at.slice(0, 40) : null, resubmitted: !!d.resubmitted, error: typeof d.error === "string" ? d.error.slice(0, 200) : null }); }
        } else if (d.type === "mode") setMode(d.comment);
        else if (d.type === "pins") {
          pins = Array.isArray(d.pins) ? d.pins : [];
          showResolved = !!d.showResolved;
          activeTid = typeof d.active === "string" ? d.active : null;
          if (d.style && typeof d.style === "object") {
            ["accent", "ink", "soft"].forEach(function (k) { if (typeof d.style[k] === "string" && /^[#a-z0-9(),.%\s-]{3,48}$/i.test(d.style[k])) tint[k] = d.style[k]; });
          }
          var pos = drawPins();
          send("anchors", { positions: pos });
        } else if (d.type === "focus") {
          var pin = null; pins.forEach(function (p) { if (p.tid === d.tid) pin = p; });
          var el = pin && resolve(pin.anchor);
          if (el && el.scrollIntoView) { el.scrollIntoView({ block: "center", behavior: "smooth" }); }
          if (el && el.style) flash(el);
          var m = markers["t:" + d.tid];
          if (!m) Object.keys(markers).forEach(function (k) { var c = markers[k]; if (c.dataset.tids && c.dataset.tids.split(",").indexOf(d.tid) >= 0) m = c; });
          if (m) { m.classList.remove("p"); void m.offsetWidth; m.classList.add("p"); }
          setTimeout(schedulePositions, 450);
        } else if (d.type === "scrollto") {
          // restore the reading position after a live reload; layout (images, fonts) may still be settling
          var y = Math.max(0, Number(d.y) || 0);
          window.scrollTo(0, y);
          setTimeout(function () { if (Math.abs((window.pageYOffset || 0) - y) > 2) window.scrollTo(0, y); }, 150);
          setTimeout(function () { if (Math.abs((window.pageYOffset || 0) - y) > 2) window.scrollTo(0, y); }, 700);
        }
      } catch (err) {}
    });

    window.addEventListener("error", function (e) {
      if (errors++ < 3) send("error", { message: String((e && e.message) || "Script error").slice(0, 300) });
    });
    window.addEventListener("unhandledrejection", function (e) {
      if (errors++ < 3) send("error", { message: String((e && e.reason && (e.reason.message || e.reason)) || "Unhandled rejection").slice(0, 300) });
    });

    var scrollTimer = 0;
    window.addEventListener("scroll", function () {
      if (scrollTimer) return;
      scrollTimer = setTimeout(function () {
        scrollTimer = 0;
        send("scroll", { y: window.pageYOffset || 0 });
        if (pins.length) send("anchors", { positions: pins.map(function (p) { var el = resolve(p.anchor); return { tid: p.tid, rect: el ? rectOf(el) : null }; }) });
      }, 100);
    }, { passive: true });
    window.addEventListener("resize", schedulePositions);

    function height() {
      var b = doc.body;
      return Math.ceil(Math.max(root.scrollHeight, b ? b.scrollHeight : 0));
    }
    var readyOnce = false;
    function ready() {
      send("ready", { height: height(), title: doc.title || "" });
      readyOnce = true;
    }
    if (doc.readyState === "complete") ready(); else window.addEventListener("load", ready);
    setTimeout(function () { if (!readyOnce) ready(); }, 2500);
    try {
      if (window.MutationObserver) new MutationObserver(function () { if (pins.length) schedulePositions(); })
        .observe(root, { childList: true, subtree: true, attributes: false });
    } catch (e) {}
  } catch (err) { /* never break the artifact */ }
})();
