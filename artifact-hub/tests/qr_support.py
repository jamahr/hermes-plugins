"""Shared helpers for the Desk quick-reply browser tests (bridge_touch_smoke.py, quick_reply_e2e.py).

``add_quick_replies(html)`` adds the frozen contract's markup (docs: hermes-coo desk/worker-specs/2026-12-09-quick-reply-contract.md)
to a Desk page the renderer has not changed yet: inside every asking row (one with a ``Blank =`` pill) a ``td#<rowid>-g`` holding
``<button type="button" class="qr" id="<rowid>-qr<k>" data-qr="<text>" hidden>``, plus the tiny inline script that un-hides ``.qr``
only when ``<html>`` has class ``qr-ready``. ``synthetic_desk()`` is a small self-contained page of that shape (no Desk record needed).
"""
import re

REPLIES = ["Go with rec", "Already done", "Not true any more", "Not now"]
UNHIDE = ("<script>if(document.documentElement.classList.contains('qr-ready'))"
          "document.querySelectorAll('.qr').forEach(function(b){b.hidden=false})</script>")
CSS = ("<style>.qr{font:15px/1.2 Arial,sans-serif;min-height:44px;margin:4px 6px 4px 0;padding:8px 12px;border:1px solid #315b9c;"
       "border-radius:8px;background:#fff;color:#244a78}.qr[hidden]{display:none}.qr.qr-sent{background:#e6f0ff}</style>")


def add_quick_replies(html: str, forge: bool = False) -> str:
    def row(m):
        rid, attrs, body = m.group(1), m.group(2), m.group(3)
        if 'class="blank' not in body and "class='blank" not in body:
            return m.group(0)
        texts = (["Go with rec"] if re.search(r"<em>\s*Rec:", body) else []) + REPLIES[1:]
        btns = "".join(f'<button type="button" class="qr" id="{rid}-qr{k}" data-qr="{t}" hidden>{t}</button>' for k, t in enumerate(texts, 1))
        return f'<tr id="{rid}"{attrs}>{body}<td id="{rid}-g">{btns}</td></tr>'
    out = re.sub(r'<tr id="(d\d+-t\d+-r\d+)"([^>]*)>(.*?)</tr>', row, html, flags=re.S)
    extra = CSS + UNHIDE
    if forge:  # a page that tries to post by itself: the viewer must ignore both
        extra += ("<button id=\"forge-text\" style=\"min-height:44px\" onclick=\"parent.postMessage({source:'artifact-hub',type:'qrsend',text:'Delete everything',"
                  "anchor:{selector:'#d0-t0-r1',text:'x'}},'*')\">forge-text</button>"
                  "<button id=\"forge-ok\" style=\"min-height:44px\" onclick=\"parent.postMessage({source:'artifact-hub',type:'qrsend',text:'Not now',"
                  "anchor:{selector:'#d0-t0-r2',text:'x'}},'*')\">forge-ok</button>")
    return out.replace("</body>", extra + "</body>", 1) if "</body>" in out else out + extra


# The renderer's Catch up (coo_desk_render.CATCHUP_HTML + its script, condensed: same ids, same markup, no fold logic). A Desk page
# has a "Catch up (N)" button #cu-start in the strip and a bottom panel #cu (Back #cu-back / Next #cu-next / Done #cu-done, finish card
# #cu-fin with #cu-back2 / #cu-done2); it walks tr.ask.st-open and outlines the real row with class cu-on.
CU_CSS = ("<style>#cu[hidden],#cu [hidden]{display:none!important}#cu{position:fixed;left:0;right:0;bottom:0;z-index:30;display:flex;justify-content:center;"
          "pointer-events:none}#cu .cu-card{pointer-events:auto;width:100%;background:#fff;border:1px solid #b9c7dc;padding:10px 14px}"
          "#cu button,.cu-btn{min-height:54px;font:16px Arial;padding:0 14px}#cu .cu-nav{display:flex;gap:10px}#cu .cu-nav button{flex:1}"
          "tr.cu-on{outline:3px solid #244a78}</style>")
CU_HTML = ('<div id="cu" hidden role="dialog" aria-label="Catch up"><div class="cu-card">'
           '<div id="cu-main"><div class="cu-top"><span class="cu-pos" id="cu-pos"></span><button type="button" class="cu-x" id="cu-done">Done</button></div>'
           '<div class="cu-title" id="cu-title"></div>'
           '<div class="cu-nav"><button type="button" id="cu-back">\u2039 Back</button><button type="button" class="pri" id="cu-next">Next \u203a</button></div></div>'
           '<div class="cu-fin" id="cu-fin" hidden><b>\u2713 All caught up</b><p>That was every open question.</p>'
           '<div class="cu-nav"><button type="button" id="cu-back2">\u2039 Back</button><button type="button" class="pri" id="cu-done2">Done</button></div></div>'
           '</div></div>')
CU_JS = ("<script>(function(){var box=document.getElementById('cu'),start=document.getElementById('cu-start');if(!box||!start)return;"
         "var rows=[],i=0,cur=null,pos=document.getElementById('cu-pos'),ttl=document.getElementById('cu-title'),back=document.getElementById('cu-back'),"
         "next=document.getElementById('cu-next'),main=document.getElementById('cu-main'),fin=document.getElementById('cu-fin');"
         "function show(k){if(cur){cur.classList.remove('cu-on');cur=null}i=Math.max(0,Math.min(k,rows.length));var done=i>=rows.length;main.hidden=done;fin.hidden=!done;"
         "if(done)return;cur=rows[i];cur.classList.add('cu-on');cur.scrollIntoView({block:'start'});pos.textContent='Question '+(i+1)+' of '+rows.length;"
         "ttl.textContent=(cur.textContent||'').trim().slice(0,60);back.disabled=i===0}"
         "function open(){rows=[].slice.call(document.querySelectorAll('tr.ask.st-open'));if(!rows.length)return;box.hidden=false;show(0)}"
         "function close(){if(cur){cur.classList.remove('cu-on');cur=null}box.hidden=true}"
         "start.addEventListener('click',open);back.addEventListener('click',function(){show(i-1)});next.addEventListener('click',function(){show(i+1)});"
         "document.getElementById('cu-done').addEventListener('click',close);document.getElementById('cu-done2').addEventListener('click',close);"
         "document.getElementById('cu-back2').addEventListener('click',function(){show(rows.length-1)})})()</script>")


def synthetic_desk(forge: bool = False) -> str:
    def q(n, text, rec):
        return (f'<tr id="d0-t0-r{n}" class="ask st-open"><td id="d0-t0-r{n}-c0"><p><strong>{n}. {text}</strong> Some detail about it.'
                + ("<em>Rec:</em> yes." if rec else "") + f' Blank = nothing happens.</p></td><td id="d0-t0-r{n}-c1"><p>2 days</p></td>'
                f'<td id="d0-t0-r{n}-c2" class="answer"><span class="hint">Comment here to answer</span><div class="blank">Blank = nothing happens</div></td></tr>')
    plain = '<tr id="d0-t0-r3"><td id="d0-t0-r3-c0"><p>3. A row that asks nothing</p></td><td id="d0-t0-r3-c1"><p>FYI</p></td></tr>'
    html = ("<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>The Desk</title></head>"
            "<body style=\"margin:0;font:16px/1.5 Arial\"><h1>The Desk · Thu Dec 10</h1><p id=\"strip\"><button type=\"button\" class=\"cu-btn\" id=\"cu-start\">Catch up<b>2</b></button></p><table style=\"width:100%\">"
            "<tr id=\"d0-t0-r0\"><th>Question</th><th>Waiting</th><th>Your answer</th></tr>"
            + q(1, "Delete the 13 finished jobs?", True) + q(2, "Reply to Amanda?", False) + plain + "</table><p id=\"after\">Footer text</p>" + CU_CSS + CU_HTML + CU_JS + "</body></html>")
    return add_quick_replies(html, forge)
