"""Single-pass, forward-only scanners for agent-authored HTML.

Every function here visits each input character a bounded number of times, so hostile input (a megabyte of
unterminated ``<img`` or ``url(``) costs milliseconds, not minutes. Nothing here uses a regex that can backtrack over
the whole document. Python's ``re`` holds the GIL, so a quadratic pattern freezes every route of the dashboard.
"""

from __future__ import annotations

import re
from typing import Iterator

_NAME = re.compile(r"[A-Za-z][A-Za-z0-9]*")
_WS = " \t\n\r\f"
MAX_ATTRS = 512
_TITLE_END = re.compile(r"</title\s*>", re.I)
_H1_END = re.compile(r"</h1\s*>", re.I)
_H2_END = re.compile(r"</h2\s*>", re.I)
_STYLE_END = re.compile(r"</style", re.I)
_URL_OPEN = re.compile(r"url\(", re.I)
_URL_STOP = re.compile(r"""[)"']""")


class Attr:
    """One attribute of a tag. ``vstart``/``vend`` index the value (inside the quotes) in the source; -1 when none."""
    __slots__ = ("name", "value", "vstart", "vend", "quote")

    def __init__(self, name: str, value: str, vstart: int, vend: int, quote: str):
        self.name, self.value, self.vstart, self.vend, self.quote = name, value, vstart, vend, quote


class Tag:
    __slots__ = ("name", "start", "end", "attrs", "closed")

    def __init__(self, name: str, start: int, end: int, attrs: list[Attr], closed: bool):
        self.name, self.start, self.end, self.attrs, self.closed = name, start, end, attrs, closed

    def get(self, name: str) -> Attr | None:
        for a in self.attrs:
            if a.name == name:
                return a
        return None


_SKIP = re.compile(r"[ \t\n\r\f/]*")
_ANAME = re.compile(r"""[^\s=/>"']+""")
_SPACE = re.compile(r"\s*")
_UNQ = re.compile(r"[^\s>]*")


def _parse_tag(html: str, i: int, name_end: int) -> tuple[list[Attr], int, bool]:
    """Parse attributes starting at ``name_end``. Returns (attrs, index after '>' or len, closed)."""
    n = len(html)
    attrs: list[Attr] = []
    p = name_end
    while True:
        p = _SKIP.match(html, p).end()
        if p >= n:
            return attrs, n, False
        c = html[p]
        if c == ">":
            return attrs, p + 1, True
        m = _ANAME.match(html, p)
        if not m:  # a stray quote or '=': skip it
            p += 1
            continue
        if len(attrs) >= MAX_ATTRS:  # nobody writes a tag like this: stop here, the rest is treated as one open tag
            return attrs, n, False
        aname = m.group(0).lower()
        p = _SPACE.match(html, m.end()).end()
        if p < n and html[p] == "=":
            p = _SPACE.match(html, p + 1).end()
            if p >= n:
                return attrs, n, False
            if html[p] in "\"'":
                quote = html[p]
                e = html.find(quote, p + 1)
                if e < 0:  # the value never ends: the rest of the document is this tag
                    return attrs, n, False
                attrs.append(Attr(aname, html[p + 1:e], p + 1, e, quote))
                p = e + 1
            else:
                q = _UNQ.match(html, p).end()
                attrs.append(Attr(aname, html[p:q], p, q, ""))
                p = q
        else:
            attrs.append(Attr(aname, "", -1, -1, ""))


def iter_tags(html: str, names: set[str] | frozenset[str] | None = None, start: int = 0) -> Iterator[Tag]:
    """Yield start tags (lower-cased ``names`` only, or all) in document order. An unterminated tag ends the scan."""
    n = len(html)
    pos = start
    while True:
        i = html.find("<", pos)
        if i < 0 or i + 1 >= n:
            return
        m = _NAME.match(html, i + 1)
        if not m:
            pos = i + 1
            continue
        nm = m.group(0).lower()
        j = m.end()
        if j < n and html[j] not in _WS and html[j] not in "/>":
            pos = j
            continue
        if names is not None and nm not in names:
            pos = j
            continue
        attrs, end, closed = _parse_tag(html, i, j)
        yield Tag(nm, i, end, attrs, closed)
        if not closed:
            return
        pos = end


def first_tag(html: str, name: str) -> Tag | None:
    for t in iter_tags(html, frozenset((name,))):
        return t
    return None


def style_blocks(html: str) -> Iterator[tuple[int, int]]:
    """(start, end) of the text inside each terminated ``<style>…</style>``."""
    pos = 0
    while True:
        t = None
        for t in iter_tags(html, frozenset(("style",)), pos):
            break
        if t is None or not t.closed:
            return
        a = t.end
        m = _STYLE_END.search(html, a)
        if not m:
            return
        yield a, m.start()
        pos = m.start()


def css_urls(css: str, repl) -> str:
    """Replace every ``url(...)`` target with ``repl(url)`` (None keeps it). Linear: every search resumes where the last ended."""
    out: list[str] = []
    pos = last = 0
    n = len(css)
    stop_at = -2  # cached index of the next ) or quote at/after the cursor; -1 = none left
    while True:
        m = _URL_OPEN.search(css, pos)
        if not m:
            break
        j = m.end()
        while j < n and css[j] in _WS:
            j += 1
        if j >= n:
            break
        quote = css[j] if css[j] in "\"'" else ""
        if quote:
            s = j + 1
            e = css.find(quote, s)
            if e < 0:
                pos = m.end()
                continue
            k = e + 1
            while k < n and css[k] in _WS:
                k += 1
            if k >= n or css[k] != ")":
                pos = m.end()
                continue
            url, v0, v1, close = css[s:e], s, e, k + 1
        else:
            if stop_at != -1 and stop_at < j:
                mm = _URL_STOP.search(css, j)
                stop_at = mm.start() if mm else -1
            if stop_at == -1:
                break
            if css[stop_at] != ")" or stop_at == j:
                pos = m.end()
                continue
            raw = css[j:stop_at]
            url = raw.rstrip(_WS)
            v0, v1, close = j, j + len(url), stop_at + 1
        new = repl(url)
        if new is None:
            pos = close
            continue
        out.append(css[last:v0])
        out.append(new)
        last = v1
        pos = close
    out.append(css[last:])
    return "".join(out)


def _strip_tags(s: str) -> str:
    out: list[str] = []
    pos = 0
    while True:
        i = s.find("<", pos)
        if i < 0:
            out.append(s[pos:])
            break
        out.append(s[pos:i])
        j = s.find(">", i + 1)
        if j < 0:
            out.append(s[i:])
            break
        pos = j + 1
    return "".join(out)


def element_text(html: str, tag: str) -> str | None:
    """Inner text of the first ``<tag>…</tag>`` with inner tags removed, or None. Linear."""
    end_re = {"title": _TITLE_END, "h2": _H2_END}.get(tag, _H1_END)
    t = first_tag(html, tag)
    if t is None or not t.closed:
        return None
    m = end_re.search(html, t.end)
    if not m:
        return None
    return _strip_tags(html[t.end:m.start()])


def has_slide_class(html: str) -> bool:
    for t in iter_tags(html, frozenset(("section", "div", "article"))):
        a = t.get("class")
        if a and a.quote and re.search(r"\bslide\b", a.value):
            return True
    return False
