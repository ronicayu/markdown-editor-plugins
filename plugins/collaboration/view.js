// Entire collaboration experience: anchoring, sidebar, threads, metadata, and
// draft mutations live in this plugin, not in the Markdown Editor host.
const START = '<!--mdview-collaboration:v1';
const END = '-->';
const $ = id => document.getElementById(id);
let snapshot, data, region;
let selection = api.context.selection;
let activeId = null;
let writing = false;
let loadSequence = 0;
let refreshTimer;
const replyDrafts = new Map();
const editDrafts = new Map();
let deletingThreadId = null;

function decode(text) {
  const start = text.lastIndexOf(START);
  if (start < 0) return { data: { version: 1, threads: [] }, region: null };
  const end = text.indexOf(END, start + START.length);
  if (end < 0 || text.slice(end + END.length).trim()) throw new Error('Collaboration metadata is incomplete or not at the end of the document. Resolve it in Source before adding comments.');
  const value = JSON.parse(text.slice(start + START.length, end));
  const ids = new Set();
  if (value.version !== 1 || !Array.isArray(value.threads) || value.threads.length > 500 || value.threads.some(t => {
    if (!t || typeof t.id !== 'string' || !t.id || t.id.length > 100 || ids.has(t.id) || typeof t.anchor?.quote !== 'string' || !t.anchor.quote.trim() || t.anchor.quote.length > 10000 || typeof t.resolved !== 'boolean' || !Array.isArray(t.messages) || !t.messages.length || t.messages.some(m => typeof m.text !== 'string' || typeof m.createdAt !== 'string')) return true;
    ids.add(t.id); return false;
  })) throw new Error('Invalid collaboration metadata. It has not been modified.');
  return { data: value, region: { from: start, to: end + END.length } };
}
function showError(error) { $('error').hidden = !error; $('error').textContent = error ? String(error) : ''; }
function element(tag, value, className) { const el = document.createElement(tag); if (value !== undefined) el.textContent = value; if (className) el.className = className; return el; }
function quoteLocation(anchor) {
  const body = snapshot.text.slice(0, region?.from ?? snapshot.text.length);
  const contextMatches = at => (!anchor.prefix || body.slice(Math.max(0, at - anchor.prefix.length), at) === anchor.prefix) && (!anchor.suffix || body.slice(at + anchor.quote.length, at + anchor.quote.length + anchor.suffix.length) === anchor.suffix);
  if (Number.isInteger(anchor.from) && body.slice(anchor.from, anchor.to) === anchor.quote && contextMatches(anchor.from)) return anchor.from;
  const matches = [], all = [];
  for (let at = body.indexOf(anchor.quote); at >= 0; at = body.indexOf(anchor.quote, at + 1)) { all.push(at); if (contextMatches(at)) matches.push(at); }
  return matches.length === 1 ? matches[0] : all.length === 1 ? all[0] : null;
}
async function decorate() {
  if (!snapshot || !data) return;
  await api.documents.setDecorations(snapshot.revision, data.threads.filter(t => !t.resolved).map(thread => {
    const from = quoteLocation(thread.anchor);
    return { id: thread.id, label: `Comment: ${thread.anchor.quote}`.slice(0, 200), quote: thread.anchor.quote, from, to: from === null ? null : from + thread.anchor.quote.length, active: thread.id === activeId };
  }));
}
function selectThread(id, reveal = false) {
  if (writing) return;
  activeId = id; selection = null; $('notice').hidden = true;
  render();
  void decorate().then(async () => { if (reveal) await api.documents.revealDecoration(id); }).catch(showError);
  document.querySelectorAll('article').forEach(card => { if (card.dataset.threadId === id) card.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); });
}
function render() {
  const focused = document.activeElement;
  const restore = focused instanceof HTMLTextAreaElement && focused.closest('article') ? { id: focused.closest('article').dataset.threadId, from: focused.selectionStart, to: focused.selectionEnd } : null;
  const openCount = data.threads.filter(t => !t.resolved).length;
  $('status').textContent = `${openCount} open · ${data.threads.length - openCount} resolved. Changes are in the document draft; save to keep them.`;
  $('compose').hidden = !selection?.text;
  $('quote').textContent = selection?.text ?? '';
  const filter = $('filter').value;
  const visible = data.threads.filter(t => filter === 'all' || (filter === 'resolved' ? t.resolved : !t.resolved));
  $('empty').hidden = !!visible.length || !!selection?.text;
  $('threads').replaceChildren();
  for (const thread of visible) {
    const card = element('article', undefined, `card${thread.id === activeId ? ' active' : ''}`);
    card.dataset.threadId = thread.id; card.tabIndex = 0;
    card.addEventListener('click', event => { if (!event.target.closest('button,textarea,input,select') && !window.getSelection()?.toString() && activeId !== thread.id) selectThread(thread.id, !thread.resolved); });
    card.addEventListener('keydown', event => { if (event.target === card && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); selectThread(thread.id, !thread.resolved); } });
    const heading = element('div', undefined, 'card-head');
    heading.append(element('span', 'Y', 'avatar'));
    const person = element('div', undefined, 'person'); person.append(element('strong', thread.messages[0].author || 'You'), element('h2', thread.resolved ? 'Resolved comment' : 'Open comment'));
    const toggle = element('button', thread.resolved ? 'Reopen' : '✓'); toggle.type = 'button'; toggle.setAttribute('aria-label', thread.resolved ? 'Reopen' : 'Resolve'); toggle.title = thread.resolved ? 'Reopen comment' : 'Resolve comment';
    toggle.addEventListener('click', () => { void change(next => { next.threads.find(t => t.id === thread.id).resolved = !thread.resolved; }).then(changed => {
      if (!changed) return;
      if (thread.resolved) { $('filter').value = 'open'; activeId = thread.id; render(); void decorate().catch(showError); }
      else $('notice').hidden = false;
    }); });
    const deleteThread = element('button', deletingThreadId === thread.id ? 'Confirm delete' : 'Delete', 'thread-delete'); deleteThread.type = 'button'; deleteThread.setAttribute('aria-label', deletingThreadId === thread.id ? `Confirm delete comment thread ${thread.id}` : `Delete comment thread ${thread.id}`); deleteThread.title = 'Delete comment thread';
    deleteThread.addEventListener('click', () => {
      if (deletingThreadId !== thread.id) { deletingThreadId = thread.id; render(); return; }
      void change(next => { next.threads = next.threads.filter(t => t.id !== thread.id); }).then(changed => { if (changed) { deletingThreadId = null; if (activeId === thread.id) activeId = null; } });
    });
    heading.append(person, toggle, deleteThread); card.append(heading);
    const anchor = element('button', undefined, 'anchor'); anchor.type = 'button'; anchor.setAttribute('aria-label', 'Go to quoted text'); anchor.append(element('blockquote', thread.anchor.quote));
    anchor.addEventListener('click', () => selectThread(thread.id, !thread.resolved)); card.append(anchor);
    if (quoteLocation(thread.anchor) === null) card.append(element('small', 'Source location unavailable. This thread retains the original quoted text.'));
    for (let messageIndex = 0; messageIndex < thread.messages.length; messageIndex++) {
      const message = thread.messages[messageIndex];
      const body = element('div', undefined, 'message');
      if (message !== thread.messages[0]) body.append(element('strong', message.author || 'You'));
      const editKey = `${thread.id}:${messageIndex}`;
      if (editDrafts.has(editKey)) {
        const form = element('form', undefined, 'message-edit');
        const input = element('textarea'); input.required = true; input.maxLength = 10000; input.setAttribute('aria-label', 'Edit comment'); input.value = editDrafts.get(editKey); input.addEventListener('input', () => editDrafts.set(editKey, input.value));
        const actions = element('div', undefined, 'actions');
        const cancel = element('button', 'Cancel'); cancel.type = 'button'; cancel.addEventListener('click', () => { editDrafts.delete(editKey); render(); });
        const save = element('button', 'Save', 'primary'); save.type = 'submit';
        actions.append(cancel, save); form.append(input, actions);
        form.addEventListener('submit', event => { event.preventDefault(); const text = input.value.trim(); if (!text) return; void change(next => { const live = next.threads.find(t => t.id === thread.id); live.messages[messageIndex].text = text; live.messages[messageIndex].editedAt = new Date().toISOString(); }).then(changed => { if (changed) editDrafts.delete(editKey); }); });
        body.append(form);
      } else {
        body.append(element('p', message.text, 'message-text'));
        if (message.editedAt) body.append(element('small', `Edited ${new Date(message.editedAt).toLocaleString()}`));
        const tools = element('div', undefined, 'message-tools');
        const edit = element('button', 'Edit'); edit.type = 'button'; edit.setAttribute('aria-label', `Edit comment ${messageIndex + 1}`); edit.addEventListener('click', () => { editDrafts.set(editKey, message.text); render(); document.querySelector('form.message-edit textarea')?.focus(); });
        const remove = element('button', 'Delete'); remove.type = 'button'; remove.setAttribute('aria-label', `Delete comment ${messageIndex + 1}`); remove.addEventListener('click', () => { void change(next => { const live = next.threads.find(t => t.id === thread.id); live.messages.splice(messageIndex, 1); if (!live.messages.length) next.threads = next.threads.filter(t => t.id !== thread.id); }).then(changed => { if (changed && activeId === thread.id) activeId = null; }); });
        tools.append(edit, remove); body.append(tools);
      }
      const time = element('small', new Date(message.createdAt).toLocaleString()); time.title = message.createdAt; body.append(time); card.append(body);
    }
    if (thread.id === activeId && !thread.resolved) {
      const form = element('form', undefined, 'reply');
      const label = element('label', 'Reply'); const input = element('textarea'); input.required = true; input.maxLength = 10000; input.placeholder = 'Reply…'; input.setAttribute('aria-label', 'Reply'); input.value = replyDrafts.get(thread.id) ?? ''; input.addEventListener('input', () => replyDrafts.set(thread.id, input.value)); label.append(input);
      const actions = element('div', undefined, 'actions'), submit = element('button', 'Add reply', 'primary'); submit.type = 'submit'; actions.append(submit); form.append(label, actions);
      form.addEventListener('submit', event => { event.preventDefault(); const text = input.value.trim(); if (text) void change(next => { next.threads.find(t => t.id === thread.id).messages.push({ text, author: 'You', createdAt: new Date().toISOString() }); }).then(changed => {
        if (changed) { replyDrafts.delete(thread.id); document.querySelectorAll('article').forEach(card => { if (card.dataset.threadId === thread.id && card.querySelector('textarea')) card.querySelector('textarea').value = ''; }); }
      }); });
      card.append(form);
    } else if (!thread.resolved) {
      const reply = element('button', 'Reply…'); reply.type = 'button'; reply.addEventListener('click', () => { selectThread(thread.id); document.querySelector('article.active textarea')?.focus(); }); card.append(reply);
    }
    $('threads').append(card);
  }
  if (restore) document.querySelectorAll('article').forEach(card => {
    const input = card.querySelector('textarea');
    if (card.dataset.threadId === restore.id && input) { input.focus(); input.setSelectionRange(restore.from, restore.to); }
  });
}
async function load() {
  const sequence = ++loadSequence;
  const fresh = await api.documents.snapshot();
  if (sequence !== loadSequence) return;
  if (snapshot && snapshot.path !== fresh.path) { selection = null; activeId = null; replyDrafts.clear(); $('comment').value = ''; }
  const decoded = decode(fresh.text);
  snapshot = fresh; ({ data, region } = decoded);
  render(); await decorate();
}
async function change(mutator) {
  if (writing || !snapshot) return false;
  writing = true; showError(null); clearTimeout(refreshTimer); ++loadSequence;
  document.querySelectorAll('button').forEach(button => { button.disabled = true; });
  try {
    const next = structuredClone(data); mutator(next);
    // One compact line keeps the hidden block from dominating Source view.
    const json = JSON.stringify(next).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
    const metadata = START + ' ' + json + ' ' + END;
    const from = region?.from ?? snapshot.text.length, to = region?.to ?? from;
    const insert = region ? metadata : (snapshot.text.endsWith('\n\n') ? '' : '\n\n') + metadata + '\n';
    await api.documents.applyEdits(snapshot.revision, [{ from, to, insert }]);
    selection = null; $('comment').value = '';
    await load(); return true;
  } catch (error) { showError(error); return false; }
  finally { writing = false; document.querySelectorAll('button').forEach(button => { button.disabled = false; }); }
}
$('comment-form').addEventListener('submit', event => {
  event.preventDefault(); const message = $('comment').value.trim();
  if (!selection?.text || !message) return;
  void change(next => {
    if (selection.path !== snapshot.path) throw new Error('Selection belongs to another document. Select text again.');
    const body = snapshot.text.slice(0, region?.from ?? snapshot.text.length);
    const from = quoteLocation({ quote: selection.text, from: selection.from, to: selection.to });
    const id = crypto.randomUUID(); activeId = id; $('filter').value = 'open';
    next.threads.push({ id, resolved: false, anchor: { quote: selection.text, from, to: from === null ? null : from + selection.text.length,
      prefix: from === null ? '' : body.slice(Math.max(0, from - 32), from), suffix: from === null ? '' : body.slice(from + selection.text.length, from + selection.text.length + 32) },
      messages: [{ text: message, author: 'You', createdAt: new Date().toISOString() }] });
  });
});
$('cancel-comment').addEventListener('click', () => { selection = null; $('comment').value = ''; render(); });
$('filter').addEventListener('change', render);
$('show-resolved').addEventListener('click', () => { $('filter').value = 'resolved'; $('notice').hidden = true; render(); });
$('refresh').addEventListener('click', () => { if (!writing) void load().then(() => showError(null)).catch(showError); });
api.onSelection(value => {
  selection = value; activeId = null; showError(null);
  void load().then(() => { $('comment').focus(); }).catch(showError);
});
api.documents.onDidActivateDecoration(({ id }) => { $('filter').value = 'open'; selectThread(id); });
api.documents.onDidChange(({ path }) => {
  if (writing) return;
  clearTimeout(refreshTimer);
  if (!path) { $('status').textContent = 'Loading document…'; return; }
  refreshTimer = setTimeout(() => { void load().then(() => showError(null)).catch(showError); }, 100);
});
await load();
if (selection?.text) $('comment').focus();
