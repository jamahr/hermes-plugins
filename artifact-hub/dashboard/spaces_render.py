"""Build an opaque-origin Space document for the artifact-hub render route.

The caller MUST send CSP sandbox headers; never serve this document unsandboxed.
"""
import json
import os
from datetime import datetime
from pathlib import Path
import re

_ID = re.compile(r'^[a-z0-9][a-z0-9-]{0,47}$')
_MAX_JSON = 2 * 1024 * 1024
_MAX_HTML = 1024 * 1024
_MAX_HISTORY = 8 * 1024 * 1024
_MAX_FEEDBACK_FILE = 4 * 1024 * 1024
_MAX_FEEDBACK = 1000
_FEEDBACK_KEYS = ('ts', 'event', 'kid', 'item_id', 'scope', 'note', 'source', 'sig', 'label')

BRIDGE = r"""(()=>{let last=0,seq=0;const actions=new Map();
function ask(p,c){p=String(p||'').trim();if(!p||Date.now()-last<700)return false;last=Date.now();parent.postMessage({type:'hermes-space-ask',prompt:p.slice(0,1500),context:String(c||'').slice(0,500)},'*');return true}
function act(index,key){key=String(key);if(actions.has(key))return;const requestId=Date.now().toString(36)+'-'+(++seq);const timer=setTimeout(()=>{window.dispatchEvent(new MessageEvent('message',{source:parent,data:{type:'hermes-space-act-error',key,error:'No response to this approval. Check Approval jobs before trying again.'}}));actions.delete(key)},120000);actions.set(key,{requestId,timer});parent.postMessage({type:'hermes-space-act',index:Number(index),key,requestId},'*')}
addEventListener('message',e=>{const d=e.data;if(e.source!==parent||!d||d.type!=='hermes-space-act-reply')return;const a=actions.get(d.key);if(a&&a.requestId===d.requestId){clearTimeout(a.timer);actions.delete(d.key)}});
window.space={ask,draft:p=>parent.postMessage({type:'hermes-space-draft',prompt:String(p||'').slice(0,1500)},'*'),act,ready:()=>parent.postMessage({type:'hermes-space-ready'},'*'),openChat:()=>parent.postMessage({type:'hermes-space-open'},'*')};window.hermes=window.hermes||{send:p=>Promise.resolve(ask(p)?{ok:true}:{ok:false,error:'throttled'})};
document.addEventListener('click',e=>{const el=e.target.closest&&e.target.closest('[data-hermes-send],[data-ask]');if(el){e.preventDefault();e.stopPropagation();ask(el.getAttribute('data-hermes-send')||el.getAttribute('data-ask'),el.getAttribute('data-context')||'')}},true)})();"""

# Only a Space that opted in (space.json "feedback": true) AND is rendered by a server whose feedback route is loaded gets this:
# window.space.feedback(obj) -> Promise<{ok}|{ok:false,error}>. The viewer (spaces.js) cleans the request and POSTs it.
BRIDGE_FEEDBACK = r"""(()=>{let n=0;const pend=new Map();
addEventListener('message',e=>{const d=e.data;if(e.source!==parent||!d||d.type!=='hermes-space-feedback-reply')return;const p=pend.get(d.requestId);if(p){clearTimeout(p.t);pend.delete(d.requestId);p.res(d.ok===true?{ok:true}:{ok:false,error:String(d.error||'not saved').slice(0,200)})}});
window.space.feedback=o=>new Promise(res=>{if(pend.size>=5){res({ok:false,error:'Too many saves at once. Try again.'});return}const requestId=Date.now().toString(36)+'-'+(++n);const t=setTimeout(()=>{pend.delete(requestId);res({ok:false,error:'No response. Try again.'})},20000);pend.set(requestId,{res,t});parent.postMessage({type:'hermes-space-feedback',requestId,payload:o&&typeof o==='object'&&!Array.isArray(o)?o:{}},'*')})})();"""


def _snapshot_js():
    """The "This screen isn't working" probe (same file the artifact bridge carries). Missing file = no picture for this Space, nothing else."""
    try:
        return (Path(__file__).resolve().parent.parent / 'artifact_hub_core' / 'snapshot.js').read_text(encoding='utf-8').replace('</script', '<\\/script')
    except OSError:
        return ''


_HEAD_OPEN = re.compile(r'<head(?=[\s/>])', re.I)


def _head_end(html):
    """Index just after the first ``<head ...>`` start tag, or -1. One forward pass: a tag that never closes (a
    megabyte of ``<head ``) must not cost a rescan per occurrence, as the old ``<head\\b[^>]*>`` pattern did."""
    m = _HEAD_OPEN.search(html)
    if not m:
        return -1
    quote = ''
    for i in range(m.end(), min(len(html), m.end() + 65536)):
        c = html[i]
        if quote:
            if c == quote:
                quote = ''
        elif c in '"\'':
            quote = c
        elif c == '>':
            return i + 1
    return -1


def _read(base, relative, limit):
    path = base / relative
    try:
        if path.is_symlink() or not path.is_file() or not path.resolve().is_relative_to(base):
            return None
        with path.open('rb') as f:
            raw = f.read(limit + 1)
        if len(raw) > limit:
            raise ValueError(f'{relative} exceeds size limit')
        return raw.decode('utf-8', errors='replace')
    except OSError:
        return None


def _json(base, relative):
    text = _read(base, relative, _MAX_JSON)
    if text is None:
        return None
    try:
        return json.loads(text)
    except ValueError:
        return {'_error': f'{relative} is not valid JSON'}


def _history(base):
    text = _read(base, 'data/history.jsonl', _MAX_HISTORY)
    rows = []
    for line in (text or '').splitlines()[-540:]:
        try:
            rows.append(json.loads(line))
        except ValueError:
            pass
    return rows


def _feedback_events(base):
    """The newest events of <space>/feedback.jsonl as the page's own reader wants them: plain string fields only, bad lines dropped."""
    try:
        text = _read(base, 'feedback.jsonl', _MAX_FEEDBACK_FILE)
    except ValueError:
        return []
    rows = []
    for line in (text or '').splitlines()[-_MAX_FEEDBACK * 2:]:
        try:
            ev = json.loads(line)
        except ValueError:
            continue
        if isinstance(ev, dict) and isinstance(ev.get('event'), str) and isinstance(ev.get('kid'), str):
            rows.append({k: ev[k] for k in _FEEDBACK_KEYS if isinstance(ev.get(k), str)})
    return rows[-_MAX_FEEDBACK:]


def render_space_document(space_id: str, *, theme: str, seen: str | None, feedback_route: bool = False) -> str:
    if not isinstance(space_id, str) or not _ID.fullmatch(space_id):
        raise KeyError(space_id)
    if theme not in ('light', 'dark'):
        raise ValueError('invalid theme')
    if seen:
        if not isinstance(seen, str) or len(seen) > 80:
            raise ValueError('invalid seen')
        try:
            datetime.fromisoformat(seen.replace('Z', '+00:00'))
        except ValueError:
            raise ValueError('invalid seen') from None
    elif seen is not None and seen != '':
        raise ValueError('invalid seen')
    root = os.environ.get('HERMES_SPACES_ROOT')
    if not root:
        from hermes_constants import get_hermes_home
        root = str(get_hermes_home() / 'spaces')
    root = Path(root).expanduser().resolve()
    base = root / space_id
    if base.is_symlink() or not base.is_dir() or base.resolve().parent != root:
        raise KeyError(space_id)
    base = base.resolve()
    artifact = _read(base, 'artifact.html', _MAX_HTML)
    if artifact is None:
        raise KeyError(space_id)
    meta = _json(base, 'space.json')
    if not isinstance(meta, dict):
        meta = {}
    history = _history(base)
    previous = None
    if seen:
        visit = datetime.fromisoformat(seen.replace('Z', '+00:00'))
        for row in history:
            try:
                stamp = datetime.fromisoformat(row.get('t', '').replace('Z', '+00:00'))
                if stamp.tzinfo and visit.tzinfo and stamp <= visit:
                    previous = row
            except (ValueError, AttributeError, TypeError):
                pass
    viewer = {'last_seen_at': seen, 'last': previous} if seen else {}
    can_feedback = bool(feedback_route and meta.get('feedback') is True)
    payload = {'space': {'id': space_id, 'title': meta.get('title', space_id), 'question': meta.get('question'), 'bot': meta.get('bot')}, 'latest': _json(base, 'data/latest.json'), 'history': history, 'brief': _json(base, 'brief.json'), 'viewer': viewer,
               'feedback': _feedback_events(base)}
    data = json.dumps(payload, ensure_ascii=False).replace('&', r'\u0026').replace('<', r'\u003c').replace('>', r'\u003e').replace('\u2028', r'\u2028').replace('\u2029', r'\u2029')
    palette = ('--foreground:#e8ecf1;--muted-foreground:#aab5c2;--faint-foreground:#8793a2;--accent:#8ab4ff;--border:#45515e;--card:#202a35;--surface:#18212b;--ok:#60cf98;--warn:#f0bb62;--bad:#ff8787;--blue:#8ab4ff;--purple:#c7a6ff' if theme == 'dark' else '--foreground:#1c2732;--muted-foreground:#516172;--faint-foreground:#697989;--accent:#245bb8;--border:#cbd5df;--card:#fff;--surface:#f0f4f8;--ok:#177849;--warn:#965800;--bad:#b32632;--blue:#245bb8;--purple:#7044a5')
    head = f'<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{{{palette};--font:system-ui,sans-serif;color-scheme:{theme}}}html,body{{margin:0;background:transparent;color:var(--foreground);font-family:var(--font)}}</style><script>window.SPACE={data};{BRIDGE}{BRIDGE_FEEDBACK if can_feedback else ""}{_snapshot_js()}</script>'
    end = _head_end(artifact)
    if end >= 0:
        return artifact[:end] + head + artifact[end:]
    return '<!doctype html><html><head>' + head + '</head><body>' + artifact + '</body></html>'
