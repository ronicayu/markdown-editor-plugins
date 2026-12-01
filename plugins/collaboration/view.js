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
// ---- Anchoring: map a rendered (Read/Visual Edit) selection to Markdown source ----
const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;
const ATOMS = /<!--[\s\S]*?-->|<\/?[A-Za-z][\w:-]*(?:\s[^<>]*)?\/?>|&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);/gi;
const isWord = ch => /[\p{L}\p{N}]/u.test(ch);
const charAt = (text, at) => String.fromCodePoint(text.codePointAt(at));
function stripMarkers(text) { return text.replace(/<!--mc:\/?a:[a-z0-9]{1,12}-->/g, ''); }
function fencedBlocks(text) {
  const ranges = []; let open = null, at = 0;
  for (const line of text.split('\n')) {
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (!open) { if (fence) open = { from: at, mark: fence[1] }; }
    else if (fence && fence[1][0] === open.mark[0] && fence[1].length >= open.mark.length && !line.slice(fence[0].length).trim()) { ranges.push([open.from, at + line.length]); open = null; }
    at += line.length + 1;
  }
  if (open) ranges.push([open.from, text.length]);
  return ranges;
}
function codeSpans(text, fences) {
  const spans = [], re = /(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g;
  for (let m; (m = re.exec(text));) if (!fences.some(([a, b]) => m.index >= a && m.index < b)) spans.push([m.index, m.index + m[0].length]);
  return spans;
}
// Source characters that never appear as rendered text.
function hiddenMask(text, fences, spans) {
  const mask = new Uint8Array(text.length), hide = (a, b) => mask.fill(1, a, b);
  const each = (re, fn) => { re.lastIndex = 0; for (let m; (m = re.exec(text));) { fn(m.index, m.index + m[0].length); if (!m[0].length) re.lastIndex++; } };
  const fm = FRONTMATTER.exec(text); if (fm) hide(0, fm[0].length);
  each(ATOMS, hide);
  each(/!\[[^\]\n]*\]\((?:[^()\n]|\([^()\n]*\))*\)/g, hide);
  each(/\]\((?:[^()\n]|\([^()\n]*\))*\)/g, hide);
  each(/\]\[[^\]\n]*\]/g, hide);
  each(/^ {0,3}\[[^\]\n]+\]:[^\n]*$/gm, hide);
  each(/^[ \t]*(?:>[ \t]?)*[ \t]*\d{1,9}[.)](?=[ \t])/gm, hide);
  each(/^[ \t]*(?:>[ \t]?)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[[ xX]\]/gm, hide);
  // Code is shown literally, except the fence lines themselves.
  for (const [a, b] of [...fences, ...spans]) mask.fill(0, a, b);
  for (const [a, b] of fences) { const first = text.indexOf('\n', a); hide(a, first < 0 || first > b ? b : first); const last = text.lastIndexOf('\n', b - 1); if (last > a) hide(last, b); }
  return mask;
}
function wordKey(text) { let key = ''; for (const ch of text) if (isWord(ch)) key += ch.toLowerCase(); return key; }
function project(text, mask) {
  let key = ''; const pos = [];
  for (let i = 0; i < text.length;) { const ch = charAt(text, i); if (!mask[i] && isWord(ch)) { const low = ch.toLowerCase(); key += low; for (let k = 0; k < low.length; k++) pos.push(i); } i += ch.length; }
  return { key, pos };
}
function locateRendered(text, { key, pos }, want) {
  const hits = []; for (let at = key.indexOf(want); at >= 0; at = key.indexOf(want, at + 1)) hits.push(at);
  return hits.map(hit => { const last = pos[hit + want.length - 1]; return { from: pos[hit], to: last + charAt(text, last).length }; });
}
// Returns the source range to wrap, or throws a message the user can act on.
function anchorRange(body, sel) {
  const fences = fencedBlocks(body), spans = codeSpans(body, fences), quote = sel.text;
  let from, to;
  const want = wordKey(quote), projection = project(body, hiddenMask(body, fences, spans));
  const hinted = Number.isInteger(sel.from) && Number.isInteger(sel.to) && sel.from >= 0 && sel.from < sel.to && sel.to <= body.length;
  // The editor reports exact source offsets for Read view selections; they may span Markdown syntax.
  const visibleKey = (a, b) => projection.key.slice(projection.pos.findIndex(p => p >= a) >>> 0, (() => { let n = 0; for (const p of projection.pos) if (p < b) n++; return n; })());
  if (hinted && (body.slice(sel.from, sel.to) === quote || (want && visibleKey(sel.from, sel.to) === want))) { from = sel.from; to = sel.to; }
  else {
    if (!want) throw new Error('Select at least one word to comment on.');
    const hits = locateRendered(body, projection, want);
    if (!hits.length) throw new Error('The selected text could not be found in the Markdown source. Try selecting it in Source view.');
    let hit = hits[0];
    if (hits.length > 1) {
      if (Number.isInteger(sel.occurrence) && sel.occurrences === hits.length) hit = hits[sel.occurrence];
      else if (hinted) hit = hits.reduce((best, h) => Math.abs(h.from - sel.from) < Math.abs(best.from - sel.from) ? h : best);
      else throw new Error(`The selected text appears ${hits.length} times in this document, and this version of Markdown Editor does not report which one you selected. Select it in Source view, or update Markdown Editor.`);
    }
    ({ from, to } = hit);
    const lead = /^[^\p{L}\p{N}]*/u.exec(quote.trimStart())[0], trail = /[^\p{L}\p{N}]*$/u.exec(quote.trimEnd())[0];
    if (lead && body.slice(from - lead.length, from) === lead) from -= lead.length;
    if (trail && body.slice(to, to + trail.length) === trail) to += trail.length;
  }
  while (from < to && /\s/.test(body[from])) from++;
  while (to > from && /\s/.test(body[to - 1])) to--;
  // Keep emphasis delimiters and link brackets balanced inside the markers.
  for (let changed = true; changed;) {
    changed = false;
    const inner = body.slice(from, to), before = /[*_~]+$/.exec(body.slice(Math.max(0, from - 3), from))?.[0], after = /^[*_~]+/.exec(body.slice(to, to + 3))?.[0];
    if (before && inner.includes(before)) { from -= before.length; changed = true; }
    if (after && inner.includes(after)) { to += after.length; changed = true; }
    const opens = (inner.match(/\[/g) || []).length, closes = (inner.match(/\]/g) || []).length;
    if (closes > opens && body[from - 1] === '[') { from -= body[from - 2] === '!' ? 2 : 1; changed = true; }
    if (opens > closes) { const m = /^[^\[\]\n]*\](?:\((?:[^()\n]|\([^()\n]*\))*\)|\[[^\]\n]*\])?/.exec(body.slice(to)); if (m) { to += m[0].length; changed = true; } }
  }
  // Never split a comment, tag, entity or inline code span.
  ATOMS.lastIndex = 0;
  for (let m; (m = ATOMS.exec(body));) { const a = m.index, b = a + m[0].length; if (from > a && from < b) from = a; if (to > a && to < b) to = b; }
  for (const [a, b] of spans) { if (from > a && from < b) from = a; if (to > a && to < b) to = b; }
  const fm = FRONTMATTER.exec(body);
  if (fm && from < fm[0].length) throw new Error('Comments cannot be attached to document front matter.');
  if (fences.some(([a, b]) => (from > a && from < b) || (to > a && to < b))) throw new Error('Comments cannot start or end inside a code block. Select the whole block or text outside it.');
  if (from >= to) throw new Error('Select at least one word to comment on.');
  return { from, to };
}
// Approximate rendered text of an anchored source range, used to paint highlights in Read view.
function displayText(source) {
  return stripMarkers(source).replace(/<!--[\s\S]*?-->/g, '').replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, '')
    .replace(/\[([^\]\n]*)\](?:\((?:[^()\n]|\([^()\n]*\))*\)|\[[^\]\n]*\])/g, '$1').replace(/<\/?[A-Za-z][\w:-]*(?:\s[^<>]*)?\/?>/g, '')
    .replace(/^[ \t]*(?:>[ \t]?)*[ \t]*(?:#{1,6}[ \t]+|(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?/gm, '')
    .replace(/\\([\\`*_{}\[\]()#+\-.!>~|])/g, '$1').replace(/`+/g, '')
    .replace(/(?<![\p{L}\p{N}])[*_~]+|[*_~]+(?![\p{L}\p{N}])/gu, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim();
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
      const messages = [];
      for (const comment of thread.comments) {
        if (!comment || typeof comment.id !== 'string' || typeof comment.author !== 'string' || typeof comment.ts !== 'string' || typeof comment.body !== 'string') throw new Error('Invalid collaboration comment metadata.');
        const { id, author, ts, body, editedTs, deleted, ...extra } = comment;
        messages.push({ id, author, text: body, createdAt: ts, editedAt: editedTs, deleted: deleted === true, extra });
      }
      const { id, quote, status, comments, ...extra } = thread;
      threads.push({ id, resolved: status === 'resolved', anchor: { id, quote, from: null, to: null }, messages, extra });
    }
    for (const thread of threads) { const loc = markerLocation(text, thread.id); if (loc) { thread.anchor.from = loc.from; thread.anchor.to = loc.to; thread.anchor.quote = stripMarkers(loc.quote); } }
    region = { from: regionFrom, to: regionTo }; return { data: { version: 1, threads }, region };
  }
  const start = text.lastIndexOf(LEGACY);
  if (start >= 0) {
    const end = text.indexOf('-->', start + LEGACY.length); if (end < 0 || text.slice(end + 3).trim()) throw new Error('Legacy collaboration metadata is incomplete or not at the end of the document.');
    let value; try { value = JSON.parse(text.slice(start + LEGACY.length, end)); } catch { throw new Error('Invalid legacy collaboration metadata.'); }
    if (value.version !== 1 || !Array.isArray(value.threads)) throw new Error('Invalid legacy collaboration metadata.');
    legacyRegion = { from: start, to: end + 3 };
    const threads = value.threads.map(t => ({ id: t.id, resolved: !!t.resolved, anchor: t.anchor, extra: {}, messages: (t.messages || []).map((m, i) => ({ id: `c${i + 1}`, text: m.text, author: m.author || 'You', createdAt: m.createdAt, deleted: false, extra: {} })) }));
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
  await api.documents.setDecorations(snapshot.revision, data.threads.filter(t => !t.resolved).map(thread => {
    const loc = thread.anchor.id ? markerLocation(snapshot.text, thread.anchor.id) : null;
    const from = loc ? loc.from : quoteLocation(thread.anchor), to = loc ? loc.to : from === null ? null : from + thread.anchor.quote.length;
    const quote = (displayText(loc ? loc.quote : thread.anchor.quote) || stripMarkers(thread.anchor.quote).trim()).slice(0, 10000);
    return { id: thread.id, label: `Comment: ${quote}`.slice(0, 200), quote, from, to, active: thread.id === activeId };
  }).filter(item => item.from !== null && item.to > item.from && item.quote));
}
function selectThread(id, reveal = false) {
  if (writing) return;
  activeId = id; selection = null; $('notice').hidden = true; render();
  void decorate().then(async () => { if (reveal) await api.documents.revealDecoration(id); }).catch(showError);
}
function encodeJson(next) {
  const lines = next.threads.map(thread => {
    const comments = thread.messages.map(message => {
      const comment = { id: message.id, ...message.extra, author: message.author || 'You', ts: message.createdAt || new Date().toISOString(), body: message.text };
      if (message.editedAt) comment.editedTs = message.editedAt;
      if (message.deleted) comment.deleted = true;
      return comment;
    });
    return `<!--mc:t ${JSON.stringify({ id: thread.id, quote: thread.anchor.quote, status: thread.resolved ? 'resolved' : 'open', ...thread.extra, comments }).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')}-->`;
  });
  return `<!--mc:threads:begin-->${lines.length ? '\n' + lines.join('\n') + '\n' : '\n'}<!--mc:threads:end-->`;
}
function newlineOf(text) { return text.includes('\r\n') ? '\r\n' : '\n'; }
function trimTrailingBreaks(text) { return text.replace(/(?:\r\n|\n|\r)+$/, ''); }
// Document text without the trailing collaboration metadata block.
function stripMetadata(text) { const at = region ?? legacyRegion; return at ? trimTrailingBreaks(text.slice(0, at.from)) : text; }
// Older Markdown Editor metadata had no inline markers; add them where the quote still locates uniquely.
function addLegacyMarkers(body, next) {
  const ranges = [];
  for (const thread of next.threads) {
    if (!/^[a-z0-9]{1,12}$/.test(thread.id)) { const old = thread.id; do thread.id = b36Id(); while (body.includes(`mc:a:${thread.id}-->`) || next.threads.some(t => t !== thread && t.id === thread.id)); if (activeId === old) activeId = thread.id; }
    if (markerLocation(body, thread.id)) continue;
    try { ranges.push({ id: thread.id, ...anchorRange(body, { text: thread.anchor.quote, from: thread.anchor.from, to: thread.anchor.to }) }); } catch { /* stays unanchored */ }
  }
  let last = Infinity;
  for (const r of ranges.sort((a, b) => b.from - a.from)) { if (r.to > last) continue; body = body.slice(0, r.from) + anchorPair(r.id, body.slice(r.from, r.to)) + body.slice(r.to); last = r.from; }
  for (const thread of next.threads) { const loc = markerLocation(body, thread.id); if (loc) thread.anchor = { id: thread.id, quote: stripMarkers(loc.quote) }; else thread.anchor.id = thread.anchor.id ?? null; }
  return body;
}
function compose(body, next) {
  const nl = newlineOf(snapshot.text);
  if (!next.threads.length) return region || legacyRegion ? trimTrailingBreaks(body) + nl : body;
  return trimTrailingBreaks(body) + nl + nl + encodeJson(next).split('\n').join(nl) + nl;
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
    const person = element('div', undefined, 'person'); person.append(element('strong', thread.messages.find(m => !m.deleted)?.author || 'You'), element('h2', thread.resolved ? 'Resolved comment' : 'Open comment'));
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
    const anchor = element('button', undefined, 'anchor'); anchor.type = 'button'; anchor.setAttribute('aria-label', 'Go to quoted text'); anchor.append(element('blockquote', displayText(thread.anchor.quote) || thread.anchor.quote)); anchor.addEventListener('click', () => selectThread(thread.id, !thread.resolved)); card.append(anchor);
    if (quoteLocation(thread.anchor) === null) card.append(element('small', 'Source location unavailable. This thread retains the original quoted text.'));
    const shown = thread.messages.filter(m => !m.deleted);
    for (let i = 0; i < shown.length; i++) {
      const message = shown[i], body = element('div', undefined, 'message'), key = `${thread.id}:${message.id}`;
      if (i) body.append(element('strong', message.author || 'You'));
      if (editDrafts.has(key)) {
        const form = element('form', undefined, 'message-edit'), input = element('textarea'); input.required = true; input.maxLength = 10000; input.setAttribute('aria-label', 'Edit comment'); input.value = editDrafts.get(key); input.addEventListener('input', () => editDrafts.set(key, input.value));
        const actions = element('div', undefined, 'actions'), cancel = element('button', 'Cancel'), save = element('button', 'Save', 'primary'); cancel.type = 'button'; save.type = 'submit'; cancel.addEventListener('click', () => { editDrafts.delete(key); render(); }); actions.append(cancel, save); form.append(input, actions);
        form.addEventListener('submit', event => { event.preventDefault(); const text = input.value.trim(); if (!text) return;
          const editedAt = new Date().toISOString(); message.text = text; message.editedAt = editedAt; editDrafts.delete(key); render();
          void change(next => { const live = next.threads.find(t => t.id === thread.id)?.messages.find(m => m.id === message.id); if (!live) throw new Error('This comment no longer exists.'); live.text = text; live.editedAt = editedAt; }).then(changed => { if (!changed) void load().catch(showError); }); }); body.append(form);
      } else {
        body.append(element('p', message.text, 'message-text')); if (message.editedAt) body.append(element('small', `Edited ${new Date(message.editedAt).toLocaleString()}`));
        const tools = element('div', undefined, 'message-tools'), edit = element('button', 'Edit'), remove = element('button', 'Delete'); edit.type = remove.type = 'button'; edit.setAttribute('aria-label', `Edit comment ${i + 1}`); remove.setAttribute('aria-label', `Delete comment ${i + 1}`);
        edit.addEventListener('click', () => { editDrafts.set(key, message.text); render(); document.querySelector('form.message-edit textarea')?.focus(); });
        remove.addEventListener('click', () => {
          const last = shown.length === 1;
          if (last) { data.threads = data.threads.filter(t => t.id !== thread.id); if (activeId === thread.id) activeId = null; } else message.deleted = true;
          render();
          void change(next => {
            const live = next.threads.find(t => t.id === thread.id); if (!live) return;
            const target = live.messages.find(m => m.id === message.id); if (!target) return;
            // Keep a tombstone when a reply points at this comment, as Markdown Collab does.
            if (live.messages.some(m => m.extra?.parent === target.id)) { target.deleted = true; target.text = ''; } else live.messages.splice(live.messages.indexOf(target), 1);
            if (!live.messages.some(m => !m.deleted)) next.threads = next.threads.filter(t => t.id !== thread.id);
          }, body => last ? removeAnchorPair(body, thread.id) : body).then(changed => { if (!changed) void load().catch(showError); });
        }); tools.append(edit, remove); body.append(tools);
      }
      const time = element('small', new Date(message.createdAt).toLocaleString()); time.title = message.createdAt; body.append(time); card.append(body);
    }
    if (thread.id === activeId && !thread.resolved) {
      const form = element('form', undefined, 'reply'), label = element('label', 'Reply'), input = element('textarea'); input.required = true; input.maxLength = 10000; input.placeholder = 'Reply…'; input.setAttribute('aria-label', 'Reply'); input.value = replyDrafts.get(thread.id) ?? ''; input.addEventListener('input', () => replyDrafts.set(thread.id, input.value)); label.append(input);
      const actions = element('div', undefined, 'actions'), submit = element('button', 'Add reply', 'primary'); submit.type = 'submit'; actions.append(submit); form.append(label, actions);
      form.addEventListener('submit', event => { event.preventDefault(); const text = input.value.trim(); if (text) void change(next => { const live = next.threads.find(t => t.id === thread.id); const n = Math.max(0, ...live.messages.map(m => Number(/^c(\d+)$/.exec(m.id)?.[1] ?? 0))) + 1; live.messages.push({ id: `c${n}`, text, author: 'You', createdAt: new Date().toISOString(), deleted: false, extra: {} }); }).then(changed => { if (changed) replyDrafts.delete(thread.id); }); }); card.append(form);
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
    let body = stripMetadata(snapshot.text);
    if (textMutator) body = textMutator(body, next);
    if (legacyRegion) body = addLegacyMarkers(body, next);
    const nextText = compose(body, next);
    await api.documents.applyEdits(snapshot.revision, [{ from: 0, to: snapshot.text.length, insert: nextText }]);
    selection = null; $('comment').value = ''; await load(); return true;
  } catch (error) { showError(error); return false; }
  finally { writing = false; document.querySelectorAll('button').forEach(button => button.disabled = false); }
}
$('comment-form').addEventListener('submit', event => {
  event.preventDefault(); const message = $('comment').value.trim(); if (!selection?.text || !message || writing || !snapshot) return;
  if (selection.path !== snapshot.path) { showError('Selection belongs to another document. Select text again.'); return; }
  let range;
  try { range = anchorRange(stripMetadata(snapshot.text), selection); } catch (error) { showError(error.message); return; }
  let id; do id = b36Id(); while (snapshot.text.includes(`mc:a:${id}-->`) || data.threads.some(t => t.id === id));
  void change(next => {
    const quote = stripMarkers(stripMetadata(snapshot.text).slice(range.from, range.to));
    activeId = id; $('filter').value = 'open';
    next.threads.push({ id, resolved: false, anchor: { id, quote }, extra: {}, messages: [{ id: 'c1', text: message, author: 'You', createdAt: new Date().toISOString(), deleted: false, extra: {} }] });
  }, body => body.slice(0, range.from) + anchorPair(id, body.slice(range.from, range.to)) + body.slice(range.to));
});
$('cancel-comment').addEventListener('click', () => { selection = null; $('comment').value = ''; render(); });
$('filter').addEventListener('change', render); $('show-resolved').addEventListener('click', () => { $('filter').value = 'resolved'; $('notice').hidden = true; render(); });
$('refresh').addEventListener('click', () => { if (!writing) void load().then(() => showError(null)).catch(showError); });
api.onSelection(value => { selection = value; activeId = null; showError(null); void load().then(() => $('comment').focus()).catch(showError); });
api.documents.onDidActivateDecoration(({ id }) => { $('filter').value = 'open'; selectThread(id); });
api.documents.onDidChange(({ path }) => { if (writing) return; clearTimeout(refreshTimer); if (!path) { $('status').textContent = 'Loading document…'; return; } refreshTimer = setTimeout(() => void load().catch(showError), 100); });
await load(); if (selection?.text) $('comment').focus();
