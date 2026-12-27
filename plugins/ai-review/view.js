// AI Review: lists the suggestions that an external AI left in the document as
// <!--mdview-suggestion {"original", "replacement", "reason"}--> comments.
const COMMENT = /<!--mdview-suggestion\s+([\s\S]*?)-->/g;

/** Every suggestion of the text, in order. One that cannot be applied says why in `problem`. */
function suggestionsIn(text) {
  const comments = [...text.matchAll(COMMENT)];
  // A suggestion quotes the text it replaces, so quotes inside comments do not count.
  const prose = text.replace(COMMENT, comment => '\0'.repeat(comment.length));
  return comments.map(match => {
    const at = { start: match.index, end: match.index + match[0].length };
    let data;
    try { data = JSON.parse(match[1]); } catch { /* reported below */ }
    if (!data || typeof data.original !== 'string' || !data.original || typeof data.replacement !== 'string') {
      return { ...at, raw: match[1].trim(), problem: 'This suggestion cannot be read. It needs an original and a replacement text.' };
    }
    const found = { ...at, original: data.original, replacement: data.replacement, reason: typeof data.reason === 'string' ? data.reason : '' };
    const before = prose.slice(0, match.index), from = before.indexOf(data.original);
    if (from < 0) return { ...found, problem: 'The original text is no longer in the document before this suggestion.' };
    if (before.indexOf(data.original, from + 1) >= 0) return { ...found, problem: 'The original text occurs more than once, so its place is not clear.' };
    return { ...found, from, to: from + data.original.length };
  });
}

/** The range that goes with a comment: also its line and one blank line, if it stands on a line of its own. */
function commentRange(text, { start, end }) {
  const before = /(^|\n)(\r?\n)?[ \t]*$/.exec(text.slice(0, start)), after = /^[ \t]*(\r?\n|$)/.exec(text.slice(end));
  if (!before || !after) return { from: start, to: end };
  const to = end + after[0].length, blankAfter = /^[ \t]*(\r?\n|$)/.test(text.slice(to));
  return { from: before[2] && blankAfter ? start - before[0].length + before[1].length : start - before[0].length + before[1].length + (before[2] ?? '').length, to };
}

function dismissEdits(text, suggestion) { return [{ ...commentRange(text, suggestion), insert: '' }]; }
function applyEdits(text, suggestion) {
  const comment = commentRange(text, suggestion);
  return [{ from: suggestion.from, to: suggestion.to, insert: suggestion.replacement },
    { from: Math.max(comment.from, suggestion.to), to: comment.to, insert: '' }];
}

/** The text as Read view shows it, without the common inline marks, to find it there. */
function displayText(markdown) {
  return markdown.replace(/^\s*(#{1,6}|[-*+]|\d+[.)]|>)\s+/, '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|__|~~|`/g, '').replace(/(^|\W)[*_](\S(?:.*?\S)?)[*_](?=\W|$)/g, '$1$2').trim();
}

const $ = id => document.getElementById(id);
let snapshot = null, suggestions = [], active = -1, writing = false, sequence = 0, timer;

function element(tag, className, text) { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; }
function showError(error) { $('error').hidden = !error; $('error').textContent = error ? String(error).replace(/^(Error: )+/, '') : ''; }
function button(text, className, run) { const node = element('button', className, text); node.type = 'button'; node.disabled = writing; node.addEventListener('click', run); return node; }

function card(suggestion, index) {
  const node = element('article', index === active ? 'active' : ''), number = index + 1;
  node.tabIndex = -1; node.setAttribute('aria-label', `Suggestion ${number}`);
  node.append(element('h2', '', `Suggestion ${number} of ${suggestions.length}`));
  if (suggestion.reason) node.append(element('p', '', suggestion.reason));
  if (suggestion.problem) node.append(element('p', 'problem', suggestion.problem));
  if (suggestion.raw !== undefined) node.append(element('div', 'text', suggestion.raw));
  else {
    const place = suggestion.problem ? element('div', 'text before', suggestion.original) : button(suggestion.original, 'text before', () => void select(index, true));
    if (!suggestion.problem) place.title = 'Show in the document';
    node.append(element('span', 'label', 'Before'), place, element('span', 'label', 'After'), element('div', 'text after', suggestion.replacement || '(removed)'));
  }
  const actions = element('div', 'actions'), dismiss = button('Dismiss', '', () => void write(index, dismissEdits, 'Suggestion dismissed.'));
  dismiss.setAttribute('aria-label', `Dismiss suggestion ${number}`); actions.append(dismiss);
  if (!suggestion.problem) { const apply = button('Apply', 'primary', () => void write(index, applyEdits, 'Suggestion applied. You can undo it in the document.')); apply.setAttribute('aria-label', `Apply suggestion ${number}`); actions.append(apply); }
  node.append(actions);
  return node;
}
function render() {
  $('suggestions').replaceChildren(...suggestions.map(card));
  $('empty').hidden = !snapshot || suggestions.length > 0;
}
async function decorate() {
  if (!snapshot) return;
  await api.documents.setDecorations(snapshot.revision, suggestions.flatMap((suggestion, index) => {
    const quote = suggestion.problem ? '' : displayText(suggestion.original).slice(0, 10000);
    return quote ? [{ id: String(index), label: `Suggestion ${index + 1}`, quote, from: suggestion.from, to: suggestion.to, active: index === active }] : [];
  }).slice(0, 500));
}
async function select(index, reveal) {
  active = index; showError(null);
  $('suggestions').querySelectorAll('article').forEach((node, at) => node.classList.toggle('active', at === index));
  try { await decorate(); if (reveal) await api.documents.revealDecoration(String(index)); } catch (error) { showError(error); }
}
async function load() {
  const current = ++sequence, next = await api.documents.snapshot();
  if (current !== sequence) return;
  if (next.path !== snapshot?.path) active = -1;
  if (next.path === snapshot?.path && next.text === snapshot.text) { snapshot = next; await decorate(); return; }
  // Rendering again takes the focused button away.
  const focused = $('suggestions').contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : null;
  snapshot = next; suggestions = suggestionsIn(next.text);
  if (active >= suggestions.length) active = -1;
  render();
  if (focused) $('suggestions').querySelector(`[aria-label="${focused}"]`)?.focus();
  await decorate();
}
async function write(index, edits, done) {
  if (writing) return;
  writing = true; clearTimeout(timer); showError(null); $('status').textContent = ''; render();
  try {
    await api.documents.applyEdits(snapshot.revision, edits(snapshot.text, suggestions[index]));
    active = -1; writing = false;
    await load();
    $('status').textContent = done;
    // The card is gone: go on with the one that took its place.
    ($('suggestions').children[Math.min(index, suggestions.length - 1)] ?? $('empty')).focus();
  } catch (error) { writing = false; await load().catch(() => {}); render(); showError(error); }
}

api.documents.onDidActivateDecoration(({ id }) => {
  void select(Number(id), false);
  $('suggestions').children[Number(id)]?.scrollIntoView({ block: 'nearest' });
});
api.documents.onDidChange(({ path }) => {
  if (writing) return;
  clearTimeout(timer);
  if (path === null) { ++sequence; snapshot = null; suggestions = []; render(); $('status').textContent = 'No document is available.'; return; }
  timer = setTimeout(() => void load().then(() => { showError(null); if ($('status').textContent.startsWith('No document')) $('status').textContent = ''; }).catch(showError), 100);
});
await load().then(() => { $('status').textContent = ''; }).catch(error => { $('status').textContent = ''; showError(error); });
