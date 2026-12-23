import { test, expect } from './fixtures';
import fs from 'node:fs';
import path from 'node:path';
import MarkdownIt from 'markdown-it';

const source = fs.readFileSync(path.join(process.env.PLUGINS_REPO!, 'plugins/collaboration/view.js'), 'utf8');
// Exercise the actual plugin's parser/anchoring/serializer, without a second implementation.
function core() {
  return new Function('api', source.slice(0, source.indexOf('function render()')) + `;
    return { splitMetadata, markerLocation, anchorRange, anchorPair, stripMarkers, displayText,
      decode: text => { snapshot = { text }; return decode(text).data; },
      compose: (text, next) => { snapshot = { text }; return compose(stripMetadata(text), next); }
    };`)({ context: { selection: null } });
}
const md = new MarkdownIt({ html: true });
const html = (text: string) => md.render(text).replace(/<!--[^]*?-->/g, '').replace(/>\s+</g, '><').trim();
const t = { id: 'a1', quote: 'text', status: 'open', comments: [{ id: 'c1', author: 'A', ts: '2026-01-01', body: 'Note' }] };
const block = (threads: unknown[]) => `<!--mc:threads:begin-->\n${threads.map(t => `<!--mc:t ${JSON.stringify(t)}-->`).join('\n')}\n<!--mc:threads:end-->\n`;

for (const [name, body, selected] of [
  ['paragraph start', 'First paragraph.\n\nSecond paragraph.\n', 'First paragraph.'],
  ['full heading', '# Heading\n\nBody.\n', '# Heading'],
  ['whole fenced block', '```js\nconst x = 1;\n```\n', '```js\nconst x = 1;\n```'],
  ['whole indented block', '    const x = 1;\n', '    const x = 1;'],
  ['whole list', '- One\n- Two\n\nAfter.\n', '- One\n- Two'],
  ['middle list item', '- One\n- Two\n- Three\n', '- Two'],
  ['middle quote line', '> One\n> Two\n> Three\n', '> Two'],
  ['whole table row', '| A | B |\n| --- | --- |\n| One | Two |\n', '| One | Two |'],
  ['link and emphasis', 'Some **bold text** and a [link](https://example.com).\n', 'bold text** and a [link](https://example.com)'],
  ['inline code', 'A `const x = 1` example.\n', 'const x = 1'],
  ['entity', 'An &amp; entity.\n', '&amp;'],
] as const) {
  test(`inserting a source anchor preserves rendered Markdown: ${name}`, () => {
    const c = core(), from = body.indexOf(selected);
    const range = c.anchorRange(body, { text: selected, from, to: from + selected.length });
    const wrapped = body.slice(0, range.from) + c.anchorPair('a1', body.slice(range.from, range.to), body.slice(0, range.from), body.slice(range.to)) + body.slice(range.to);
    expect(html(wrapped)).toBe(html(body));
  });
}

test('documentation examples inside fences are not interpreted as live metadata or anchors', () => {
  const c = core();
  const text = '# Example\n\n```text\n<!--mc:a:a1-->text<!--mc:/a:a1-->\n' + block([t]) + '```\n';
  expect(c.decode(text).threads).toEqual([]);
});

test('thread/comment extension fields, parents and tombstones round-trip without mutation', () => {
  const c = core();
  const extra = { ...t, extension: { nested: true }, comments: [{ ...t.comments[0], parent: 'c0', deleted: true, editedTs: '2026-01-02', extra: [1, 2] }] };
  const text = '<!--mc:a:a1-->text<!--mc:/a:a1-->\n\n' + block([extra]);
  const parsed = c.decode(text);
  const written = c.compose(text, parsed);
  expect(JSON.parse(/<!--mc:t (.*?)-->/.exec(written)![1])).toEqual(extra);
});

for (const [i, body] of [
  '<!--mc:threads:begin-->\n<!--mc:t {}-->\n',
  block([t]) + block([t]),
].entries()) {
  test(`incomplete or duplicate metadata blocks fail closed: ${i}`,  () => {
    expect(() => core().decode(body)).toThrow();
  });
}

const anchored = '# Title\n\n<!--mc:a:a1-->text<!--mc:/a:a1--> here\n';
for (const [name, tail, moved] of [
  ['on the next line', 'More.\n', 'More.\n'],
  ['on the marker line', null, 'More.\n'],
  ['after blank lines', '\n\n    code\n\nMore.', '    code\n\nMore.'],
  ['a list', '\n- one\n- two\n', '- one\n- two\n'],
] as const) for (const eol of ['\n', '\r\n']) {
  test(`text typed after the comments is kept and the comments move to the end: ${name} ${JSON.stringify(eol)}`, () => {
    const c = core(), convert = (text: string) => text.replaceAll('\n', eol);
    const text = convert(anchored + '\n' + (tail === null ? block([t]).trimEnd() + 'More.\n' : block([t]) + tail));
    const parsed = c.decode(text);
    expect(parsed.threads[0].anchor.quote).toBe('text');
    const written = c.compose(text, parsed);
    expect(written).toBe(convert(anchored + '\n' + moved.trimEnd() + '\n\n' + block([t])));
    expect(c.compose(written, c.decode(written))).toBe(written);
  });
}

test('comments can be anchored to text typed after the comments block', () => {
  const c = core(), text = anchored + '\n' + block([t]) + 'More words.\n\n<!--mc:a:b2-->Second<!--mc:/a:b2--> part.\n';
  c.decode(text);
  expect(c.markerLocation(text, 'b2').quote).toBe('Second');
  const { body, offset } = c.splitMetadata(text), at = text.indexOf('words');
  expect(body.slice(offset(at), offset(at + 5))).toBe('words');
  expect(offset(text.indexOf('"quote"'))).toBeNull();
});

test('removing the last comment keeps the text typed after the block', () => {
  const c = core(), text = 'Body.\n\n' + block([t]) + 'More.\n';
  c.decode(text);
  expect(c.compose(text, { version: 1, threads: [] })).toBe('Body.\n\nMore.\n');
});

for (const [body, selected] of [
  ['```js\nconst x = 1;\n```\n', 'const x'],
  ['> ```js\n> const x = 1;\n> ```\n', 'const x'],
  ['    const x = 1;\n', 'const x'],
  ['---\ntitle: Secret\n---\n\nBody.', 'Secret'],
]) {
  test(`selections inside code/front matter are refused safely: ${JSON.stringify(body).slice(0, 40)}`, () => {
    const from = body.indexOf(selected);
    expect(() => core().anchorRange(body, { text: selected, from, to: from + selected.length })).toThrow(/code block|front matter/);
  });
}

test('documentation anchor examples do not steal a live thread’s location', () => {
  const c = core();
  const sample = '```html\n<!--mc:a:a1-->Sample<!--mc:/a:a1-->\n```\n\n';
  const text = sample + '<!--mc:a:a1-->Actual<!--mc:/a:a1-->\n\n' + block([t]);
  const parsed = c.decode(text);
  expect(parsed.threads[0].anchor.quote).toBe('Actual');
});

test('rendered duplicate selection hints outside the valid occurrence range are rejected without guessing', () => {
  const c = core();
  expect(() => c.anchorRange('Same. Same.', { text: 'Same', from: null, to: null, occurrence: -1, occurrences: 2 })).toThrow(/select|occurrence|ambiguous/i);
});
