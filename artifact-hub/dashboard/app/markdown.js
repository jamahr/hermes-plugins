// A small, safe Markdown subset for text a model wrote: paragraphs, bullet lists, **bold**, *italic*, `code`
// and [links](https://...). Everything is built from DOM nodes and textContent. Model text never goes through
// innerHTML, so tags and attributes in the input are shown as plain characters, never interpreted.

const MAX_DEPTH = 3;
const MAX_LEN = 20000;
const MAX_LINE = 2000; // keeps the lazy inline patterns linear enough on hostile input

// code | link (https only) | bold | bold | italic | italic
const INLINE_SRC = /`([^`\n]+)`|\[([^\]\n]{1,200})\]\((https:\/\/[^\s)]{1,2000})\)|\*\*(?=\S)([^\n]+?)\*\*|__(?=\S)([^\n]+?)__|\*(?=[^\s*])([^*\n]+?)\*|(?<![A-Za-z0-9])_(?=[^\s_])([^_\n]+?)_(?![A-Za-z0-9])/;

function safeHttps(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || !u.hostname) return null;
    return u.href;
  } catch (_) {
    return null;
  }
}

function inline(text, doc, depth) {
  const frag = doc.createDocumentFragment();
  let last = 0;
  const re = new RegExp(INLINE_SRC.source, "g"); // fresh per call: inline() recurses, a shared lastIndex would loop
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) frag.appendChild(doc.createTextNode(text.slice(last, m.index)));
    last = m.index + m[0].length;
    if (m[1] != null) {
      const c = doc.createElement("code");
      c.textContent = m[1];
      frag.appendChild(c);
    } else if (m[2] != null) {
      const href = safeHttps(m[3]);
      if (href) {
        const a = doc.createElement("a");
        a.setAttribute("href", href);
        a.setAttribute("target", "_blank");
        a.setAttribute("rel", "noopener noreferrer");
        a.textContent = m[2];
        frag.appendChild(a);
      } else {
        frag.appendChild(doc.createTextNode(m[0]));
      }
    } else {
      const inner = m[4] ?? m[5] ?? m[6] ?? m[7];
      const el = doc.createElement(m[4] != null || m[5] != null ? "strong" : "em");
      if (depth < MAX_DEPTH) el.appendChild(inline(inner, doc, depth + 1));
      else el.textContent = inner;
      frag.appendChild(el);
    }
  }
  if (last < text.length) frag.appendChild(doc.createTextNode(text.slice(last)));
  return frag;
}

const BULLET = /^\s{0,3}(?:[-*\u2022])\s+(.*)$/;

// text -> DocumentFragment. ``doc`` is only injected by tests that have no browser.
export function renderMarkdown(text, doc) {
  doc = doc || document;
  const out = doc.createDocumentFragment();
  const src = String(text == null ? "" : text).replace(/\r\n?/g, "\n").slice(0, MAX_LEN);
  let para = [];
  let list = null;
  const flushPara = () => {
    if (!para.length) return;
    const p = doc.createElement("p");
    para.forEach((line, i) => {
      if (i) p.appendChild(doc.createElement("br"));
      p.appendChild(inline(line, doc, 0));
    });
    out.appendChild(p);
    para = [];
  };
  const flushList = () => { list = null; };
  for (const line of src.split("\n")) {
    const b = BULLET.exec(line);
    if (b) {
      flushPara();
      if (!list) { list = doc.createElement("ul"); out.appendChild(list); }
      const li = doc.createElement("li");
      li.appendChild(inline(b[1].slice(0, MAX_LINE), doc, 0));
      list.appendChild(li);
    } else if (!line.trim()) {
      flushPara();
      flushList();
    } else {
      flushList();
      para.push(line.trim().slice(0, MAX_LINE));
    }
  }
  flushPara();
  return out;
}

// Convenience: a container element holding the rendered text.
export function markdownEl(text, className, doc) {
  doc = doc || document;
  const el = doc.createElement("div");
  if (className) el.className = className;
  el.appendChild(renderMarkdown(text, doc));
  return el;
}
