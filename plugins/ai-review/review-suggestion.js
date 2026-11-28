const doc = api.document;
if (!doc) throw new Error('Document read permission is required.');
const match = /<!--mdview-suggestion\s+([\s\S]*?)-->/.exec(doc.text);
if (!match) return { message: 'No AI suggestion found. Ask your external AI to append a mdview-suggestion comment; see the example document.', edits: [] };
const suggestion = JSON.parse(match[1]);
if (typeof suggestion.original !== 'string' || !suggestion.original || typeof suggestion.replacement !== 'string') throw new Error('Suggestion needs original and replacement strings.');
const body = doc.text.slice(0, match.index);
const from = body.indexOf(suggestion.original);
if (from < 0 || body.indexOf(suggestion.original, from + 1) !== -1) throw new Error('Original text must occur exactly once before the suggestion. Ask AI to regenerate it.');
return {
  message: typeof suggestion.reason === 'string' ? suggestion.reason : 'Review this external AI suggestion before applying it.',
  edits: [
    { from, to: from + suggestion.original.length, insert: suggestion.replacement },
    { from: match.index, to: match.index + match[0].length, insert: '' }
  ]
};
