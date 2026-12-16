// Browser host for Hermes Spaces. The artifact is always an opaque-origin frame.
import { renderMarkdown } from './markdown.js';
import { flagScreen, flagAvailable, FLAG_LABEL } from './flag.js';

const STYLE = `
.sp-root {
  --bg: #f4f7fa; --fg: #1c2732; --muted: #516172; --border: #cbd5df; --card: #fff; --accent: #245bb8;
  color: var(--fg); background: var(--bg); height: 100%; min-height: 0; display: flex; flex-direction: column;
  font: 14px system-ui, sans-serif; overflow: hidden;
}
.sp-root[data-theme=dark] {
  --bg: #18212b; --fg: #e8ecf1; --muted: #aab5c2; --border: #45515e; --card: #202a35; --accent: #8ab4ff;
  color-scheme: dark;
}
@media (prefers-color-scheme: dark) {
  .sp-root:not([data-theme]) {
    --bg: #18212b; --fg: #e8ecf1; --muted: #aab5c2; --border: #45515e; --card: #202a35; --accent: #8ab4ff;
  }
}
.sp-root * { box-sizing: border-box; }
.sp-root button, .sp-root textarea { font: inherit; color: inherit; }
.sp-root button {
  background: var(--card); border: 1px solid var(--border); border-radius: 7px; padding: 7px 10px; cursor: pointer;
}
.sp-root button:disabled { opacity: .5; cursor: default; }
.sp-root button:focus-visible, .sp-root textarea:focus-visible { outline: 2px solid var(--accent); }
.sp-root .sp-bar {
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 8px; border-bottom: 1px solid var(--border);
}
.sp-root .sp-title { font-weight: 700; flex: 1; min-width: 120px; }
.sp-root .sp-muted { color: var(--muted); font-size: 12px; }
.sp-root .sp-main { display: flex; flex: 1; min-height: 0; min-width: 0; }
.sp-root iframe { flex: 1; min-width: 0; width: 100%; border: 0; }
.sp-root .sp-panel {
  width: 380px; max-width: 45%; display: flex; flex-direction: column; border-left: 1px solid var(--border);
  min-height: 0; background: var(--card);
}
.sp-root .sp-panel[hidden], .sp-root [hidden] { display: none; }
.sp-root .sp-panelhead { display: flex; align-items: center; gap: 6px; padding: 8px; border-bottom: 1px solid var(--border); }
.sp-root .sp-panelhead strong { flex: 1; }
.sp-root .sp-rows { overflow: auto; flex: 1; padding: 8px; overflow-wrap: anywhere; }
.sp-root .sp-question { background: var(--bg); border-radius: 8px; padding: 8px; margin-top: 12px; }
.sp-root .sp-answer { margin: 6px 0; }
.sp-root .sp-answer p { margin: 0 0 6px; }
.sp-root .sp-answer p:last-child { margin-bottom: 0; }
.sp-root .sp-answer ul { margin: 4px 0; padding-left: 20px; }
.sp-root .sp-answer code { font: .92em ui-monospace, Menlo, Consolas, monospace; background: var(--bg); border-radius: 4px; padding: 1px 5px; }
.sp-root .sp-answer a { color: var(--accent); text-decoration: underline; }
.sp-root .sp-compose { padding: 8px; border-top: 1px solid var(--border); }
.sp-root textarea {
  width: 100%; resize: vertical; min-height: 60px; background: var(--card); border: 1px solid var(--border);
  border-radius: 6px; padding: 8px;
}
.sp-root .sp-actions { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.sp-root .sp-status { padding: 4px 8px; border-bottom: 1px solid var(--border); overflow-wrap: anywhere; }
.sp-root .sp-status details { max-height: 130px; overflow: auto; }
.sp-root .sp-error { color: #c23535; }
.sp-root .sp-overlay { position: absolute; inset: 0; background: #0009; display: grid; place-items: center; z-index: 10; padding: 16px; }
.sp-root .sp-dialog {
  background: var(--card); color: var(--fg); padding: 18px; border-radius: 10px; max-width: 540px; max-height: 90%;
  overflow: auto; width: 100%; white-space: pre-wrap; overflow-wrap: anywhere;
}
.sp-root .sp-dialog h2 { margin-top: 0; font-size: 18px; }
.sp-root .sp-dialog .sp-actions { justify-content: flex-end; margin-top: 15px; }
.sp-root .sp-link { color: var(--accent); }
.sp-root .sp-bar { position: relative; }
.sp-root .sp-more, .sp-root .sp-ico { display: none; }
/* \u22ef is shown at every width once the server has the "This screen isn't working" route; Versions and Ask sit in it only on phone widths */
.sp-root .sp-more.sp-flagged { display: inline-flex; align-items: center; justify-content: center; min-width: 44px; min-height: 44px; padding: 0 8px; }
.sp-root .sp-menu button { white-space: nowrap; }
.sp-root .sp-menu .sp-narrow-only { display: none; }
.sp-root .sp-menu {
  position: absolute; right: 8px; top: 100%; z-index: 6; min-width: 170px; display: flex; flex-direction: column; padding: 4px;
  background: var(--card); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 8px 24px #0003;
}
.sp-root .sp-menu[hidden], .sp-root .sp-menu-scrim[hidden] { display: none; }
.sp-root .sp-menu-scrim { position: absolute; inset: 0; z-index: 5; background: transparent; }
.sp-root .sp-menu button { min-height: 44px; text-align: left; border: 0; background: transparent; padding: 8px 12px; }
.sp-root .sp-menu button:hover { background: var(--bg); }
/* Phone and tablet: only the title and a Refresh icon stay in the toolbar; Versions and Ask live under the \u22ef menu, and the
   "Approval jobs (0)" line is hidden until there is a job to show. Wider screens keep every button. */
@media (max-width: 820px) {
  .sp-root .sp-wide { display: none; }
  .sp-root .sp-lbl { display: none; }
  .sp-root .sp-ico { display: inline; font-size: 20px; line-height: 1; }
  .sp-root .sp-more { display: inline-flex; align-items: center; justify-content: center; }
  .sp-root .sp-menu .sp-narrow-only { display: flex; align-items: center; }
  .sp-root .sp-bar .sp-refresh, .sp-root .sp-bar .sp-more { min-width: 44px; min-height: 44px; padding: 0 8px; }
  .sp-root .sp-status.sp-quiet { display: none; }
}
@media (max-width: 700px) {
  .sp-root .sp-main { position: relative; }
  .sp-root .sp-panel { position: absolute; inset: 0; width: 100%; max-width: none; z-index: 2; border: 0; }
  .sp-root .sp-bar { gap: 5px; }
  .sp-root .sp-bar button { padding: 6px; }
}
`;

const ASK_STATES_BUSY = ['queued', 'investigating', 'answering'];

export async function mountSpace(el, spaceId, ctx) {
  const base = ctx.apiBase + '/spaces/' + encodeURIComponent(spaceId);
  let active = true;
  let askTimer, jobTimer, refreshTimer;
  let sending = false;
  let running = false;
  let asks = [];
  let jobs = [];
  let session = null;
  let approval = null;
  let frame;
  let lastSignature;
  let confirming = false;
  const timers = new Set();

  const later = (fn, ms) => {
    const t = setTimeout(() => { timers.delete(t); if (active) fn(); }, ms);
    timers.add(t);
    return t;
  };
  const cancel = (t) => { clearTimeout(t); timers.delete(t); };
  const get = (path) => ctx.fetchJSON(base + path);
  const post = (path, body) => ctx.fetchJSON(base + path, { method: 'POST', body });
  const err = (e) => String(e?.message || e?.detail || e?.error || e || 'Unknown error');
  const make = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const button = (text, fn) => {
    const b = make('button', '', text);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  };

  // ---------- skeleton ----------
  const root = make('section', 'sp-root');
  root.dataset.theme = ctx.theme === 'dark' ? 'dark' : 'light';
  const style = make('style');
  style.textContent = STYLE;
  root.append(style);
  el.append(root);
  root.style.position = 'relative';

  const bar = make('header', 'sp-bar');
  const title = make('span', 'sp-title', 'Loading space…');
  const status = make('div', 'sp-status');
  status.setAttribute('aria-live', 'polite');
  const main = make('div', 'sp-main');
  frame = make('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  const panel = make('aside', 'sp-panel');
  panel.hidden = true;
  const panelHead = make('div', 'sp-panelhead');
  const panelTitle = make('strong', '', 'Ask');

  const openChat = () => {
    if (!session) {
      ctx.toast('Open this in a Hermes chat');
      return;
    }
    const link = document.createElement('a');
    link.href = 'hermes-agent://session?id=' + encodeURIComponent(session);
    link.textContent = 'Open this in a Hermes chat';
    link.className = 'sp-link';
    rows.append(link);
  };

  const rows = make('div', 'sp-rows');
  const composer = make('div', 'sp-compose');
  const input = make('textarea');
  input.placeholder = 'Ask about anything on this page';
  input.setAttribute('aria-label', 'Question');
  const sendBtn = button('Ask', (e) => { if (e.isTrusted) send(input.value); });
  const toggle = () => {
    panel.hidden = !panel.hidden;
    if (!panel.hidden) input.focus();
  };

  panelHead.append(
    panelTitle,
    button('New conversation', () => send(space.suggestions?.[0] || 'How is it looking right now?', '', true)),
    button('Open chat', openChat),
    button('Close', () => { panel.hidden = true; }),
  );
  composer.append(input, make('div', 'sp-actions'));
  composer.lastChild.append(make('span', 'sp-muted', 'Changes nothing until you say go.'), sendBtn);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && e.isTrusted) {
      e.preventDefault();
      send(input.value);
    }
  });
  panel.append(panelHead, rows, composer);
  main.append(frame, panel);
  root.append(bar, status, main);

  // ---------- the Space document ----------
  let doc;
  try {
    doc = await get('');
  } catch (e) {
    title.textContent = 'Space unavailable';
    status.textContent = err(e);
    bar.append(title);
    return { unmount() { active = false; root.remove(); } };
  }
  if (!active) return { unmount() {} };

  const space = doc.space || {};
  ctx.setTitle(space.title || spaceId);
  title.textContent = space.title || spaceId;
  panelTitle.textContent = 'Ask @' + (space.bot || 'bot');
  frame.title = (space.title || spaceId) + ' space';

  // "since you were last here": remember the previous visit once an hour has passed
  function seenValue() {
    try {
      const key = 'spaces.seen:' + spaceId;
      const rec = JSON.parse(localStorage.getItem(key) || '{}');
      const now = Date.now();
      const prev = rec.cur && now - rec.cur > 3600000 ? rec.cur : rec.prev;
      localStorage.setItem(key, JSON.stringify({ cur: now, prev }));
      return prev ? new Date(prev).toISOString() : '';
    } catch {
      return '';
    }
  }
  const seen = seenValue();
  const renderUrl = () => ctx.renderBase + '/spaces/' + encodeURIComponent(spaceId) + '/render?'
    + new URLSearchParams({ theme: ctx.theme === 'dark' ? 'dark' : 'light', seen });
  frame.src = renderUrl();

  const versions = async () => {
    const overlay = dialog('Earlier versions');
    const body = overlay.querySelector('.sp-dialog');
    const list = make('div', '', 'Loading…');
    body.append(list);
    try {
      const data = await get('/versions');
      list.replaceChildren();
      if (!data.versions?.length) list.textContent = 'No earlier versions';
      else for (const v of data.versions.slice(0, 20)) list.append(make('p', '', v.name));
    } catch (e) {
      list.textContent = err(e);
    }
  };
  const reloadFrame = () => { frame.src = renderUrl(); pollJobs(); };
  const wide = (b) => { b.classList.add('sp-wide'); return b; };
  const refreshBtn = button('', reloadFrame);
  refreshBtn.classList.add('sp-refresh');
  refreshBtn.title = 'Refresh';
  refreshBtn.setAttribute('aria-label', 'Refresh');
  refreshBtn.append(make('span', 'sp-lbl', 'Refresh'), make('span', 'sp-ico', '\u21bb'));
  const menu = make('div', 'sp-menu');
  menu.hidden = true;
  menu.setAttribute('role', 'menu');
  const moreBtn = button('\u22ef', () => { setMenu(menu.hidden); });
  moreBtn.classList.add('sp-more');
  moreBtn.title = 'More';
  moreBtn.setAttribute('aria-label', 'More');
  moreBtn.setAttribute('aria-haspopup', 'menu');
  moreBtn.setAttribute('aria-expanded', 'false');
  // an invisible cover while the menu is open: a tap on the page (a frame, which never bubbles a click to this document) closes it
  const menuScrim = make('div', 'sp-menu-scrim');
  menuScrim.hidden = true;
  menuScrim.addEventListener('click', () => setMenu(false));
  function setMenu(open) {
    menu.hidden = !open;
    menuScrim.hidden = !open;
    moreBtn.setAttribute('aria-expanded', String(open));
  }
  const menuItem = (text, fn) => {
    const b = button(text, () => { setMenu(false); fn(); });
    b.setAttribute('role', 'menuitem');
    return b;
  };
  const narrowOnly = (b) => { b.classList.add('sp-narrow-only'); return b; };
  menu.append(narrowOnly(menuItem('Versions', versions)), narrowOnly(menuItem('Ask', toggle)));
  // "This screen isn't working": first in the same menu, only where the server has the route (an older server answers 404)
  flagAvailable(ctx.renderBase).then((ok) => {
    if (!ok || !active) return;
    menu.prepend(menuItem(FLAG_LABEL, () => flagScreen({ kind: 'space', id: spaceId, title: space.title || spaceId, frame, protocol: 'space', apiBase: ctx.renderBase, hash: '#/s/' + spaceId })));
    moreBtn.classList.add('sp-flagged');
  });
  const onDocClick = (e) => { if (!menu.hidden && !menu.contains(e.target) && e.target !== moreBtn) setMenu(false); };
  const onDocKey = (e) => { if (e.key === 'Escape' && !menu.hidden) { setMenu(false); moreBtn.focus(); } };
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onDocKey);
  bar.append(title, wide(button('Versions', versions)), refreshBtn, wide(button('Ask', toggle)), moreBtn, menu);
  root.append(menuScrim);

  function dialog(heading, onClose = () => {}) {
    const overlay = make('div', 'sp-overlay');
    const box = make('div', 'sp-dialog');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.append(make('h2', '', heading), button('Close', () => { overlay.remove(); onClose(); }));
    overlay.append(box);
    root.append(overlay);
    return overlay;
  }

  // ---------- Ask: questions and the bot's streamed answers ----------
  function showRows() {
    rows.replaceChildren();
    if (!asks.length) {
      rows.append(make('p', 'sp-muted', 'Click anything in the view, or ask here.'));
      for (const suggestion of (space.suggestions || []).slice(0, 4)) rows.append(button(suggestion, () => send(suggestion)));
    }
    for (const a of asks) {
      const entry = make('div');
      entry.append(make('div', 'sp-question', a.question));
      let progress;
      if (a.state === 'error') progress = 'Could not finish: ' + (a.error || 'unknown error');
      else if (ASK_STATES_BUSY.includes(a.state)) progress = 'Answering…';
      else progress = a.steps?.length ? 'Checked ' + a.steps.length + ' things' : 'Answered from the page data';
      entry.append(make('div', 'sp-muted', progress));
      if (a.steps?.length) {
        const details = make('details');
        details.append(make('summary', '', 'What was checked'));
        for (const step of a.steps) details.append(make('div', '', step.label));
        entry.append(details);
      }
      if (a.answer) {
        // model text: a safe Markdown subset built from DOM nodes, never innerHTML
        const answer = make('div', 'sp-answer');
        answer.append(renderMarkdown(a.answer));
        entry.append(answer);
      }
      if (a.state === 'error') entry.append(button('Try again', () => send(a.question, a.context || '')));
      rows.append(entry);
    }
    rows.scrollTop = rows.scrollHeight;
  }

  async function pollAsks() {
    cancel(askTimer);
    try {
      const d = await get('/asks?limit=30');
      if (!active) return;
      asks = d.asks || [];
      session = d.thread_session || null;
      running = !!d.running || asks.some((a) => ASK_STATES_BUSY.includes(a.state));
      showRows();
    } catch (e) {
      if (active) ctx.toast('Could not load questions: ' + err(e));
    }
    if (active) askTimer = later(pollAsks, running ? 1000 : 15000);
  }

  async function send(question, context = '', newThread = false) {
    question = String(question || '').trim().slice(0, 1500);
    if (!question || sending) return;
    if (running) {
      ctx.toast('The bot is still answering.');
      return;
    }
    sending = true;
    sendBtn.disabled = true;
    try {
      await post('/ask', { question, context: String(context).slice(0, 500), new_thread: newThread });
      if (input.value.trim() === question) input.value = '';
      await pollAsks();
    } catch (e) {
      ctx.toast('Could not ask: ' + err(e));
    } finally {
      sending = false;
      sendBtn.disabled = false;
    }
  }

  // ---------- approval jobs ----------
  const postJobs = () => {
    if (frame.contentWindow) frame.contentWindow.postMessage({ type: 'hermes-space-jobs', jobs }, '*');
  };

  function showJobs() {
    status.replaceChildren();
    if (approval) status.append(make('p', approval.error ? 'sp-error' : '', approval.error || approval.text));
    const interrupted = jobs.find((j) => j.state === 'interrupted');
    if (interrupted) {
      status.append(make('p', 'sp-error', 'Interrupted: ' + (interrupted.fix || interrupted.title || 'approved job') + '. '
        + (interrupted.error || 'Check what happened before trying again.')));
    }
    const details = make('details');
    details.append(make('summary', '', 'Approval jobs (' + jobs.length + ')'));
    for (const j of [...jobs].reverse()) {
      details.append(make('p', '', [j.state, j.fix || j.title || j.id, j.error || j.result].filter(Boolean).join(' · ')));
    }
    status.append(details);
    status.classList.toggle('sp-quiet', !approval && !jobs.length);   // phone: nothing to show, so no line
  }

  async function pollJobs() {
    cancel(jobTimer);
    let busy = false;
    try {
      const d = await get('/jobs?limit=30');
      if (!active) return;
      jobs = d.jobs || [];
      busy = !!d.running?.length;
      postJobs();
      showJobs();
    } catch (e) {
      if (active) {
        approval = { error: 'Could not refresh approval jobs: ' + err(e) };
        showJobs();
      }
    }
    if (active) jobTimer = later(pollJobs, busy ? 2000 : 20000);
  }

  function reply(d, error) {
    if (error) frame.contentWindow?.postMessage({ type: 'hermes-space-act-error', key: d.key, error }, '*');
    frame.contentWindow?.postMessage({ type: 'hermes-space-act-reply', key: d.key, requestId: d.requestId }, '*');
  }

  async function confirmAction(d) {
    if (confirming) {
      reply(d, 'Another approval is already open.');
      return;
    }

    const item = doc.data?.brief?.items?.[d.index];
    if (!item || typeof item.approve !== 'string' || !item.approve.trim()) {
      reply(d, 'Plan not found. Refresh the page.');
      return;
    }
    confirming = true;
    const cancelled = () => { confirming = false; reply(d, 'Approval cancelled.'); };
    const box = dialog('Confirm approval', cancelled);
    const content = box.querySelector('.sp-dialog');
    content.append(make('p', '', item.title || 'Approved fix'), make('p', '', item.approve.trim()));
    const actions = make('div', 'sp-actions');
    const cancelButton = button('Cancel', () => { box.remove(); cancelled(); });
    const run = button('Run it', async (ev) => {
      if (!ev.isTrusted) return; // only a real tap on this button runs anything; the page cannot click it
      run.disabled = true;
      cancelButton.disabled = true;
      content.querySelector('button').disabled = true;
      approval = { text: 'Sending approval…' };
      showJobs();
      try {
        let timeout;
        const deadline = new Promise((_, reject) => {
          timeout = later(() => reject(new Error('No job receipt came back. Check Approval jobs before trying again.')), 12000);
        });
        let result;
        try {
          result = await Promise.race([post('/act', { index: d.index, key: d.key }), deadline]);
        } finally {
          cancel(timeout);
        }
        if (!result?.ok || !result.job?.id || result.job.key !== d.key) {
          throw new Error('No job receipt came back. Check Approval jobs before trying again.');
        }
        approval = { text: 'Approval ' + result.job.state + ' · ' + result.job.id };
        jobs = [...jobs.filter((j) => j.id !== result.job.id), result.job];
        box.remove();
        confirming = false;
        showJobs();
        postJobs();
        reply(d);
        await pollJobs();
      } catch (e) {
        box.remove();
        confirming = false;
        const message = 'Approval not confirmed: ' + err(e) + ' Check Approval jobs before trying again.';
        approval = { error: message };
        showJobs();
        reply(d, message);
      }
    });
    actions.append(cancelButton, run);
    content.append(actions);
    cancelButton.focus();
  }

  // ---------- feedback from the Space document: Dismiss, Restore, standing rules ----------
  // The page may only ask. Everything is checked here again (and by the route): known fields, exact shapes, caps.
  const FB_ACTIONS = ['dismiss', 'restore', 'rule_add', 'rule_remove'];
  const FB_ITEM = /^[a-z]{2,3}-[a-z_]{1,24}-[0-9a-f]{10}$/, FB_SIG = /^[A-Za-z0-9:._|+-]{0,40}$/;
  const FB_SCOPE = /^(item|app:[a-z0-9._+-]{1,60}|new_app:[a-z0-9._+-]{1,60}|notice:[a-z0-9._+-]{1,80})$/;
  let feedbackBusy = 0;
  function cleanFeedback(p) {
    if (!p || typeof p !== 'object' || Array.isArray(p)) return 'bad request';
    const out = {};
    if (typeof p.kid !== 'string' || !p.kid || p.kid.length > 40) return 'bad kid';
    out.kid = p.kid;
    if (!FB_ACTIONS.includes(p.action)) return 'bad action';
    out.action = p.action;
    for (const k of Object.keys(p)) if (!['kid', 'action', 'item_id', 'sig', 'scope', 'note', 'label'].includes(k)) return 'unknown field ' + String(k).slice(0, 20);
    if (p.item_id !== undefined) { if (typeof p.item_id !== 'string' || !FB_ITEM.test(p.item_id)) return 'bad item'; out.item_id = p.item_id; }
    if (p.sig !== undefined) { if (typeof p.sig !== 'string' || !FB_SIG.test(p.sig)) return 'bad signature'; out.sig = p.sig; }
    if (p.scope !== undefined) { if (typeof p.scope !== 'string' || !FB_SCOPE.test(p.scope)) return 'bad scope'; out.scope = p.scope; }
    if (p.note !== undefined) { if (typeof p.note !== 'string' || p.note.length > 500) return 'the note is longer than 500 characters'; out.note = p.note; }
    if (p.label !== undefined) { if (typeof p.label !== 'string' || p.label.length > 140) return 'label too long'; out.label = p.label; }
    out.source = window.matchMedia('(max-width: 820px)').matches ? 'phone' : 'desktop';
    return out;
  }
  async function sendFeedback(d) {
    const answer = (ok, error) => { frame.contentWindow?.postMessage({ type: 'hermes-space-feedback-reply', requestId: d.requestId, ok, error: error || '' }, '*'); };
    const body = cleanFeedback(d.payload);
    if (typeof body === 'string') { answer(false, body); return; }
    if (feedbackBusy >= 5) { answer(false, 'Too many saves at once. Try again.'); return; }
    feedbackBusy += 1;
    try {
      await ctx.fetchJSON(ctx.renderBase + '/spaces/' + encodeURIComponent(spaceId) + '/feedback', { method: 'POST', body });
      answer(true);
    } catch (e) {
      answer(false, err(e));
    } finally {
      feedbackBusy -= 1;
    }
  }

  // ---------- messages from the Space document (only from our own frame) ----------
  function onMessage(e) {
    if (!active || e.source !== frame.contentWindow || !e.data || typeof e.data !== 'object'
      || Array.isArray(e.data) || typeof e.data.type !== 'string') return;
    const d = e.data;
    if (d.type === 'hermes-space-ask' && typeof d.prompt === 'string' && (d.context == null || typeof d.context === 'string')) {
      // The page may suggest a question; it never sends one. The text lands in the Ask box (context included, so
      // nothing is sent that the user cannot read) and focus goes to Send: the user taps it.
      panel.hidden = false;
      const ctxText = String(d.context || '').trim();
      input.value = (String(d.prompt).trim() + (ctxText ? '\n\n(Context from the page: ' + ctxText + ')' : '')).slice(0, 1500);
      sendBtn.disabled = false;
      sendBtn.focus();
    } else if (d.type === 'hermes-space-draft' && typeof d.prompt === 'string') {
      panel.hidden = false;
      input.value = d.prompt.slice(0, 1500);
      input.focus();
    } else if (d.type === 'hermes-space-feedback' && typeof d.requestId === 'string' && d.requestId.length <= 100) {
      sendFeedback(d);
    } else if (d.type === 'hermes-space-ready') {
      postJobs();
    } else if (d.type === 'hermes-space-open') {
      openChat();
    } else if (d.type === 'hermes-space-act' && Number.isInteger(d.index) && d.index >= 0 && d.index <= 20
      && typeof d.key === 'string' && /^[a-f0-9]{8}$/.test(d.key)
      && typeof d.requestId === 'string' && d.requestId.length <= 100) {
      confirmAction(d);
    }
  }
  window.addEventListener('message', onMessage);
  frame.addEventListener('load', postJobs);
  pollAsks();
  pollJobs();

  // ---------- reload the frame when the Space's files change ----------
  async function refresh() {
    try {
      const next = await get('');
      if (!active) return;
      const sig = [next.space?.artifact_updated_at, next.space?.data_updated_at, next.space?.brief_updated_at].join('|');
      if (lastSignature && lastSignature !== sig) {
        doc = next;
        frame.src = renderUrl();
      }
      lastSignature = sig;
    } catch {
      // transient: the next tick retries
    }
    if (active) refreshTimer = later(refresh, 30000);
  }
  lastSignature = [space.artifact_updated_at, space.data_updated_at, space.brief_updated_at].join('|');
  refreshTimer = later(refresh, 30000);

  return {
    unmount() {
      active = false;
      for (const t of timers) clearTimeout(t);
      window.removeEventListener('message', onMessage);
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onDocKey);
      root.remove();
    },
  };
}
