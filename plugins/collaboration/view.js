// Markdown Collaboration plugin. Storage follows markdown-collab-plugin:
// paired anchor markers in the prose plus a trailing threads block.
const START = '<!--mc:threads:begin-->'; const END = '<!--mc:threads:end-->'; const LEGACY = '<!--mdview-collaboration:v1';
const $ = id => document.getElementById(id);
let snapshot, data, region, legacyRegion;
let selection = api.context.selection;
let activeId = null, writing = false, loadSequence = 0, refreshTimer;
const replyDrafts = new Map(), editDrafts = new Map(); let deletingThreadId = null;

function b36Id() { const bytes = new Uint32Array(2); crypto.getRandomValues(bytes); return [...bytes].map(n => n.toString(36).slice(-5)).join('').replace(/[^a-z0-9]/g, '').slice(0, 8) || 'comment'; }
function element(tag, value, className) { const el = document.createElement(tag); if (value !== undefined) el.textContent = value; if (className) el.className = className; return el; }
function showError(error) { $('error').hidden = !error; $('error').textContent = error ? String(error) : ''; }
function anchorPair(id, text) { return `<!--mc:a:${id}-->${text}<!--mc:/a:${id}-->`; }
function markerLocation(text, id) {
  const open = `<!--mc:a:${id}-->`, close = `<!--mc:/a:${id}-->`;
  const a = text.indexOf(open); if (a < 0) return null;
  const from = a + open.length, b = text.indexOf(close, from); if (b < 0) return null;
  return { from, to: b, quote: text.slice(from, b) };
}
function decode(text) {
  const begin = text.lastIndexOf(START); legacyRegion = null;
  if (begin >= 0) {
    const endMarker = text.indexOf(END, begin + START.length); if (endMarker < 0 || text.slice(endMarker + END.length).trim()) throw new Error('Collaboration metadata is incomplete or not at the end of the document. Resolve it in Source.');
    const regionFrom = begin, regionTo = endMarker + END.length;
    const inner = text.slice(begin + START.length, endMarker);
    const threads = [];
    for (const line of inner.split(/\r?\n/).map(s => s.trim()).filter(Boolean)) {
      if (!line.startsWith('<!--mc:t ') || !line.endsWith('-->')) throw new Error('Invalid collaboration thread metadata.');
      let thread; try { thread = JSON.parse(line.slice('<!--mc:t '.length, -3)); } catch { throw new Error('Invalid collaboration thread JSON.'); }
      if (!thread || typeof thread.id !== 'string' || !thread.id || thread.id.length > 12 || (thread.status !== 'open' && thread.status !== 'resolved') || typeof thread.quote !== 'string' || !Array.isArray(thread.comments)) throw new Error('Invalid collaboration thread metadata.');
      const comments = [];
      for (const comment of thread.comments) {
        if (!comment || typeof comment.id !== 'string' || typeof comment.author !== 'string' || typeof comment.ts !== 'string' || typeof comment.body !== 'string' || comment.deleted === true) continue;
        comments.push({ id: comment.id, text: comment.body, author: comment.author, createdAt: comment.ts, editedAt: comment.editedTs });
      }
      threads.push({ id: thread.id, resolved: thread.status === 'resolved', anchor: { id: thread.id, quote: thread.quote, from: null, to: null, prefix: '', suffix: '' }, messages: comments });
    }
    for (const thread of threads) { const loc = markerLocation(text, thread.id); if (loc) { thread.anchor.from = loc.from; thread.anchor.to = loc.to; thread.anchor.quote = loc.quote; } }
    region = { from: regionFrom, to: regionTo }; return { data: { version: 1, threads }, region };
  }
  const start = text.lastIndexOf(LEGACY);
  if (start >= 0) {
    const end = text.indexOf('-->', start + LEGACY.length); if (end < 0 || text.slice(end + 3).trim()) throw new Error('Legacy collaboration metadata is incomplete or not at the end of the document.');
    let value; try { value = JSON.parse(text.slice(start + LEGACY.length, end)); } catch { throw new Error('Invalid legacy collaboration metadata.'); }
    if (value.version !== 1 || !Array.isArray(value.threads)) throw new Error('Invalid legacy collaboration metadata.');
    legacyRegion = { from: start, to: end + 3 };
    const threads = value.threads.map(t => ({ id: t.id, resolved: !!t.resolved, anchor: t.anchor, messages: (t.messages || []).map(m => ({ text: m.text, author: m.author || 'You', createdAt: m.createdAt })) }));
    region = null; return { data: { version: 1, threads }, region: null };
  }
  region = null; return { data: { version: 1, threads: [] }, region: null };
}
function quoteLocation(anchor) {
  if (!snapshot) return null;
  if (anchor.id) { const loc = markerLocation(snapshot.text, anchor.id); return loc ? loc.from : null; }
  const body = snapshot.text.slice(0, legacyRegion?.from ?? region?.from ?? snapshot.text.length);
  if (Number.isInteger(anchor.from) && body.slice(anchor.from, anchor.to) === anchor.quote) return anchor.from;
  const matches = []; for (let at = body.indexOf(anchor.quote); at >= 0; at = body.indexOf(anchor.quote, at + 1)) matches.push(at);
  return matches.length === 1 ? matches[0] : null;
}
async function decorate() {
  if (!snapshot || !data) return;
  await api.documents.setDecorations(snapshot.revision, data.threads.map(thread => {
    const from = quoteLocation(thread.anchor); const quote = thread.anchor.quote;
    return { id: thread.id, label: `Comment: ${quote}`.slice(0, 200), quote, from, to: from === null ? null : from + quote.length, active: thread.id === activeId };
  }).filter(item => item.from !== null));
}
function selectThread(id, reveal = false) {
  if (writing) return;
  activeId = id; selection = null; $('notice').hidden = true; render();
  void decorate().then(async () => { if (reveal) await api.documents.revealDecoration(id); }).catch(showError);
}
function encodeJson(next) {
  const lines = next.threads.map(thread => {
    const comments = thread.messages.map((message, i) => {
      const comment = { id: `c${i + 1}`, author: message.author || 'You', ts: message.createdAt || new Date().toISOString(), body: message.text };
      if (message.editedAt) comment.editedTs = message.editedAt;
      return comment;
    });
    return `<!--mc:t ${JSON.stringify({ id: thread.id, quote: thread.anchor.quote, status: thread.resolved ? 'resolved' : 'open', comments }).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')}-->`;
  });
  return `<!--mc:threads:begin-->${lines.length ? '\n' + lines.join('\n') + '\n' : '\n'}<!--mc:threads:end-->`;
}
function newlineOf(text) { return text.includes('\r\n') ? '\r\n' : '\n'; }
function trimTrailingBreaks(text) { return text.replace(/(?:\r\n|\n|\r)+$/, ''); }
function encode(text, next) {
  let base = text;
  if (legacyRegion) {
    base = trimTrailingBreaks(text.slice(0, legacyRegion.from)) + text.slice(legacyRegion.to);
    const inserts = [];
    for (const thread of next.threads) {
      if (markerLocation(base, thread.id)) continue;
      const quote = thread.anchor.quote;
      const matches = []; for (let at = base.indexOf(quote); at >= 0; at = base.indexOf(quote, at + 1)) matches.push(at);
      if (matches.length === 1) inserts.push({ from: matches[0], to: matches[0] + quote.length, id: thread.id, quote });
    }
    for (const ins of inserts.sort((a, b) => b.from - a.from)) base = base.slice(0, ins.from) + anchorPair(ins.id, ins.quote) + base.slice(ins.to);
  } else {
    const begin = base.lastIndexOf(START); if (begin >= 0) { const end = base.indexOf(END, begin); if (end >= 0) base = trimTrailingBreaks(base.slice(0, begin)); }
  }
  const block = encodeJson(next).split('\n').join(newlineOf(text));
  const nl = newlineOf(text);
  return trimTrailingBreaks(base) + nl + nl + block + nl;
}
function render() {
  const focused = document.activeElement;
  const restore = focused instanceof HTMLTextAreaElement && focused.closest('article') ? { id: focused.closest('article').dataset.threadId, from: focused.selectionStart, to: focused.selectionEnd } : null;
  const openCount = data.threads.filter(t => !t.resolved).length;
  $('status').textContent = `${openCount} open · ${data.threads.length - openCount} resolved. Changes are in the document draft; save to keep them.`;
  $('compose').hidden = !selection?.text; $('quote').textContent = selection?.text ?? '';
  const filter = $('filter').value; const visible = data.threads.filter(t => filter === 'all' || (filter === 'resolved' ? t.resolved : !t.resolved));
  $('empty').hidden = !!visible.length || !!selection?.text; $('threads').replaceChildren();
  for (const thread of visible) {
    const card = element('article', undefined, `card${thread.id === activeId ? ' active' : ''}`); card.dataset.threadId = thread.id; card.tabIndex = 0;
    card.addEventListener('click', event => { if (!event.target.closest('button,textarea,input,select') && !window.getSelection()?.toString() && activeId !== thread.id) selectThread(thread.id, !thread.resolved); });
    const heading = element('div', undefined, 'card-head'); heading.append(element('span', 'Y', 'avatar'));
    const person = element('div', undefined, 'person'); person.append(element('strong', thread.messages[0]?.author || 'You'), element('h2', thread.resolved ? 'Resolved comment' : 'Open comment'));
    const toggle = element('button', thread.resolved ? 'Reopen' : '✓'); toggle.type = 'button'; toggle.setAttribute('aria-label', thread.resolved ? 'Reopen' : 'Resolve'); toggle.title = thread.resolved ? 'Reopen comment' : 'Resolve comment';
    toggle.addEventListener('click', () => {
      thread.resolved = !thread.resolved;
      if (thread.resolved) $('notice').hidden = false; else { $('filter').value = 'open'; activeId = thread.id; }
      render(); void change(next => { next.threads.find(t => t.id === thread.id).resolved = thread.resolved; }).then(changed => { if (!changed) void load().catch(showError); else void decorate().catch(showError); });
    });
    const deleteThread = element('button', deletingThreadId === thread.id ? 'Confirm delete' : 'Delete', 'thread-delete'); deleteThread.type = 'button';
    deleteThread.setAttribute('aria-label', deletingThreadId === thread.id ? `Confirm delete comment thread ${thread.id}` : `Delete comment thread ${thread.id}`);
    deleteThread.addEventListener('click', () => {
      if (deletingThreadId !== thread.id) { deletingThreadId = thread.id; render(); return; }
      void change(next => { next.threads = next.threads.filter(t => t.id !== thread.id); }, text => removeAnchorPair(text, thread.id)).then(changed => { if (changed) deletingThreadId = null; });
    }); heading.append(person, toggle, deleteThread); card.append(heading);
    const anchor = element('button', undefined, 'anchor'); anchor.type = 'button'; anchor.setAttribute('aria-label', 'Go to quoted text'); anchor.append(element('blockquote', thread.anchor.quote)); anchor.addEventListener('click', () => selectThread(thread.id, !thread.resolved)); card.append(anchor);
    if (quoteLocation(thread.anchor) === null) card.append(element('small', 'Source location unavailable. This thread retains the original quoted text.'));
    for (let i = 0; i < thread.messages.length; i++) {
      const message = thread.messages[i], body = element('div', undefined, 'message'), key = `${thread.id}:${i}`;
      if (i) body.append(element('strong', message.author || 'You'));
      if (editDrafts.has(key)) {
        const form = element('form', undefined, 'message-edit'), input = element('textarea'); input.required = true; input.maxLength = 10000; input.setAttribute('aria-label', 'Edit comment'); input.value = editDrafts.get(key); input.addEventListener('input', () => editDrafts.set(key, input.value));
        const actions = element('div', undefined, 'actions'), cancel = element('button', 'Cancel'), save = element('button', 'Save', 'primary'); cancel.type = 'button'; save.type = 'submit'; cancel.addEventListener('click', () => { editDrafts.delete(key); render(); }); actions.append(cancel, save); form.append(input, actions);
        form.addEventListener('submit', event => { event.preventDefault(); const text = input.value.trim(); if (!text) return;
          message.text = text; message.editedAt = new Date().toISOString(); editDrafts.delete(key); render();
          void change(next => { const live = next.threads.find(t => t.id === thread.id); live.messages[i].text = text; live.messages[i].editedAt = message.editedAt; }).then(changed => { if (!changed) void load().catch(showError); }); }); body.append(form);
      } else {
        body.append(element('p', message.text, 'message-text')); if (message.editedAt) body.append(element('small', `Edited ${new Date(message.editedAt).toLocaleString()}`));
        const tools = element('div', undefined, 'message-tools'), edit = element('button', 'Edit'), remove = element('button', 'Delete'); edit.type = remove.type = 'button'; edit.setAttribute('aria-label', `Edit comment ${i + 1}`); remove.setAttribute('aria-label', `Delete comment ${i + 1}`);
        edit.addEventListener('click', () => { editDrafts.set(key, message.text); render(); document.querySelector('form.message-edit textarea')?.focus(); });
        remove.addEventListener('click', () => {
          const last = thread.messages.length === 1;
          thread.messages.splice(i, 1); if (last) data.threads = data.threads.filter(t => t.id !== thread.id);
          if (last && activeId === thread.id) activeId = null;
          render();
          void change(next => { const live = next.threads.find(t => t.id === thread.id); if (live) live.messages.splice(i, 1); if (!live?.messages.length) next.threads = next.threads.filter(t => t.id !== thread.id); }, text => last ? removeAnchorPair(text, thread.id) : text);
        }); tools.append(edit, remove); body.append(tools);
      }
      const time = element('small', new Date(message.createdAt).toLocaleString()); time.title = message.createdAt; body.append(time); card.append(body);
    }
    if (thread.id === activeId && !thread.resolved) {
      const form = element('form', undefined, 'reply'), label = element('label', 'Reply'), input = element('textarea'); input.required = true; input.maxLength = 10000; input.placeholder = 'Reply…'; input.setAttribute('aria-label', 'Reply'); input.value = replyDrafts.get(thread.id) ?? ''; input.addEventListener('input', () => replyDrafts.set(thread.id, input.value)); label.append(input);
      const actions = element('div', undefined, 'actions'), submit = element('button', 'Add reply', 'primary'); submit.type = 'submit'; actions.append(submit); form.append(label, actions);
      form.addEventListener('submit', event => { event.preventDefault(); const text = input.value.trim(); if (text) void change(next => { next.threads.find(t => t.id === thread.id).messages.push({ text, author: 'You', createdAt: new Date().toISOString() }); }).then(changed => { if (changed) replyDrafts.delete(thread.id); }); }); card.append(form);
    } else if (!thread.resolved) { const reply = element('button', 'Reply…'); reply.type = 'button'; reply.addEventListener('click', () => { selectThread(thread.id); document.querySelector('article.active textarea')?.focus(); }); card.append(reply); }
    $('threads').append(card);
  }
  if (restore) document.querySelectorAll('article').forEach(card => { const input = card.querySelector('textarea'); if (card.dataset.threadId === restore.id && input) { input.focus(); input.setSelectionRange(restore.from, restore.to); } });
}
function removeAnchorPair(text, id) {
  const open = `<!--mc:a:${id}-->`, close = `<!--mc:/a:${id}-->`, a = text.indexOf(open), b = a < 0 ? -1 : text.indexOf(close, a + open.length);
  if (a < 0 || b < 0) return text;
  return text.slice(0, a) + text.slice(a + open.length, b) + text.slice(b + close.length);
}
async function load() {
  const sequence = ++loadSequence; const fresh = await api.documents.snapshot(); if (sequence !== loadSequence) return;
  if (snapshot && snapshot.path !== fresh.path) { selection = null; activeId = null; replyDrafts.clear(); editDrafts.clear(); $('comment').value = ''; }
  snapshot = fresh; const decoded = decode(fresh.text); data = decoded.data; region = decoded.region; render(); await decorate();
}
async function change(mutator, textMutator) {
  if (writing || !snapshot) return false;
  writing = true; showError(null); clearTimeout(refreshTimer); ++loadSequence; document.querySelectorAll('button').forEach(button => button.disabled = true);
  try {
    const next = structuredClone(data); mutator(next);
    let nextText = encode(snapshot.text, next);
    if (textMutator) nextText = encode(textMutator(snapshot.text, next), next);
    await api.documents.applyEdits(snapshot.revision, [{ from: 0, to: snapshot.text.length, insert: nextText }]);
    selection = null; $('comment').value = ''; await load(); return true;
  } catch (error) { showError(error); return false; }
  finally { writing = false; document.querySelectorAll('button').forEach(button => button.disabled = false); }
}
$('comment-form').addEventListener('submit', event => {
  event.preventDefault(); const message = $('comment').value.trim(); if (!selection?.text || !message) return;
  const id = b36Id(); const quote = selection.text;
  void change(next => {
    if (selection.path !== snapshot.path) throw new Error('Selection belongs to another document. Select text again.');
    const body = snapshot.text.slice(0, region?.from ?? snapshot.text.length);
    const from = quoteLocation({ quote, from: selection.from, to: selection.to });
    activeId = id; $('filter').value = 'open';
    next.threads.push({ id, resolved: false, anchor: { id, quote, from, to: from === null ? null : from + quote.length, prefix: '', suffix: '' }, messages: [{ text: message, author: 'You', createdAt: new Date().toISOString() }] });
  }, text => {
    let base = text;
    if (legacyRegion) base = trimTrailingBreaks(base.slice(0, legacyRegion.from)) + base.slice(legacyRegion.to);
    else if (region) base = trimTrailingBreaks(base.slice(0, region.from)) + base.slice(region.to);
    const body = base;
    let from = null;
    if (Number.isInteger(selection.from) && body.slice(selection.from, selection.to) === quote) from = selection.from;
    else { const matches = []; for (let at = body.indexOf(quote); at >= 0; at = body.indexOf(quote, at + 1)) matches.push(at); if (matches.length === 1) from = matches[0]; }
    if (from === null) throw new Error('The selected text could not be anchored uniquely.');
    return base.slice(0, from) + anchorPair(id, quote) + base.slice(from + quote.length);
  });
});
$('cancel-comment').addEventListener('click', () => { selection = null; $('comment').value = ''; render(); });
$('filter').addEventListener('change', render); $('show-resolved').addEventListener('click', () => { $('filter').value = 'resolved'; $('notice').hidden = true; render(); });
$('refresh').addEventListener('click', () => { if (!writing) void load().then(() => showError(null)).catch(showError); });
api.onSelection(value => { selection = value; activeId = null; showError(null); void load().then(() => $('comment').focus()).catch(showError); });
api.documents.onDidActivateDecoration(({ id }) => { $('filter').value = 'open'; selectThread(id); });
api.documents.onDidChange(({ path }) => { if (writing) return; clearTimeout(refreshTimer); if (!path) { $('status').textContent = 'Loading document…'; return; } refreshTimer = setTimeout(() => void load().catch(showError), 100); });
await load(); if (selection?.text) $('comment').focus();
