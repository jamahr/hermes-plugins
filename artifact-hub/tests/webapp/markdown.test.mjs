// Node test for app/markdown.js: no browser, a tiny fake DOM, and an XSS payload list.
//   node plugin/tests/webapp/markdown.test.mjs
import assert from "node:assert/strict";
import { renderMarkdown } from "../../dashboard/app/markdown.js";

// ---- minimal DOM: elements, text nodes, fragments. Serialising escapes text and attribute values.
class Node_ { constructor() { this.children = []; this.parent = null; } }
class Text_ extends Node_ { constructor(t) { super(); this.nodeType = 3; this.text = String(t); } get textContent() { return this.text; } }
class El extends Node_ {
  constructor(tag) { super(); this.nodeType = 1; this.tag = tag; this.attrs = {}; this._text = null; this.className = ""; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  appendChild(c) {
    if (c.nodeType === 11) { for (const k of c.children.splice(0)) this.appendChild(k); return c; }
    c.parent = this; this.children.push(c); return c;
  }
  set textContent(t) { this.children = [new Text_(t)]; }
  get textContent() { return this.children.map((c) => c.textContent).join(""); }
}
class Frag extends El { constructor() { super("#frag"); this.nodeType = 11; } }
const doc = { createElement: (t) => new El(t), createTextNode: (t) => new Text_(t), createDocumentFragment: () => new Frag() };
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function ser(n) {
  if (n.nodeType === 3) return esc(n.text);
  const attrs = Object.entries(n.attrs).map(([k, v]) => ` ${k}="${esc(v)}"`).join("");
  const inner = n.children.map(ser).join("");
  if (n.nodeType === 11) return inner;
  return n.tag === "br" ? "<br>" : `<${n.tag}${attrs}>${inner}</${n.tag}>`;
}
const md = (t) => ser(renderMarkdown(t, doc));
function walk(n, fn) { fn(n); n.children.forEach((c) => walk(c, fn)); }
const tree = (t) => renderMarkdown(t, doc);

// ---- the subset
assert.equal(md("Plain text."), "<p>Plain text.</p>");
assert.equal(md("**bold** and *it* and `code`"), "<p><strong>bold</strong> and <em>it</em> and <code>code</code></p>");
assert.equal(md("__bold__ and _it_"), "<p><strong>bold</strong> and <em>it</em></p>");
assert.equal(md("one\n\ntwo"), "<p>one</p><p>two</p>");
assert.equal(md("a\nb"), "<p>a<br>b</p>");
assert.equal(md("- one\n- two\n\nafter"), "<ul><li>one</li><li>two</li></ul><p>after</p>");
assert.equal(md("* one\n* **two**"), "<ul><li>one</li><li><strong>two</strong></li></ul>");
assert.equal(md("see [docs](https://example.com/a?b=1&c=2)"), '<p>see <a href="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">docs</a></p>');
assert.equal(md("snake_case_name stays"), "<p>snake_case_name stays</p>");
assert.equal(md("2 * 3 * 4"), "<p>2 * 3 * 4</p>");
assert.equal(md(""), "");
assert.equal(md(null), "");
assert.equal(md("`<b>not bold</b>`"), "<p><code>&lt;b&gt;not bold&lt;/b&gt;</code></p>");

// ---- XSS payloads: nothing outside the allowlist may come out, and no event handlers or non-https hrefs
const PAYLOADS = [
  "<script>alert(1)</script>",
  "<img src=x onerror=alert(1)>",
  "<svg/onload=alert(1)>",
  "<iframe src=javascript:alert(1)></iframe>",
  "[x](javascript:alert(1))",
  "[x](JaVaScRiPt:alert(1))",
  "[x](data:text/html,<script>alert(1)</script>)",
  "[x](http://insecure.example/)",
  "[x](//evil.example/)",
  "[x](vbscript:msgbox(1))",
  "[x](https://ok.example/\"onmouseover=\"alert(1))",
  "[x](https://ok.example/ onclick=alert(1))",
  "[<img src=x onerror=alert(1)>](https://ok.example/)",
  "**<img src=x onerror=alert(1)>**",
  "*<script>alert(1)</script>*",
  "`</code><script>alert(1)</script>`",
  "- <img src=x onerror=alert(1)>",
  "[a](https://ok.example/)<script>alert(1)</script>",
  "&lt;script&gt;alert(1)&lt;/script&gt;",
  "<a href=\"javascript:alert(1)\">click</a>",
  "<style>body{display:none}</style>",
  "<math><mi//xlink:href=\"data:x,<script>alert(1)</script>\">",
  "\u0000<script>alert(1)</script>",
  "[x](https://ok.example/)\n\n<form action=//evil.example><input name=p></form>",
  "![img](https://evil.example/pixel.png)",
  "<details open ontoggle=alert(1)>",
  "**".repeat(500) + "<b>",
  "[".repeat(2000) + "](https://a.example)",
];
const ALLOWED_TAGS = new Set(["p", "br", "strong", "em", "code", "a", "ul", "li"]);
for (const p of PAYLOADS) {
  const t = tree(p);
  walk(t, (n) => {
    if (n.nodeType === 11) return;
    if (n.nodeType === 3) return;
    assert.ok(ALLOWED_TAGS.has(n.tag), `tag <${n.tag}> from ${JSON.stringify(p)}`);
    const keys = Object.keys(n.attrs);
    if (n.tag === "a") {
      assert.deepEqual(keys.sort(), ["href", "rel", "target"], p);
      assert.match(n.attrs.href, /^https:\/\//, p);
      assert.equal(n.attrs.rel, "noopener noreferrer");
    } else assert.deepEqual(keys, [], `attrs on <${n.tag}> from ${JSON.stringify(p)}`);
  });
  // serialised output contains no raw "<" except our own allowlisted tags
  const html = ser(t).replace(/<\/?(p|br|strong|em|code|a( [^>]*)?|ul|li)>/g, "");
  assert.ok(!/</.test(html), `raw < left in output for ${JSON.stringify(p)}: ${html}`);
}
// the dangerous strings survive only as text
assert.ok(md("<script>alert(1)</script>").includes("&lt;script&gt;"));
assert.equal(md("[x](javascript:alert(1))"), "<p>[x](javascript:alert(1))</p>");
assert.equal(md("[x](http://insecure.example/)"), "<p>[x](http://insecure.example/)</p>");
// huge input is capped, not hung
const t0 = Date.now();
md("a ".repeat(200000));
assert.ok(Date.now() - t0 < 2000, "cap keeps rendering fast");
console.log(`PASS markdown: subset ok, ${PAYLOADS.length} XSS payloads produce only allowlisted nodes`);
