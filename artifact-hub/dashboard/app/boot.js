// Boot watchdog (classic script, runs before app.js). index.html paints a spinner that app.js replaces on its first route.
// If app.js never gets that far (a module fails to load or parse, the network stalls, an engine lacks a feature) the spinner
// would turn forever. After a window it says so instead, names what failed, and offers Reload. ?bootms=N overrides the window.
(function () {
  var errs = [];
  function note(m) { m = String(m).slice(0, 160); if (errs.indexOf(m) < 0) errs.push(m); if (errs.length > 4) errs.shift(); }
  window.addEventListener("error", function (e) {
    var t = e.target;
    if (t && t !== window && (t.src || t.href)) note("could not load " + String(t.src || t.href).split("/").pop().split("?")[0]);
    else note((e.message || "error") + (e.filename ? " (" + String(e.filename).split("/").pop() + ":" + e.lineno + ")" : ""));
  }, true);
  window.addEventListener("unhandledrejection", function (e) { note("promise: " + ((e.reason && e.reason.message) || e.reason)); });

  var ms = 12000;
  try { var q = parseInt(new URLSearchParams(location.search).get("bootms"), 10); if (q > 0) ms = q; } catch (_) {}

  function stuck() { var a = document.getElementById("app"); return a && a.firstElementChild && a.firstElementChild.classList.contains("boot") ? a : null; }

  function names(list) { return list.map(function (u) { return String(u).split("/").pop().split("?")[0]; }); }

  // Which files of the app do not come back clean? Ask again, briefly; a file the browser never finished is "no answer".
  function probe(done) {
    var urls = [], seen = {};
    try {
      performance.getEntriesByType("resource").forEach(function (r) { if (/\.(js|css)(\?|$)/.test(r.name) && !seen[r.name]) { seen[r.name] = 1; urls.push(r.name); } });
    } catch (_) {}
    var base = location.href.split("#")[0].split("?")[0].replace(/[^/]*$/, "");
    if (!seen[base + "app.js"]) urls.push(base + "app.js");
    var bad = [], left = urls.length, finished = false;
    function fin() { if (finished) return; finished = true; done(bad); }
    if (!left || typeof fetch !== "function") return fin();
    setTimeout(fin, 4000);
    urls.forEach(function (u) {
      fetch(u, { cache: "no-store", credentials: "same-origin" }).then(function (r) { if (!r.ok) bad.push(u + " (HTTP " + r.status + ")"); }, function () { bad.push(u + " (no answer)"); })
        .then(function () { left -= 1; if (!left) fin(); });
    });
  }

  function show(app, bad) {
    var why = bad.length ? "Problem files: " + bad.map(function (b) { var i = b.indexOf(" ("); return names([b.slice(0, i)])[0] + b.slice(i); }).join(", ") : errs.join("; ");
    var box = document.createElement("div");
    box.className = "center-screen"; box.setAttribute("data-state", "boot-failed"); box.setAttribute("role", "alert");
    var h = document.createElement("h1"); h.textContent = "Artifacts didn't start";
    var p = document.createElement("p"); p.className = "muted"; p.textContent = "This page is taking too long to load. Check your connection and try again.";
    box.appendChild(h); box.appendChild(p);
    if (why) { var d = document.createElement("p"); d.className = "muted"; d.setAttribute("data-detail", "1"); d.style.fontSize = "13px"; d.style.wordBreak = "break-word"; d.textContent = why; box.appendChild(d); }
    var b = document.createElement("button"); b.type = "button"; b.className = "btn primary"; b.textContent = "Reload";
    b.addEventListener("click", function () { location.reload(); });
    box.appendChild(b);
    app.replaceChildren(box);
  }

  setTimeout(function () {
    var app = stuck(); if (!app) return;
    probe(function (bad) { var a = stuck(); if (a) show(a, bad); });
  }, ms);
})();
