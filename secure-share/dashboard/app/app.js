/* Secure Share page. No inline script, no inline handlers. All text is set with textContent: labels, purposes and
   notes are written by the agent, so they are untrusted. Secrets live only in input fields and one JS variable. */
(function () {
  "use strict";

  // Framing: the page's meta CSP can't stop a parent page from framing it (browsers ignore frame-ancestors in a
  // meta tag), so refuse to render at all when we are not the top window. A header-level frame-ancestors/X-Frame-
  // Options would need the dashboard or a reverse proxy.
  if (window.top !== window.self) {
    var framed = document.getElementById("card");
    framed.textContent = "Open this link directly";
    return;
  }

  var BASE = location.pathname.split("/dashboard-plugins/")[0];
  var API = BASE + "/api/plugins/secure-share/";
  var STASH_KEY = "secure-share-hash";
  var SVG_NS = "http://www.w3.org/2000/svg";
  var HIDE_AFTER_MS = 5 * 60 * 1000;
  var HIDE_WHEN_AWAY_MS = 60 * 1000;

  var card = document.getElementById("card");
  var linkId = null;
  var linkToken = null;

  // ---- tiny DOM helpers -------------------------------------------------------------------------------------

  function el(tag, props, kids) {
    var node = document.createElement(tag);
    props = props || {};
    Object.keys(props).forEach(function (k) {
      var v = props[k];
      if (v === null || v === undefined || v === false) return;
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (k === "on") Object.keys(v).forEach(function (ev) { node.addEventListener(ev, v[ev]); });
      else node.setAttribute(k, v === true ? "" : v);
    });
    (kids || []).forEach(function (kid) { if (kid) node.appendChild(kid); });
    return node;
  }

  var ICONS = {
    lock: ["M7 11V8a5 5 0 0 1 10 0v3", "M5 11h14v10H5z", "M12 15v2.5"],
    check: ["M5 12.5l4.5 4.5L19 7.5"],
    info: ["M12 8v5", "M12 16.5v.5", "M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0"],
    warn: ["M12 3.5l10 17.5H2z", "M12 10v4.5", "M12 17.5v.5"],
    eye: ["M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12z", "M9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0"]
  };

  function icon(name) {
    var svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    (ICONS[name] || []).forEach(function (d) {
      var p = document.createElementNS(SVG_NS, "path");
      p.setAttribute("d", d);
      svg.appendChild(p);
    });
    return svg;
  }

  function badge(name, cls) {
    return el("div", { class: "badge" + (cls ? " " + cls : "") }, [icon(name)]);
  }

  function callout(kind, iconName, text) {
    var p = el("p", { text: text });
    var box = el("div", { class: "callout " + kind }, [icon(iconName), p]);
    return { box: box, text: p };
  }

  function errorBox() {
    var c = callout("error", "warn", "");
    c.box.setAttribute("role", "alert");
    c.box.hidden = true;
    return {
      box: c.box,
      set: function (msg) { c.text.textContent = msg; c.box.hidden = false; },
      clear: function () { c.box.hidden = true; }
    };
  }

  function expiryLine(iso) {
    var ms = Date.parse(iso) - Date.now();
    var text;
    if (isNaN(ms)) return null;
    if (ms < 60 * 1000) text = "less than a minute";
    else if (ms < 3600 * 1000) text = Math.round(ms / 60000) + " min";
    else if (ms < 48 * 3600 * 1000) text = Math.round(ms / 3600000) + " h";
    else text = Math.round(ms / 86400000) + " d";
    return el("p", { class: "expiry", text: "Link expires in " + text });
  }

  function show(nodes) {
    while (card.firstChild) card.removeChild(card.firstChild);
    nodes.forEach(function (n) { card.appendChild(n); });
  }

  document.getElementById("brand-icon").appendChild(icon("lock"));

  // ---- network ----------------------------------------------------------------------------------------------

  function post(path, body) {
    return fetch(API + path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        return { status: res.status, data: data || {} };
      });
    });
  }

  function withId(extra) {
    var body = { id: linkId, token: linkToken };
    Object.keys(extra || {}).forEach(function (k) { body[k] = extra[k]; });
    return body;
  }

  // ---- generic views ----------------------------------------------------------------------------------------

  function viewLoading() {
    show([el("div", { class: "spinner", role: "status", "aria-label": "Loading" })]);
  }

  function viewMessage(title, text, cls, iconName) {
    show([badge(iconName || "info", cls), el("h1", { text: title }), el("p", { class: "muted", text: text })]);
  }

  function viewInvalid(kind) {
    var msgs = {
      expired: ["This link has expired", "Ask Hermes to send a new one."],
      used: ["This link was already used", "Each link works once. Ask Hermes for a new one if you need it again."],
      revoked: ["This link was cancelled", "Ask Hermes for a new one."],
      declined: ["You declined this request", "Ask Hermes again if that was a mistake."],
      storing: ["Hermes is saving this", "Give it a few seconds, then refresh this page."],
      invalid: ["This link doesn't work", "It may be wrong, expired or already used. Ask Hermes for a new one."]
    };
    var m = msgs[kind] || msgs.invalid;
    viewMessage(m[0], m[1], "warn", "info");
  }

  function viewNetwork(retry) {
    show([
      badge("info", "warn"),
      el("h1", { text: "Couldn't reach the server" }),
      el("p", { class: "muted", text: "Check your connection and try again." }),
      el("div", { class: "actions" }, [
        el("button", { class: "btn primary", type: "button", text: "Retry", on: { click: retry } })
      ])
    ]);
  }

  function viewSignedOut() {
    show([
      badge("info"),
      el("h1", { text: "Sign in to continue" }),
      el("p", { class: "muted", text: "Hermes sent you a private link. Sign in to your dashboard first, then you'll come straight back here." }),
      el("div", { class: "actions" }, [
        el("button", {
          class: "btn primary", type: "button", text: "Sign in to continue",
          on: { click: function () {
            try { sessionStorage.setItem(STASH_KEY, linkId + "." + linkToken); } catch (e) { /* private mode */ }
            location.href = BASE + "/login?next=" + encodeURIComponent(location.pathname);
          } }
        })
      ])
    ]);
  }

  function dropFragment() {
    try { history.replaceState(null, "", location.pathname + location.search); } catch (e) { /* ignore */ }
  }

  // ---- ask: the owner gives Hermes a secret --------------------------------------------------------------------

  function passwordField(id, what) {
    var input = el("input", {
      // "one-time-code": with "off", Chrome can still offer to save the typed secret as a (synced) password.
      id: id, type: "password", autocomplete: "one-time-code", autocapitalize: "off", autocorrect: "off", spellcheck: "false"
    });
    var toggle = el("button", { type: "button", class: "toggle", text: "Show", "aria-label": "Show " + what,
                                "aria-pressed": "false" });
    toggle.addEventListener("click", function () {
      var masked = input.type === "password";
      input.type = masked ? "text" : "password";
      toggle.textContent = masked ? "Hide" : "Show";
      toggle.setAttribute("aria-label", (masked ? "Hide " : "Show ") + what);
      toggle.setAttribute("aria-pressed", masked ? "true" : "false");
    });
    return { input: input, row: el("div", { class: "input-row" }, [input, toggle]) };
  }

  // "Saved to Hermes as X" -> "the Hermes setting X"; the rest drops its "Saved to " so it reads after "Goes straight to".
  function destPhrase(display) {
    var t = String(display || "Saved to Hermes").replace(/\.$/, "");
    var m = /^Saved to Hermes as (\S+)(.*)$/.exec(t);
    if (m) return "the Hermes setting " + m[1] + m[2];
    return t.replace(/^Saved to /, "");
  }

  function viewAsk(d) {
    var isLogin = d.kind === "login";
    var err = errorBox();
    var send = el("button", { class: "btn primary", type: "submit", text: "Send securely", disabled: true });
    var later = el("button", { class: "btn ghost", type: "button", text: "Not now" });
    var fields = [];
    var inputs = {};

    if (isLogin) {
      var ident = el("input", {
        id: "f-identifier", type: "text", autocomplete: "off", autocapitalize: "off", autocorrect: "off",
        spellcheck: "false", inputmode: "email"
      });
      var pw = passwordField("f-password", "password");
      var otp = passwordField("f-otp", "2FA key");
      otp.input.setAttribute("aria-describedby", "f-otp-help");
      inputs = { identifier: ident, password: pw.input, otp_secret: otp.input };
      fields = [
        el("label", { class: "field", for: "f-identifier", text: "Email, phone or username" }),
        el("div", { class: "input-row" }, [ident]),
        el("label", { class: "field", for: "f-password", text: "Password" }),
        pw.row,
        el("details", {}, [
          el("summary", { text: "Add a 2FA setup key (optional)" }),
          el("div", { class: "details-body" }, [
            el("label", { class: "field", for: "f-otp", text: "2FA setup key" }),
            el("p", { class: "helper", id: "f-otp-help", text: "The text key shown next to the QR code when you set up an authenticator app." }),
            otp.row
          ])
        ])
      ];
    } else {
      var one = passwordField("f-value", "value");
      inputs = { value: one.input };
      fields = [el("label", { class: "field", for: "f-value", text: "Paste or type it here" }), one.row];
    }

    function ready() {
      if (isLogin) return inputs.identifier.value.trim() !== "" && inputs.password.value !== "";
      return inputs.value.value !== "";
    }
    function flag(on) {
      Object.keys(inputs).forEach(function (k) {
        if (on) inputs[k].setAttribute("aria-invalid", "true"); else inputs[k].removeAttribute("aria-invalid");
      });
    }
    function refresh() { send.disabled = !ready(); flag(false); }
    Object.keys(inputs).forEach(function (k) { inputs[k].addEventListener("input", refresh); });

    var form = el("form", { novalidate: true, autocomplete: "off" }, fields.concat([
      err.box,
      el("div", { class: "actions" }, [send, later])
    ]));

    function busy(on) {
      send.disabled = on || !ready();
      later.disabled = on;
      send.textContent = on ? "Sending…" : "Send securely";
    }

    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      if (!ready() || send.disabled) return;
      err.clear();
      busy(true);
      var body = isLogin
        ? withId({ identifier: inputs.identifier.value, password: inputs.password.value,
                   otp_secret: inputs.otp_secret.value || undefined })
        : withId({ value: inputs.value.value });
      post("submit", body).then(function (r) {
        body = null;
        if (r.status === 401) { viewSignedOut(); return; }
        if (r.data && r.data.ok) { viewSent(); return; }
        busy(false);
        var code = r.data && r.data.code;
        if (code === "invalid") { viewInvalid("invalid"); return; }
        if (code === "not_pending") { viewInvalid("used"); return; }
        err.set((r.data && r.data.message) || "That didn't work. Try again.");
        if (code === "bad_input") flag(true);
      }).catch(function () {
        busy(false);
        err.set("Couldn't reach the server. Check your connection and try again.");
      });
    });

    later.addEventListener("click", function () {
      later.disabled = true;
      post("decline", withId()).then(function (r) {
        if (r.status === 401) { viewSignedOut(); return; }
        clearAll(form);
        viewMessage("Okay, nothing was sent", "Hermes will know you said not now.", "", "check");
        dropFragment();
      }).catch(function () { later.disabled = false; });
    });

    var children = [
      el("p", { class: "eyebrow", text: "Hermes is asking for" }),
      el("h1", { text: d.label })
    ];
    if (d.purpose) children.push(el("p", { class: "purpose", text: d.purpose }));
    children.push(callout("privacy", "lock", "Goes straight to " + destPhrase(d.dest_display) + ". Never shown in chat.").box);
    if (d.warning) children.push(callout("warn", "warn", d.warning).box);
    children.push(form);
    var exp = expiryLine(d.expires_at);
    if (exp) children.push(exp);
    show(children);
    inputs[Object.keys(inputs)[0]].focus({ preventScroll: true });
  }

  function clearAll(root) {
    Array.prototype.forEach.call(root.querySelectorAll("input"), function (i) { i.value = ""; });
  }

  function viewSent() {
    show([
      badge("check", "ok"),
      el("h1", { text: "Sent." }),
      el("p", { text: "Hermes can use it now. You can close this tab." })
    ]);
    dropFragment();
    linkToken = null;
  }

  // ---- send: Hermes gives the owner a secret -------------------------------------------------------------------

  function viewSend(d) {
    var err = errorBox();
    var btn = el("button", { class: "btn primary big", type: "button", text: "Reveal" });
    var children = [el("p", { class: "eyebrow", text: "Hermes sent you" }), el("h1", { text: d.label })];
    if (d.note) children.push(el("p", { class: "note", text: d.note }));
    children.push(callout("warn", "warn", "You can view this once. The link stops working after you reveal it.").box);
    children.push(el("div", { class: "actions" }, [btn]));
    children.push(err.box);
    var exp = expiryLine(d.expires_at);
    if (exp) children.push(exp);
    show(children);

    btn.addEventListener("click", function () {
      btn.disabled = true;
      btn.textContent = "Revealing…";
      err.clear();
      post("reveal", withId()).then(function (r) {
        if (r.status === 401) { viewSignedOut(); return; }
        if (r.data && r.data.ok && typeof r.data.value === "string") {
          var v = r.data.value;
          r.data.value = null;
          viewSecret(v, d.label);
          return;
        }
        var code = r.data && r.data.code;
        if (code === "already_revealed" || code === "not_pending") { viewInvalid("used"); return; }
        if (code === "invalid") { viewInvalid("invalid"); return; }
        btn.disabled = false; btn.textContent = "Reveal";
        err.set((r.data && r.data.message) || "That didn't work. Try again.");
      }).catch(function () {
        // The server may have answered and the reply got lost. A retry would only say "already used", so don't offer one.
        btn.textContent = "Reveal";
        err.set("Couldn't confirm it arrived. If the value didn't appear, ask Hermes to send a new one.");
      });
    });
  }

  function viewSecret(value, label) {
    var shown = true;
    var hideTimer = null;
    var awayTimer = null;
    var awaySince = 0;
    var copyIdle = /pass/i.test(label || "") ? "Copy password" : "Copy value";
    var box = el("div", { class: "secret-box", text: value, "data-secret": "1" });
    var copy = el("button", { class: "btn primary", type: "button", text: copyIdle });
    var again = el("button", { class: "btn ghost", type: "button", text: "Show again", hidden: true });
    var gone = el("p", { class: "hidden-note", hidden: true, text: "Hidden for safety. Tap Show again to see it." });
    var keep = el("p", { class: "save-hint", text: "Save it in your password manager." });
    var copyTimer = null;

    function hide() {
      if (!shown) return;
      shown = false;
      box.textContent = "";
      box.hidden = true;
      gone.hidden = false;
      copy.hidden = true;
      again.hidden = value === null;
      clearTimeout(hideTimer);
      clearTimeout(awayTimer);
    }
    function reveal() {
      if (value === null) return;
      shown = true;
      box.textContent = value;
      box.hidden = false;
      gone.hidden = true;
      copy.hidden = false;
      again.hidden = true;
      clearTimeout(hideTimer);
      hideTimer = setTimeout(hide, HIDE_AFTER_MS);
    }
    function drop() {  // leaving the page (or the back/forward cache keeping it): forget the value
      value = null;
      hide();
      again.hidden = true;
      gone.textContent = "Hidden for safety. This link no longer works, so ask Hermes to send a new one.";
      gone.hidden = false;
    }
    function onVisibility() {
      if (!document.body.contains(box) && !document.body.contains(gone)) {
        document.removeEventListener("visibilitychange", onVisibility);
        window.removeEventListener("pagehide", drop);
        return;
      }
      if (document.visibilityState === "hidden") {
        awaySince = Date.now();
        awayTimer = setTimeout(hide, HIDE_WHEN_AWAY_MS);
      } else {
        clearTimeout(awayTimer);
        if (awaySince && Date.now() - awaySince >= HIDE_WHEN_AWAY_MS) hide();
        awaySince = 0;
      }
    }

    copy.addEventListener("click", function () {
      function done() {
        copy.textContent = "Copied ✓";
        clearTimeout(copyTimer);
        copyTimer = setTimeout(function () { copy.textContent = copyIdle; }, 2000);
      }
      function fallback() {
        var range = document.createRange();
        range.selectNodeContents(box);
        var sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        try { if (document.execCommand("copy")) done(); } catch (e) { /* selection stays so they can copy by hand */ }
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(value).then(done, fallback);
      } else {
        fallback();
      }
    });
    again.addEventListener("click", reveal);

    show([
      callout("warn", "warn", "Copy it now. This link no longer works.").box,
      el("h1", { text: label || "Your secret" }),
      box, gone, keep,
      el("div", { class: "actions" }, [copy, again])
    ]);
    dropFragment();
    linkToken = null;
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", drop);
    hideTimer = setTimeout(hide, HIDE_AFTER_MS);
  }

  // ---- start ------------------------------------------------------------------------------------------------

  function readHash() {
    var raw = (location.hash || "").replace(/^#/, "");
    if (!raw) {
      try {
        raw = sessionStorage.getItem(STASH_KEY) || "";
        if (raw) sessionStorage.removeItem(STASH_KEY);
      } catch (e) { raw = ""; }
    } else {
      try { sessionStorage.removeItem(STASH_KEY); } catch (e) { /* ignore */ }
    }
    // The link now lives only in memory (and sessionStorage for the sign-in round trip), so take it out of the
    // address bar at once: it should not sit in the URL or the browser history until the link is used.
    dropFragment();
    var dot = raw.indexOf(".");
    if (dot < 1 || dot === raw.length - 1) return false;
    linkId = raw.slice(0, dot);
    linkToken = raw.slice(dot + 1);
    return true;
  }

  function isPlainHttpRemote() {
    var h = location.hostname;
    return location.protocol === "http:" && h !== "localhost" && h !== "127.0.0.1" && h !== "[::1]";
  }

  function start() {
    if (isPlainHttpRemote()) {  // a value typed or shown over plain http would cross the network unencrypted
      dropFragment();
      viewMessage("This page isn't secure", "Open this link over https. Over plain http a secret could be read on the network. Ask Hermes to fix the link address.", "warn", "warn");
      return;
    }
    if (!linkId && !readHash()) { viewInvalid("invalid"); return; }  // Retry calls start() again: the link is in memory
    viewLoading();
    post("describe", withId()).then(function (r) {
      if (r.status === 401) { viewSignedOut(); return; }
      var d = r.data || {};
      if (!d.ok) { viewInvalid("invalid"); return; }
      if (d.state !== "pending") {
        viewInvalid({ received: "used", revealed: "used", expired: "expired", revoked: "revoked", declined: "declined",
                      storing: "storing" }[d.state] || "invalid");
        return;
      }
      if (d.mode === "send") viewSend(d);
      else viewAsk(d);
    }).catch(function () { viewNetwork(start); });
  }

  start();
})();
