import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
const repo = process.env.PLUGINS_REPO!, source = path.join(repo, 'plugins/ai-review');
const version = JSON.parse(fs.readFileSync(path.join(source, 'plugin.json'), 'utf8')).version;
const archive = fs.readFileSync(path.join(repo, 'dist', `ai-review-${version}.mdplugin`));
const example = fs.readFileSync(path.join(source, 'example.md'), 'utf8');
// The plugin's own rules, without the part that needs a frame.
const code = fs.readFileSync(path.join(source, 'view.js'), 'utf8');
const { suggestionsIn, applyEdits, dismissEdits, displayText } = new Function(`${code.slice(0, code.indexOf('const $ ='))}; return { suggestionsIn, applyEdits, dismissEdits, displayText };`)();
const edited = (text: string, edits: { from: number; to: number; insert: string }[]) => edits.reduceRight((out, { from, to, insert }) => out.slice(0, from) + insert + out.slice(to), text);
const comment = (original: string, replacement: string, reason = 'Why') => `<!--mdview-suggestion\n${JSON.stringify({ original, replacement, reason })}\n-->`;

test('rules: finds every suggestion, and quotes in other suggestions do not count', () => {
  const text = `One two.\n\n${comment('One', '1')}\n\n${comment('two', '2')}\n\n${comment('One', 'I')}\n`;
  expect(suggestionsIn(text).map((s: any) => [s.original, s.from, s.to, s.problem])).toEqual([['One', 0, 3, undefined], ['two', 4, 7, undefined], ['One', 0, 3, undefined]]);
});
test('rules: a suggestion that cannot be applied says why', () => {
  const problems = (text: string) => suggestionsIn(text).map((s: any) => s.problem);
  expect(problems(`a a ${comment('a', 'b')}`)[0]).toContain('more than once');
  expect(problems(`${comment('later', 'b')} later`)[0]).toContain('no longer in the document');
  expect(problems('<!--mdview-suggestion {broken -->')[0]).toContain('cannot be read');
  expect(problems('<!--mdview-suggestion {"original":"","replacement":"x"} -->')[0]).toContain('cannot be read');
  expect(problems('No suggestions.')).toEqual([]);
});
for (const [name, nl] of [['LF', '\n'], ['CRLF', '\r\n']]) test(`rules: applying and dismissing leave no gap (${name})`, () => {
  const lines = (text: string) => text.replace(/\n/g, nl), c = comment('One', '1').replace(/\n/g, nl);
  for (const [before, applied, dismissed] of [
    [`One.\n\n${c}\n\nNext.\n`, '1.\n\nNext.\n', 'One.\n\nNext.\n'],
    [`One.\n\n${c}\n`, '1.\n', 'One.\n'],
    [`One.\n\n${c}`, '1.\n', 'One.\n'],
    [`One.\n${c}\nNext.\n`, '1.\nNext.\n', 'One.\nNext.\n'],
    [`One ${c} more.\n`, '1  more.\n', 'One  more.\n'],
  ]) {
    const text = before.split(c).map(lines).join(c), [suggestion] = suggestionsIn(text);
    expect(edited(text, applyEdits(text, suggestion))).toBe(lines(applied));
    expect(edited(text, dismissEdits(text, suggestion))).toBe(lines(dismissed));
  }
});
test('rules: edits stay in order when the original reaches up to the comment', () => {
  const text = `One.\n\n${comment('One.\n\n', 'Two.\n')}\n`, edits = applyEdits(text, suggestionsIn(text)[0]);
  expect(edits[1].from).toBeGreaterThanOrEqual(edits[0].to);
  expect(edited(text, edits)).toBe('Two.\n');
});
test('rules: the text to mark has no inline marks', () => {
  expect(displayText('## A **bold** [link](https://example.com) and `code`')).toBe('A bold link and code');
  expect(displayText('snake_case_name and *this*')).toBe('snake_case_name and this');
});

const frame = (page: Page) => page.frameLocator('iframe[title="AI suggestions"]');
const cards = (page: Page) => frame(page).getByRole('article');
const text = (page: Page) => page.evaluate(() => (window as any).diskText('/workspace/first.md')) as Promise<string>;
async function changeOnDisk(page: Page, markdown: string) {
  await page.evaluate(markdown => { (window as any).changeDisk('/workspace/first.md', markdown); (window as any).emitNative('fs-changed', ['/workspace/first.md']); }, markdown);
}
async function start(page: Page, markdown = example) {
  await page.evaluate(markdown => {
    (window as any).changeDisk('/workspace/first.md', markdown);
    (window as any).config.dialogResult = ['/workspace/first.md'];
    (window as any).nativeMenu('open-file');
  }, markdown);
  await expect(page.locator('#preview h1')).toBeVisible();
  await page.evaluate(() => (window as any).nativeMenu('manage-plugins'));
  await page.locator('.plugins-dialog input[type="file"]').setInputFiles({ name: 'ai-review.mdplugin', mimeType: 'application/zip', buffer: archive });
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Install and enable' }).click();
  await expect(page.getByRole('button', { name: 'Review next AI suggestion' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'AI suggestions', exact: true }).click();
}

test('the sidebar lists the suggestions, marks their text, and applies one as an edit that can be undone', async ({ page }) => {
  await start(page);
  await expect(cards(page)).toHaveCount(2);
  await expect(cards(page).first()).toContainText('Make the advice concrete and actionable.');
  await expect(page.locator('[data-decoration-id="0"]').first()).toBeVisible();
  await expect(page.locator('[data-decoration-id="1"]').first()).toBeVisible();
  expect(await text(page)).toBe(example);
  await frame(page).getByRole('button', { name: 'Apply suggestion 1' }).click();
  await expect(cards(page)).toHaveCount(1); await expect(cards(page).first()).toBeFocused();
  await expect(frame(page).getByRole('status')).toContainText('Suggestion applied');
  await expect(page.locator('#preview')).toContainText('Use short, direct sentences.');
  await page.locator('#toggle-source').click();
  await page.locator('.cm-content').click(); await page.keyboard.press('Meta+z');
  await expect(cards(page)).toHaveCount(2);
});
test('Dismiss removes only the comment, and the last one leaves the empty state', async ({ page }) => {
  await start(page, `# Title\n\nOne.\n\n${comment('One', '1')}\n`);
  await frame(page).getByRole('button', { name: 'Dismiss suggestion 1' }).click();
  await expect(cards(page)).toHaveCount(0);
  await expect(frame(page).getByText('No AI suggestions here')).toBeVisible();
  await page.evaluate(() => (window as any).nativeMenu('save-file'));
  await expect.poll(() => text(page)).toBe('# Title\n\nOne.\n');
});
test('clicking marked text selects its card, and the original in a card shows its place', async ({ page }) => {
  await start(page, `# Title\n\nOne.\n\n${comment('One', '1')}\n\n${'Filler.\n\n'.repeat(60)}Two.\n\n${comment('Two', '2')}\n`);
  await expect(page.locator('[data-decoration-id="0"]').first()).toBeVisible();
  const box = (await page.locator('[data-decoration-id="0"]').first().boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(cards(page).first()).toHaveClass('active');
  await expect(page.locator('[data-decoration-id="1"]')).toHaveCount(0);
  await cards(page).nth(1).getByRole('button', { name: 'Two', exact: true }).click();
  await expect(page.locator('[data-decoration-id="1"]').first()).toBeVisible();
  await expect(cards(page).nth(1)).toHaveClass('active');
});
test('suggestions that arrive on disk show up, and unclear ones offer only Dismiss', async ({ page }) => {
  await start(page, '# Title\n\nSame. Same.\n');
  await expect(frame(page).getByText('No AI suggestions here')).toBeVisible();
  await changeOnDisk(page, `# Title\n\nSame. Same.\n\n${comment('Same', 'Other')}\n`);
  await expect(cards(page)).toContainText('occurs more than once');
  await expect(frame(page).getByRole('button', { name: 'Apply suggestion 1' })).toHaveCount(0);
  await expect(frame(page).getByRole('button', { name: 'Dismiss suggestion 1' })).toBeVisible();
});
test('a suggestion is shown as text, never as HTML', async ({ page }) => {
  await start(page, `# Title\n\nOne.\n\n${comment('One', '<img src=x>', '<b>Why</b>')}\n`);
  await expect(cards(page)).toContainText('<b>Why</b>'); await expect(cards(page)).toContainText('<img src=x>');
  await expect(frame(page).locator('article img, article b')).toHaveCount(0);
});
test('applying to a file that changed on disk is refused, and works after the list is up to date', async ({ page }) => {
  const markdown = `# Title\n\nOne.\n\n${comment('One', '1')}\n`, changed = `${markdown}\nMore.\n`;
  await start(page, markdown); await expect(cards(page)).toHaveCount(1);
  await page.evaluate(markdown => (window as any).changeDisk('/workspace/first.md', markdown), changed);
  await frame(page).getByRole('button', { name: 'Apply suggestion 1' }).click();
  await expect(frame(page).getByRole('alert')).toContainText('changed on disk');
  expect(await text(page)).toBe(changed);
  await changeOnDisk(page, changed); await expect(page.locator('#preview')).toContainText('More.');
  await frame(page).getByRole('button', { name: 'Apply suggestion 1' }).click();
  await expect(cards(page)).toHaveCount(0); await expect(page.locator('#preview')).toContainText('More.');
});
test('comments and AI suggestions take turns in the same sidebar', async ({ page }) => {
  await start(page);
  const comments = JSON.parse(fs.readFileSync(path.join(repo, 'plugins/collaboration/plugin.json'), 'utf8'));
  await page.evaluate(() => (window as any).nativeMenu('manage-plugins'));
  await page.locator('.plugins-dialog input[type="file"]').setInputFiles({ name: 'collaboration.mdplugin', mimeType: 'application/zip', buffer: fs.readFileSync(path.join(repo, 'dist', `collaboration-${comments.version}.mdplugin`)) });
  await page.getByRole('checkbox').check(); await page.getByRole('button', { name: 'Install and enable' }).click(); await page.keyboard.press('Escape');
  // Comments open by themselves with a document.
  await expect(page.frameLocator('iframe[title="Document comments"]').getByText('No comments here yet')).toBeVisible();
  await expect(page.locator('.plugin-sidebar')).toHaveCount(1); await expect(page.locator('[data-decoration-id]')).toHaveCount(0);
  await page.getByRole('button', { name: 'AI suggestions', exact: true }).click();
  await expect(cards(page)).toHaveCount(2); await expect(page.locator('.plugin-sidebar')).toHaveCount(1);
  await expect(page.locator('[data-decoration-id="0"]').first()).toBeVisible();
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/both.png` });
  await page.getByRole('button', { name: 'Document comments', exact: true }).click();
  await expect(page.frameLocator('iframe[title="Document comments"]').getByText('No comments here yet')).toBeVisible();
});
for (const theme of ['light', 'dark'] as const) test(`the sidebar passes axe: ${theme}`, async ({ page }) => {
  await page.emulateMedia({ colorScheme: theme });
  await page.evaluate(id => (window as any).nativeMenu(id), `theme-${theme}`);
  await start(page, `${example}\nSame. Same.\n\n${comment('Same', 'Other')}\n`);
  await expect(cards(page)).toHaveCount(3);
  expect((await new AxeBuilder({ page }).include('.plugin-sidebar').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations.map(v => [v.id, v.nodes.map(n => n.html)])).toEqual([]);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/ai-review-${theme}.png` });
});
