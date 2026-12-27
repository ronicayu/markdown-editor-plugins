import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
// Runs inside a Markdown Editor checkout (see scripts/test-with-app.sh), against
// the archive built by scripts/mdplugin.mjs. The editor's own parser validates it.
import { parsePluginArchive, readZip } from '../src/plugin-package';
const repo = process.env.PLUGINS_REPO!, source = path.join(repo, 'plugins/collaboration');
const version = JSON.parse(fs.readFileSync(path.join(source, 'plugin.json'), 'utf8')).version;
const archive = fs.readFileSync(path.join(repo, 'dist', `collaboration-${version}.mdplugin`));
const plugin = parsePluginArchive(new Uint8Array(archive));
const initial = '# Review\n\nSelect this text for feedback.\n';
const frame = (page: Page) => page.frameLocator('iframe[title="Document comments"]');
async function open(page: Page, text = initial) {
  await page.evaluate(text => {
    (window as any).changeDisk('/workspace/first.md', text);
    (window as any).config.dialogResult = ['/workspace/first.md'];
    (window as any).config.confirm = true;
    (window as any).nativeMenu('open-file');
  }, text);
  await expect(page.locator('#preview h1')).toHaveText('Review');
}
async function install(page: Page, manifest: unknown = plugin) {
  await page.evaluate(() => (window as any).nativeMenu('manage-plugins'));
  // The shipped zip is installed as users install it; variants use the legacy single-file form.
  await page.locator('.plugins-dialog input[type="file"]').setInputFiles(manifest === plugin
    ? { name: 'collaboration.mdplugin', mimeType: 'application/zip', buffer: archive }
    : { name: 'collaboration.mdplugin.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(manifest)) });
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Install and enable' }).click();
  await page.keyboard.press('Escape');
}
async function select(page: Page) {
  await page.locator('#preview > p').filter({ hasText: 'Select this text' }).first().evaluate(root => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node: Node | null; while ((node = walker.nextNode()) && !node.textContent?.startsWith('Select this text')) { /* skip render markers */ }
    const range = document.createRange(); range.setStart(node!, 0); range.setEnd(node!, 16);
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
  });
}
async function compose(page: Page, comment: string) {
  await select(page); await page.getByRole('button', { name: 'Add comment', exact: true }).click();
  await expect(frame(page).getByLabel('Comment', { exact: true })).toBeVisible();
  await frame(page).getByLabel('Comment', { exact: true }).fill(comment);
  await frame(page).getByRole('button', { name: 'Add comment', exact: true }).click();
}
async function closeSidebar(page: Page) { await page.getByRole('button', { name: 'Close Document comments', exact: true }).click(); }

test('selection action only exists when the independently installed plugin is enabled', async ({ page }) => {
  await open(page); await select(page);
  await expect(page.locator('#plugin-selection-actions')).toHaveCount(0);
  await install(page); await select(page);
  await expect(page.getByRole('button', { name: 'Add comment', exact: true })).toBeVisible();
  await page.evaluate(() => (window as any).nativeMenu('manage-plugins'));
  await page.getByRole('button', { name: 'Disable Markdown Collaboration', exact: true }).click();
  await page.keyboard.press('Escape'); await select(page);
  await expect(page.locator('#plugin-selection-actions')).toHaveCount(0);
  await expect(page.locator('.plugin-sidebar')).toHaveCount(0);
});

test('reads and edits the Markdown Collab inline thread format', async ({ page }) => {
  const text = '# Review\n\n<!--mc:a:a1b2c-->Select this text for feedback.<!--mc:/a:a1b2c-->\n\n<!--mc:threads:begin-->\n<!--mc:t {"id":"a1b2c","quote":"Select this text for feedback.","status":"open","comments":[{"id":"c1","author":"Reviewer","ts":"2026-11-27T00:00:00.000Z","body":"External inline comment"}]}-->\n<!--mc:threads:end-->\n';
  await open(page, text); await install(page);
  await expect(frame(page).getByRole('article')).toContainText('External inline comment');
  await frame(page).getByRole('button', { name: 'Edit comment 1', exact: true }).click();
  await frame(page).getByLabel('Edit comment', { exact: true }).fill('Edited inline comment');
  await frame(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(frame(page).getByRole('article')).toContainText('Edited inline comment');
  await frame(page).getByRole('button', { name: 'Delete comment 1', exact: true }).click();
  await expect(frame(page).getByRole('article')).toHaveCount(0);
  await expect(page.locator('#save-file')).toBeDisabled();
  const disk = await page.evaluate(() => (window as any).diskText('/workspace/first.md')) as string;
  expect(disk).not.toContain('<!--mc:a:a1b2c-->'); expect(disk).not.toContain('<!--mc:t ');
});

// Selects from the nth rendered occurrence of startText to the next endText after it.
async function selectRendered(page: Page, startText: string, endText: string, nth = 0, root = '#preview') {
  await page.locator(root).first().evaluate((root, [startText, endText, nth]) => {
    const nodes: Text[] = []; const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n; (n = walker.nextNode());) nodes.push(n as Text);
    const starts: [Text, number][] = [];
    for (const n of nodes) for (let at = n.data.indexOf(startText as string); at >= 0; at = n.data.indexOf(startText as string, at + 1)) starts.push([n, at]);
    const [start, at] = starts[nth as number];
    let end: [Text, number] | null = null;
    for (let i = nodes.indexOf(start); i < nodes.length && !end; i++) { const from = nodes[i] === start ? at : 0, hit = nodes[i].data.indexOf(endText as string, from); if (hit >= 0) end = [nodes[i], hit + (endText as string).length]; }
    const range = document.createRange(); range.setStart(start, at); range.setEnd(end![0], end![1]);
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
  }, [startText, endText, nth] as const);
}

test('Read view selections across formatting and paragraphs get inline anchor markers', async ({ page }) => {
  const text = '# Review\n\nSome **bold text** and a [link](https://example.com) here.\n\nSecond paragraph.\n';
  await open(page, text); await install(page);
  await selectRendered(page, 'bold text', 'link');
  await page.getByRole('button', { name: 'Add comment', exact: true }).click();
  await frame(page).getByLabel('Comment', { exact: true }).fill('Across formatting.');
  await frame(page).getByRole('button', { name: 'Add comment', exact: true }).click();
  await expect(frame(page).getByRole('article')).toContainText('Across formatting.');
  await expect(page.locator('[data-decoration-id]').first()).toBeVisible();
  await selectRendered(page, 'here.', 'Second');
  await page.getByRole('button', { name: 'Add comment', exact: true }).click();
  await frame(page).getByLabel('Comment', { exact: true }).fill('Across paragraphs.');
  await frame(page).getByRole('button', { name: 'Add comment', exact: true }).click();
  await expect(frame(page).getByRole('article')).toHaveCount(2);
  await expect(page.locator('#save-file')).toBeDisabled();
  const disk = await page.evaluate(() => (window as any).diskText('/workspace/first.md')) as string;
  expect(disk).toMatch(/Some <!--mc:a:([a-z0-9]+)-->\*\*bold text\*\* and a \[link\]\(https:\/\/example\.com\)<!--mc:\/a:\1--> /);
  expect(disk).toMatch(/<!--mc:a:([a-z0-9]+)-->here\.\n\nSecond<!--mc:\/a:\1--> paragraph/);
  expect(disk.match(/<!--mc:t /g)).toHaveLength(2);
  await expect(page.locator('#preview strong')).toHaveText('bold text');
  await expect(page.locator('#preview a')).toHaveText('link');
});

test('legacy Markdown Editor comments migrate to inline anchors on the next change', async ({ page }) => {
  const legacy = '<!--mdview-collaboration:v1 {"version":1,"threads":[{"id":"3f2b9c1e-1111-4a2b-9c3d-123456789abc","resolved":false,"anchor":{"quote":"Select this text","from":10,"to":26,"prefix":"","suffix":""},"messages":[{"text":"Old comment","createdAt":"2026-11-27T00:00:00.000Z"}]}]} -->';
  await open(page, initial + '\n' + legacy + '\n'); await install(page);
  await expect(frame(page).getByRole('article')).toContainText('Old comment');
  await frame(page).getByRole('button', { name: 'Reply…', exact: true }).click();
  await frame(page).getByLabel('Reply', { exact: true }).fill('Migrated reply');
  await frame(page).getByRole('button', { name: 'Add reply', exact: true }).click();
  await expect(frame(page).getByRole('article')).toContainText('Migrated reply');
  await expect(page.locator('#save-file')).toBeDisabled();
  const disk = await page.evaluate(() => (window as any).diskText('/workspace/first.md')) as string;
  expect(disk).not.toContain('mdview-collaboration:v1');
  expect(disk).toMatch(/<!--mc:a:([a-z0-9]{1,12})-->\nSelect this text<!--mc:\/a:\1--> for feedback\./);
  expect(disk).toContain('"id":"c2"');
});

test('repeated text anchors the occurrence that was selected in Read view', async ({ page }) => {
  await open(page, '# Review\n\nRepeat me. **Repeat** me.\n\n- Repeat me.\n'); await install(page);
  for (const [nth, note] of [[1, 'Second one.'], [2, 'Third one.'], [0, 'First one.']] as const) {
    await selectRendered(page, 'Repeat', 'me', nth);
    await page.getByRole('button', { name: 'Add comment', exact: true }).click();
    await frame(page).getByLabel('Comment', { exact: true }).fill(note);
    await frame(page).getByRole('button', { name: 'Add comment', exact: true }).click();
    await expect(frame(page).getByRole('article').filter({ hasText: note })).toHaveCount(1);
  }
  await expect(frame(page).getByRole('alert')).toBeHidden();
  await expect(page.locator('#save-file')).toBeDisabled();
  const disk = await page.evaluate(() => (window as any).diskText('/workspace/first.md')) as string;
  expect(disk).toMatch(/^# Review\n\n<!--mc:a:(\w+)-->\nRepeat me<!--mc:\/a:\1-->\. <!--mc:a:(\w+)-->\*\*Repeat\*\* me<!--mc:\/a:\2-->\.\n\n<!--mc:a:(\w+)-->\n- Repeat me<!--mc:\/a:\3-->\.\n/);
  const threads = disk.split('<!--mc:threads:begin-->')[1];
  for (const [i, note] of ['First one.', 'Second one.', 'Third one.'].entries()) {
    const anchorId = [...disk.matchAll(/<!--mc:a:(\w+)-->/g)][i][1];
    expect(threads).toMatch(new RegExp(`"id":"${anchorId}"[^\n]*"body":"${note.replace('.', '\\.')}"`));
  }
});

test('repeated text anchors the selected occurrence in Visual Edit', async ({ page }) => {
  await open(page, '# Review\n\nRepeat me. Repeat me.\n'); await install(page);
  await page.locator('#toggle-edit').click(); await expect(page.locator('.ProseMirror')).toBeVisible();
  await selectRendered(page, 'Repeat', 'me', 1, '.ProseMirror');
  await page.getByRole('button', { name: 'Add comment', exact: true }).click();
  await frame(page).getByLabel('Comment', { exact: true }).fill('The second one.');
  await frame(page).getByRole('button', { name: 'Add comment', exact: true }).click();
  await expect(frame(page).getByRole('article')).toContainText('The second one.');
  await expect(page.locator('#save-file')).toBeDisabled();
  expect(await page.evaluate(() => (window as any).diskText('/workspace/first.md'))).toContain('Repeat me. <!--mc:a:');
});

test('CRLF Read view selections use exact source offsets', async ({ page }) => {
  await open(page, '# Review\r\n\r\nRepeat me.\r\n\r\nRepeat me.\r\n'); await install(page);
  await selectRendered(page, 'Repeat', 'me', 1);
  await page.getByRole('button', { name: 'Add comment', exact: true }).click();
  await frame(page).getByLabel('Comment', { exact: true }).fill('CRLF second.');
  await frame(page).getByRole('button', { name: 'Add comment', exact: true }).click();
  await expect(frame(page).getByRole('article')).toContainText('CRLF second.');
  await expect(page.locator('#save-file')).toBeDisabled();
  const disk = await page.evaluate(() => (window as any).diskText('/workspace/first.md')) as string;
  expect(disk).toMatch(/^# Review\r\n\r\nRepeat me\.\r\n\r\n<!--mc:a:(\w+)-->\r\nRepeat me<!--mc:\/a:\1-->\.\r\n/);
});

test('docked plugin UI persists quotes, replies, resolve and reopen without a modal', async ({ page }) => {
  await open(page); await install(page); await compose(page, 'Please clarify this for our AI collaborator.');
  await expect(frame(page).getByRole('article')).toContainText('Please clarify this for our AI collaborator.');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('#read-mode')).toHaveAttribute('aria-pressed', 'true');
  // Adding a comment to a document without other edits saves it at once.
  await expect(page.locator('#save-file')).toBeDisabled();
  expect(await page.evaluate(() => (window as any).diskText('/workspace/first.md'))).toContain('Please clarify this for our AI collaborator.');
  await frame(page).getByLabel('Reply', { exact: true }).fill('I will revise it.');
  await frame(page).getByRole('button', { name: 'Add reply', exact: true }).click();
  await expect(frame(page).getByRole('article')).toContainText('I will revise it.');
  await frame(page).getByRole('button', { name: 'Resolve', exact: true }).click();
  await expect(frame(page).getByRole('article')).toHaveCount(0);
  await expect(page.locator('[data-decoration-id]')).toHaveCount(0);
  await frame(page).getByRole('button', { name: 'Show resolved', exact: true }).click();
  await expect(frame(page).getByRole('heading', { name: 'Resolved comment' })).toBeVisible();
  await frame(page).getByRole('button', { name: 'Reopen', exact: true }).click();
  await expect(frame(page).getByRole('heading', { name: 'Open comment' })).toBeVisible();
  await expect(page.locator('[data-decoration-id]').first()).toBeVisible();
  await expect(page.locator('#save-file')).toBeDisabled();
  const disk = await page.evaluate(() => (window as any).diskText('/workspace/first.md')) as string;
  expect(disk).toContain('<!--mc:a:'); expect(disk).toContain('<!--mc:/a:');
  expect(disk).toContain('Please clarify'); expect(disk).toContain('<!--mc:threads:begin-->');
  expect(disk).toMatch(/\n<!--mc:threads:end-->\n$/);
  await expect(page.locator('#preview')).not.toContainText('Please clarify');
  await closeSidebar(page);
  await page.evaluate(() => (window as any).nativeMenu('manage-plugins')); await page.getByRole('dialog', { name: 'Plugins', exact: true }).getByRole('button', { name: 'Document comments', exact: true }).click();
  await expect(frame(page).getByRole('article')).toContainText('I will revise it.');
});

test('thread deletion requires confirmation and removes its anchor markers', async ({ page }) => {
  await open(page); await install(page); await compose(page, 'Delete this whole thread.');
  await frame(page).getByRole('button', { name: 'Delete comment thread', exact: false }).click();
  await expect(frame(page).getByRole('button', { name: /^Confirm delete comment thread/ })).toBeVisible();
  await frame(page).getByRole('button', { name: /^Confirm delete comment thread/ }).click();
  await expect(frame(page).getByRole('article')).toHaveCount(0);
  const disk = await page.evaluate(() => (window as any).diskText('/workspace/first.md')) as string;
  expect(disk).not.toContain('<!--mc:a:'); expect(disk).not.toContain('<!--mc:t ');
});

test('selection action floats near selected text and document highlights activate their thread', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page); await install(page); await select(page);
  const selected = await page.evaluate(() => { const r = getSelection()!.getRangeAt(0).getBoundingClientRect(); return { x: r.x, bottom: r.bottom }; });
  const action = page.getByRole('button', { name: 'Add comment', exact: true });
  await expect(action).toBeVisible(); const box = (await action.boundingBox())!;
  expect(Math.abs(box.x - selected.x)).toBeLessThan(20); expect(box.y - selected.bottom).toBeLessThan(25);
  await action.click(); await frame(page).getByLabel('Comment', { exact: true }).fill('A review note.');
  await frame(page).getByRole('button', { name: 'Add comment', exact: true }).click();
  await expect(frame(page).getByRole('article')).toContainText('A review note.');
  const highlight = page.locator('[data-decoration-id]').first(); await expect(highlight).toBeVisible();
  // Clicking the document highlight (not overlay DOM) selects its thread.
  const rect = (await highlight.boundingBox())!;
  await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await expect(frame(page).locator('article.active')).toContainText('A review note.');
  await expect(page.locator('[data-decoration-id].active').first()).toBeVisible();
  await page.screenshot({ path: 'test-results/plugin-review-sidebar.png' });
});

test('sidebar is non-modal, follows tab switches, and refreshes saved external AI replies', async ({ page }) => {
  await open(page); await install(page); await compose(page, 'A first-file comment.');
  await expect(frame(page).getByRole('article')).toContainText('A first-file comment.');
  await expect(page.locator('#save-file')).toBeDisabled();
  await page.evaluate(() => {
    const w = window as any;
    let text = w.diskText('/workspace/first.md') as string;
    text = text.replace('A first-file comment.', 'An external AI reply.');
    w.changeDisk('/workspace/first.md', text); w.emitNative('fs-changed', ['/workspace/first.md']);
  });
  await expect(frame(page).getByRole('article')).toContainText('An external AI reply.');
  await page.locator('.tree-row').filter({ hasText: 'second.md' }).click();
  await expect(frame(page).getByRole('article')).toHaveCount(0);
  await expect(page.locator('[data-decoration-id]')).toHaveCount(0);
  await page.getByRole('tab', { name: 'first.md', exact: true }).click();
  await expect(frame(page).getByRole('article')).toContainText('An external AI reply.');
});

test('plugin view runs under the production CSP without access to parent DOM or native bridge', async ({ page }) => {
  await open(page); await install(page);
  const csp = JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json', 'utf8')).app.security.csp;
  await page.evaluate(csp => { const meta = document.createElement('meta'); meta.httpEquiv = 'Content-Security-Policy'; meta.content = csp; document.head.append(meta); }, csp);
  await compose(page, 'A CSP-safe comment.');
  await expect(frame(page).getByRole('article')).toContainText('A CSP-safe comment.');
  const isolation = await page.locator('iframe').contentFrame().locator('body').evaluate(() => {
    let blocked = false; try { void parent.document; } catch { blocked = true; }
    return { blocked, native: typeof (window as any).__TAURI_INTERNALS__ };
  });
  expect(isolation).toEqual({ blocked: true, native: 'undefined' });
});

test('plugins without direct-write permission still need approval and cancellation is safe', async ({ page }) => {
  await open(page); await install(page, { ...plugin, permissions: [...plugin.permissions.filter((p: string) => !['document.write', 'document.save'].includes(p)), 'document.propose'] });
  await page.evaluate(() => { (window as any).config.confirm = false; });
  await compose(page, 'Do not persist this yet.');
  await expect(frame(page).getByRole('alert')).toContainText('Edit cancelled');
  await expect(frame(page).getByRole('article')).toHaveCount(0);
  await expect(page.locator('#save-file')).toBeDisabled();
  expect(await page.evaluate(() => (window as any).diskText('/workspace/first.md'))).toBe(initial);
});

test('external changes invalidate view snapshots and preserve the external file', async ({ page }) => {
  await open(page); await install(page); await select(page); await page.getByRole('button', { name: 'Add comment', exact: true }).click();
  await frame(page).getByLabel('Comment', { exact: true }).fill('A stale comment.');
  await page.evaluate(() => (window as any).changeDisk('/workspace/first.md', '# External change'));
  await frame(page).getByRole('button', { name: 'Add comment', exact: true }).click();
  await expect(frame(page).getByRole('alert')).toContainText(/File changed on disk|Document changed/);
  expect(await page.evaluate(() => (window as any).diskText('/workspace/first.md'))).toBe('# External change');
});

test('comment content cannot break out of hidden Markdown metadata', async ({ page }) => {
  await open(page); await install(page); await compose(page, '--><img src=x onerror=alert(1)>');
  await expect(frame(page).getByRole('article')).toContainText('--><img src=x onerror=alert(1)>');
  await closeSidebar(page); await expect(page.locator('#save-file')).toBeDisabled();
  const disk = await page.evaluate(() => (window as any).diskText('/workspace/first.md')) as string;
  expect(disk).not.toContain('<img'); await expect(page.locator('#preview img')).toHaveCount(0);
});

test('a generic view without document permissions cannot read documents', async ({ page }) => {
  const manifest = { ...plugin, permissions: ['ui.view'], views: [{ id: 'check', title: 'Permission check', html: '<p id="result"></p>', code: "try { await api.documents.snapshot(); } catch (e) { document.getElementById('result').textContent = String(e); }" }] };
  await open(page); await install(page, manifest);
  await page.evaluate(() => (window as any).nativeMenu('manage-plugins')); await page.getByRole('button', { name: 'Permission check', exact: true }).click();
  await expect(page.frameLocator('iframe').locator('#result')).toContainText('Missing document.read');
  await expect(page.locator('#save-file')).toBeDisabled();
});

test('Source selection and CRLF Markdown retain comments, line endings, and highlights', async ({ page }) => {
  await open(page, initial.replace(/\n/g, '\r\n')); await install(page); await page.locator('#toggle-source').click();
  await page.locator('.cm-content').click(); await page.keyboard.press('Meta+Home');
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Home');
  for (let i = 0; i < 16; i++) await page.keyboard.press('Shift+ArrowRight');
  await page.getByRole('button', { name: 'Add comment', exact: true }).click();
  await expect(frame(page).locator('#quote')).toHaveText('Select this text');
  await frame(page).getByLabel('Comment', { exact: true }).fill('Source comment.');
  await frame(page).getByRole('button', { name: 'Add comment', exact: true }).click();
  await expect(frame(page).getByRole('article')).toContainText('Source comment.');
  await expect(page.locator('[data-decoration-id]').first()).toBeVisible();
  await frame(page).getByRole('button', { name: 'Refresh comments', exact: true }).click();
  await expect(frame(page).getByRole('article')).toContainText('Source comment.');
  await closeSidebar(page); await expect(page.locator('#save-file')).toBeDisabled();
  const disk = await page.evaluate(() => (window as any).diskText('/workspace/first.md')) as string;
  expect(disk).toContain('\r\n'); expect(disk.replace(/\r\n/g, '')).not.toContain('\n');
});

test('comments are added, answered and deleted without leaving Visual Edit', async ({ page }) => {
  const text = '# Review\n\nRepeat me. Repeat me.\n\n* odd   list\n\nLast line.\n';
  const disk = () => page.evaluate(() => (window as any).diskText('/workspace/first.md')) as Promise<string>;
  const editor = page.locator('.ProseMirror'), highlight = page.locator('.plugin-decoration-highlights [data-decoration-id]');
  await open(page, text); await install(page); await page.locator('#toggle-edit').click();
  await expect(editor).toBeVisible();
  await editor.evaluate(root => root.setAttribute('data-same-editor', ''));
  await selectRendered(page, 'Repeat', 'me', 1, '.ProseMirror');
  await page.getByRole('button', { name: 'Add comment', exact: true }).click();
  await frame(page).getByLabel('Comment', { exact: true }).fill('Rendered selection comment.');
  await frame(page).getByRole('button', { name: 'Add comment', exact: true }).click();
  await expect(frame(page).getByRole('article')).toContainText('Rendered selection comment.');
  await expect(page.locator('#save-file')).toBeDisabled();
  await expect(page.locator('.editor-notice')).toHaveCount(0);
  await expect(editor).toHaveAttribute('data-same-editor', '');
  await expect(editor).not.toContainText('mc:');
  expect(await disk()).toMatch(/^# Review\n\nRepeat me\. <!--mc:a:(\w+)-->Repeat me<!--mc:\/a:\1-->\.\n\n\* odd   list\n\nLast line\.\n\n<!--mc:threads:begin-->/);

  // The highlight is on the second of two equal passages.
  await expect(highlight).toHaveCount(1);
  const second = await editor.locator('p').first().evaluate(root => { const range = document.createRange(); range.setStart(root.firstChild!, 11); range.setEnd(root.firstChild!, 20); const { left, width } = range.getBoundingClientRect(); return { left, width }; });
  const painted = (await highlight.boundingBox())!;
  expect(Math.abs(painted.x - second.left)).toBeLessThan(2); expect(Math.abs(painted.width - second.width)).toBeLessThan(2);

  // A click on commented text opens the comment and leaves the caret in the document.
  await frame(page).getByLabel('Reply', { exact: true }).fill('Unsent reply');
  await page.mouse.click(painted.x + painted.width / 2, painted.y + painted.height / 2);
  await page.keyboard.type('X');
  await expect(editor).toContainText(/Repeat me\. Rep\w*X\w* ?m?e?/);
  await page.keyboard.press('Meta+z'); await expect(editor).toContainText('Repeat me. Repeat me.');

  await editor.locator('p', { hasText: 'Last line.' }).click(); await page.keyboard.press('Meta+End'); await page.keyboard.type(' More.');
  await expect(frame(page).getByLabel('Reply', { exact: true })).toHaveValue('Unsent reply');
  await page.locator('#save-file').click(); await expect(page.locator('#save-file')).toBeDisabled();
  expect(await disk()).toContain('* odd   list\n\nLast line. More.\n\n<!--mc:threads:begin-->');
  // The highlight returns when the comments view has read the edited text.
  await expect(highlight).toHaveCount(1);
  await frame(page).getByRole('button', { name: 'Add reply', exact: true }).click();
  await expect(frame(page).getByRole('article')).toContainText('Unsent reply');
  await expect(page.locator('#save-file')).toBeDisabled();
  expect(await disk()).toContain('Unsent reply');

  // Undo still reaches the text typed before the reply, and does not touch the reply.
  await editor.focus(); await page.keyboard.press('Meta+z');
  await expect(editor).not.toContainText('More.');
  await page.locator('#save-file').click(); await expect(page.locator('#save-file')).toBeDisabled();
  expect(await disk()).toContain('Unsent reply'); expect(await disk()).toContain('<!--mc:a:');

  await expect(highlight).toHaveCount(1);
  await frame(page).getByRole('button', { name: /^Delete comment thread/ }).click();
  await frame(page).getByRole('button', { name: /^Confirm delete comment thread/ }).click();
  await expect(frame(page).getByRole('article')).toHaveCount(0);
  await expect(page.locator('#save-file')).toBeDisabled();
  await expect(editor).toHaveAttribute('data-same-editor', '');
  expect(await disk()).toBe(text);
});

test('sidebar, popover and document stay within narrow windows', async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 700 }); await open(page); await install(page);
  const bounds = await page.locator('.plugin-sidebar').boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0); expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(601);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(600);
  await closeSidebar(page); await select(page);
  await expect(page.getByRole('button', { name: 'Add comment', exact: true })).toBeInViewport();
});

test('disabling a plugin removes its document highlights without changing document content', async ({ page }) => {
  await open(page); await install(page); await compose(page, 'Keep this comment in the file.');
  await expect(frame(page).getByRole('article')).toContainText('Keep this comment in the file.');
  await expect(page.locator('[data-decoration-id]').first()).toBeVisible();
  await page.evaluate(() => (window as any).nativeMenu('manage-plugins')); await page.getByRole('button', { name: 'Disable Markdown Collaboration', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.plugin-sidebar')).toHaveCount(0); await expect(page.locator('[data-decoration-id]')).toHaveCount(0);
  await expect(page.locator('#save-file')).toBeDisabled();
  expect(await page.evaluate(() => (window as any).diskText('/workspace/first.md'))).toContain('Keep this comment in the file.');
});

test('highlights remain when the sidebar is hidden and clicking one reopens its thread', async ({ page }) => {
  await open(page); await install(page); await compose(page, 'Persistent highlight.');
  await expect(frame(page).getByRole('article')).toContainText('Persistent highlight.');
  await closeSidebar(page); await expect(page.locator('.plugin-sidebar')).toBeHidden();
  const highlight = page.locator('[data-decoration-id]').first(); await expect(highlight).toBeVisible();
  const rect = (await highlight.boundingBox())!;
  await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await expect(page.locator('.plugin-sidebar')).toBeVisible();
  await expect(frame(page).locator('article.active')).toContainText('Persistent highlight.');
  await closeSidebar(page);
  await page.getByRole('button', { name: 'Document comments', exact: true }).click();
  await expect(page.locator('.plugin-sidebar')).toBeVisible();
});

test('thread navigation scrolls to offscreen text and overlays stay clipped to the document', async ({ page }) => {
  await open(page, '# Review\n\n' + 'A paragraph before the annotation.\n\n'.repeat(80) + 'Select this text for feedback.\n');
  await install(page); await compose(page, 'Navigate to this range.');
  await expect(frame(page).getByRole('article')).toContainText('Navigate to this range.');
  await expect(page.locator('#save-file')).toBeDisabled();
  await page.locator('#toggle-source').click(); await expect(page.locator('.cm-content')).toBeVisible();
  await frame(page).getByRole('button', { name: 'Go to quoted text', exact: true }).click();
  await expect(page.locator('[data-decoration-id]').first()).toBeVisible();
  await page.locator('#preview').evaluate(root => { root.scrollTop = 0; });
  await expect(page.locator('[data-decoration-id]').first()).toBeVisible();
  await frame(page).getByRole('button', { name: 'Go to quoted text', exact: true }).click();
  await expect(page.locator('[data-decoration-id]').first()).toBeVisible();
});

test('source edits reanchor unique quotes without losing a composed comment', async ({ page }) => {
  await open(page); await install(page); await compose(page, 'An anchored comment.');
  await expect(frame(page).getByRole('article')).toContainText('An anchored comment.');
  await page.locator('#toggle-source').click();
  await page.locator('.cm-content').click(); await page.keyboard.press('Meta+Home'); await page.keyboard.insertText('Introduction\n\n');
  await expect(page.locator('[data-decoration-id]').first()).toBeVisible();
  await expect(frame(page).getByRole('article')).toContainText('An anchored comment.');
});

test('split mode paints annotations in both source and preview panes', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page); await install(page); await compose(page, 'A split-view comment.');
  await expect(frame(page).getByRole('article')).toContainText('A split-view comment.');
  await page.locator('#toggle-split').click();
  await expect.poll(async () => {
    const source = (await page.locator('#editor-container').boundingBox())!;
    const preview = (await page.locator('#preview').boundingBox())!;
    const rects = await page.locator('[data-decoration-id]').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().x));
    return [rects.some(x => x >= source.x && x < source.x + source.width), rects.some(x => x >= preview.x && x < preview.x + preview.width)];
  }).toEqual([true, true]);
});

async function savedText(page: Page) {
  if (await page.locator('#save-file').isEnabled()) await page.locator('#save-file').click();
  await expect(page.locator('#save-file')).toBeDisabled();
  return await page.evaluate(() => (window as any).diskText('/workspace/first.md')) as string;
}
function inlineDocument(threads: unknown[], prose = '<!--mc:a:a1-->Select this text<!--mc:/a:a1--> for feedback.') {
  return '# Review\n\n' + prose + '\n\n<!--mc:threads:begin-->\n' + threads.map(t => `<!--mc:t ${JSON.stringify(t)}-->`).join('\n') + '\n<!--mc:threads:end-->\n';
}
const threadFixture = () => ({ id: 'a1', quote: 'Select this text', status: 'open', comments: [{ id: 'c1', author: 'Alice', ts: '2026-11-27T00:00:00.000Z', body: 'Initial comment' }] });

test('sending a reply clears its composer and never duplicates it on a second submit', async ({ page }) => {
  await open(page); await install(page); await compose(page, 'Root comment');
  await expect(frame(page).getByRole('article')).toContainText('Root comment');
  await frame(page).getByLabel('Reply', { exact: true }).fill('Only once');
  await frame(page).getByRole('button', { name: 'Add reply', exact: true }).click();
  await expect(frame(page).getByRole('article')).toContainText('Only once');
  await expect(frame(page).getByLabel('Reply', { exact: true })).toHaveValue('');
  const disk = await savedText(page);
  expect(disk.match(/Only once/g)).toHaveLength(1);
});

test('malformed metadata after switching documents fails closed and cannot copy old threads into the new file', async ({ page }) => {
  await open(page); await install(page); await compose(page, 'Never copy me to another file');
  await expect(frame(page).getByRole('article')).toContainText('Never copy me');
  await page.evaluate(() => { (window as any).changeDisk('/workspace/second.md', '# Bad metadata\n\n<!--mc:threads:begin-->\n<!--mc:t {broken}-->\n<!--mc:threads:end-->\n'); });
  await page.getByRole('treeitem', { name: 'second.md', exact: true }).click();
  await expect(frame(page).getByRole('alert')).toContainText('JSON');
  await expect(frame(page).getByRole('article')).toHaveCount(0);
  await expect(frame(page).getByRole('button', { name: 'Resolve', exact: true })).toHaveCount(0);
  await expect(page.locator('#save-file')).toBeDisabled();
  expect(await page.evaluate(() => (window as any).diskText('/workspace/second.md'))).not.toContain('Never copy');
});

test('cancelled edit approval retains comment text for retry and never shows an unsaved optimistic version', async ({ page }) => {
  await open(page, inlineDocument([threadFixture()]));
  await install(page, { ...plugin, permissions: [...plugin.permissions.filter((p: string) => !['document.write', 'document.save'].includes(p)), 'document.propose'] });
  await expect(frame(page).getByRole('article')).toContainText('Initial comment');
  await page.evaluate(() => { (window as any).config.confirm = false; });
  await frame(page).getByRole('button', { name: 'Edit comment 1', exact: true }).click();
  await frame(page).getByLabel('Edit comment', { exact: true }).fill('Keep my edit draft');
  await frame(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(frame(page).getByRole('alert')).toContainText('Edit cancelled');
  await expect(frame(page).getByLabel('Edit comment', { exact: true })).toHaveValue('Keep my edit draft');
  await page.evaluate(() => { (window as any).config.confirm = true; });
  await frame(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(frame(page).getByRole('article')).toContainText('Keep my edit draft');
});

test('nested parent links and tombstones survive editing, deleting the root, and replying', async ({ page }) => {
  const t = { ...threadFixture(), extension: { owner: 'external' }, comments: [
    { ...threadFixture().comments[0], extension: 42 },
    { id: 'c7', parent: 'c1', author: 'Bob', ts: '2026-11-28T00:00:00Z', body: 'Reply from Bob' },
  ] };
  await open(page, inlineDocument([t])); await install(page);
  await frame(page).getByRole('button', { name: 'Delete comment 1', exact: true }).click();
  await expect(frame(page).getByRole('article')).not.toContainText('Initial comment');
  await frame(page).getByRole('button', { name: 'Reply…', exact: true }).click();
  await frame(page).getByLabel('Reply', { exact: true }).fill('Next id');
  await frame(page).getByRole('button', { name: 'Add reply', exact: true }).click();
  await expect(frame(page).getByRole('article')).toContainText('Next id');
  const disk = await savedText(page);
  const json = JSON.parse(/<!--mc:t (.*?)-->/.exec(disk)![1]);
  expect(json.extension).toEqual({ owner: 'external' });
  expect(json.comments.find((c: any) => c.id === 'c1')).toMatchObject({ deleted: true, body: '', extension: 42 });
  expect(json.comments.find((c: any) => c.id === 'c7').parent).toBe('c1');
  expect(json.comments.find((c: any) => c.body === 'Next id').id).toBe('c8');
});

for (const kind of ['duplicate thread ids', 'duplicate comment ids', 'invalid anchor id']) {
  test(`invalid metadata (${kind}) is read-only and leaves disk unchanged`, async ({ page }) => {
    const t = threadFixture(), threads = [t];
    if (kind === 'duplicate thread ids') threads.push(structuredClone(t));
    if (kind === 'duplicate comment ids') t.comments.push({ ...t.comments[0], body: 'Duplicate' });
    if (kind === 'invalid anchor id') t.id = 'bad id!';
    const text = inlineDocument(threads); await open(page, text); await install(page);
    await expect(frame(page).getByRole('alert')).toContainText(/invalid|duplicate/i);
    await expect(frame(page).getByRole('article')).toHaveCount(0);
    await expect(page.locator('#save-file')).toBeDisabled();
    expect(await page.evaluate(() => (window as any).diskText('/workspace/first.md'))).toBe(text);
  });
}

test('overlapping threads are independently removable without corrupting the remaining markers', async ({ page }) => {
  await open(page, '# Review\n\nAlpha beta gamma delta.\n'); await install(page);
  for (const [start, end, body] of [['Alpha', 'gamma', 'Outer'], ['beta', 'delta', 'Overlap']]) {
    await selectRendered(page, start, end);
    await page.getByRole('button', { name: 'Add comment', exact: true }).click();
    await frame(page).getByLabel('Comment', { exact: true }).fill(body);
    await frame(page).getByRole('button', { name: 'Add comment', exact: true }).click();
    await expect(frame(page).getByRole('article').filter({ hasText: body })).toHaveCount(1);
  }
  const card = frame(page).getByRole('article').filter({ hasText: 'Outer' });
  await card.getByRole('button', { name: /^Delete comment thread/ }).click();
  await card.getByRole('button', { name: /^Confirm delete/ }).click();
  await expect(frame(page).getByRole('article')).toHaveCount(1);
  await expect(frame(page).getByRole('article')).toContainText('Overlap');
  const disk = await savedText(page);
  expect(disk.match(/<!--mc:a:/g)).toHaveLength(1);
  expect(disk.match(/<!--mc:\/a:/g)).toHaveLength(1);
  await expect(page.locator('#preview p')).toContainText('Alpha beta gamma delta.');
});

test('stale selection is discarded after source edits rather than being silently reattached', async ({ page }) => {
  await open(page); await install(page); await select(page);
  await page.getByRole('button', { name: 'Add comment', exact: true }).click();
  await frame(page).getByLabel('Comment', { exact: true }).fill('Unsent compose text');
  await page.locator('#toggle-source').click();
  await page.locator('.cm-content').focus(); await page.keyboard.press('Meta+Home'); await page.keyboard.insertText('New prefix\n');
  await expect(frame(page).getByLabel('Comment', { exact: true })).toHaveValue('Unsent compose text');
  await frame(page).getByRole('button', { name: 'Add comment', exact: true }).click();
  await expect(frame(page).getByRole('alert')).toContainText(/select.*again|selection.*changed/i);
  await expect(frame(page).getByRole('article')).toHaveCount(0);
});

test('repeated formatted quotes highlight the selected occurrence rather than the previous one', async ({ page }) => {
  await open(page, '# Review\n\n**Repeat** me. Repeat me. **Repeat** me.\n'); await install(page);
  await selectRendered(page, 'Repeat', 'me', 2);
  const selectedRect = await page.evaluate(() => { const r = getSelection()!.getRangeAt(0).getBoundingClientRect(); return { x: r.x, y: r.y }; });
  await page.getByRole('button', { name: 'Add comment', exact: true }).click();
  await frame(page).getByLabel('Comment', { exact: true }).fill('Third occurrence');
  await frame(page).getByRole('button', { name: 'Add comment', exact: true }).click();
  await expect(frame(page).getByRole('article')).toContainText('Third occurrence');
  await expect(page.locator('[data-decoration-id]').first()).toBeVisible();
  const rect = (await page.locator('[data-decoration-id]').first().boundingBox())!;
  expect(Math.abs(rect.x - selectedRect.x)).toBeLessThan(3);
});

test('cancel compose, blank submits, cancelled reply edits, and cancelled thread deletion do not modify disk', async ({ page }) => {
  await open(page); await install(page); await select(page);
  await page.getByRole('button', { name: 'Add comment', exact: true }).click();
  await frame(page).getByLabel('Comment', { exact: true }).fill('   ');
  await frame(page).getByRole('button', { name: 'Add comment', exact: true }).click();
  await expect(page.locator('#save-file')).toBeDisabled();
  await frame(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(frame(page).locator('#compose')).toBeHidden();
  await compose(page, 'Persisted root'); await expect(frame(page).getByRole('article')).toContainText('Persisted root');
  await savedText(page);
  await frame(page).getByRole('button', { name: 'Edit comment 1', exact: true }).click();
  await frame(page).getByLabel('Edit comment', { exact: true }).fill('Cancelled edit');
  await frame(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await frame(page).getByRole('button', { name: /^Delete comment thread/ }).click();
  await frame(page).getByRole('button', { name: 'Cancel thread deletion', exact: true }).click();
  await expect(frame(page).getByRole('button', { name: /^Confirm delete/ })).toHaveCount(0);
  await expect(frame(page).getByRole('article')).toContainText('Persisted root');
  await expect(frame(page).getByRole('article')).not.toContainText('Cancelled edit');
  await expect(page.locator('#save-file')).toBeDisabled();
});

test('add/edit/reply/resolve changes undo and redo with the document and recover after restart', async ({ page }) => {
  await page.evaluate(() => (window as any).enableRecovery());
  // Without document.save the thread stays a draft, which is what recovery protects.
  await open(page); await install(page, { ...plugin, permissions: plugin.permissions.filter((p: string) => p !== 'document.save') }); await compose(page, 'Recover this thread');
  await expect(frame(page).getByRole('article')).toContainText('Recover this thread');
  await page.locator('#toggle-source').click();
  await page.locator('.cm-content').focus(); await page.keyboard.press('Meta+z');
  await expect(frame(page).getByRole('article')).toHaveCount(0);
  await expect(page.locator('#save-file')).toBeDisabled();
  await page.keyboard.press('Meta+Shift+z');
  await expect(frame(page).getByRole('article')).toContainText('Recover this thread');
  await expect.poll(() => page.evaluate(() => Object.values(JSON.parse(localStorage.getItem('__testSessions') ?? '{}')).some((r: any) => r.data.drafts.some((d: any) => d.text.includes('Recover this thread'))))).toBe(true);
  await page.reload();
  await page.getByRole('button', { name: 'Recover Drafts', exact: true }).click();
  await expect(frame(page).getByRole('article')).toContainText('Recover this thread');
  expect(await page.evaluate(() => (window as any).diskText('/workspace/first.md'))).toBe(initial);
  const disk = await savedText(page); expect(disk).toContain('Recover this thread');
});

test('malformed metadata repair and Refresh restore a usable sidebar with no stale errors', async ({ page }) => {
  await open(page, '# Review\n\n<!--mc:threads:begin-->\n<!--mc:t broken-->\n<!--mc:threads:end-->\n'); await install(page);
  await expect(frame(page).getByRole('alert')).toContainText('JSON');
  await frame(page).getByRole('combobox', { name: 'Filter comments' }).selectOption('all');
  await page.locator('#toggle-source').click();
  await page.locator('.cm-content').focus(); await page.keyboard.press('Meta+a'); await page.keyboard.insertText(initial);
  await frame(page).getByRole('button', { name: 'Refresh comments', exact: true }).click();
  await expect(frame(page).getByRole('alert')).toBeHidden();
  await page.locator('#read-mode').click();
  await compose(page, 'After repair'); await expect(frame(page).getByRole('article')).toContainText('After repair');
});

test('read-only and empty tabs do not retain another file’s interactive threads', async ({ page }) => {
  await open(page); await install(page); await compose(page, 'File specific');
  await expect(frame(page).getByRole('article')).toContainText('File specific');
  await page.evaluate(() => { const w = window as any; w.changeDisk('/workspace/plain.txt', 'Read only'); w.emitNative('fs-changed', ['/workspace/plain.txt']); });
  await page.getByRole('treeitem', { name: 'plain.txt', exact: true }).click();
  await expect(frame(page).getByRole('article')).toHaveCount(0);
  await expect(frame(page).getByRole('alert')).toContainText('available Markdown document');
  await page.getByRole('tab', { name: /first.md/ }).click();
  await expect(frame(page).getByRole('article')).toContainText('File specific');
  await page.keyboard.press('Meta+t'); await expect(page.locator('.plugin-sidebar')).toHaveCount(0);
});

test('resolved threads can reveal offscreen quotes without leaving resolved highlights painted', async ({ page }) => {
  const t = { ...threadFixture(), status: 'resolved' };
  const prose = 'Before.\n\n'.repeat(90) + '<!--mc:a:a1-->Select this text<!--mc:/a:a1--> for feedback.';
  await open(page, inlineDocument([t], prose)); await install(page);
  await frame(page).getByRole('combobox', { name: 'Filter comments' }).selectOption('resolved');
  await expect(frame(page).getByRole('article')).toHaveCount(1);
  await expect(page.locator('[data-decoration-id]')).toHaveCount(0);
  await frame(page).getByRole('button', { name: 'Go to quoted text', exact: true }).click();
  await expect.poll(() => page.locator('#preview').evaluate(el => el.scrollTop)).toBeGreaterThan(500);
  await expect(page.locator('[data-decoration-id]')).toHaveCount(0);
  await expect(frame(page).getByRole('alert')).toBeHidden();
});

for (const newline of ['\n', '\r\n']) {
  test(`whole fenced block anchors preserve code rendering and deletion restores source (${JSON.stringify(newline)})`, async ({ page }) => {
    const text = '# Review\n\n```js\nconst value = 42;\n```\n'.replace(/\n/g, newline);
    await open(page, text); await install(page); await page.locator('#toggle-source').click();
    const editor = page.locator('.cm-content'); await editor.focus(); await page.keyboard.press('Meta+Home');
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Home');
    await page.keyboard.press('Meta+Shift+End');
    await page.getByRole('button', { name: 'Add comment', exact: true }).click();
    await frame(page).getByLabel('Comment', { exact: true }).fill('Code block review');
    await frame(page).getByRole('button', { name: 'Add comment', exact: true }).click();
    await expect(frame(page).getByRole('article')).toContainText('Code block review');
    await page.locator('#read-mode').click();
    await expect(page.locator('#preview pre code')).toHaveText('const value = 42;\n');
    await frame(page).getByRole('button', { name: /^Delete comment thread/ }).click();
    await frame(page).getByRole('button', { name: /^Confirm delete/ }).click();
    await expect(frame(page).getByRole('article')).toHaveCount(0);
    expect(await savedText(page)).toBe(text);
  });
}

test('replies and edits retain their draft, focus and selection through background source updates', async ({ page }) => {
  await open(page); await install(page); await compose(page, 'Root');
  await frame(page).getByLabel('Reply', { exact: true }).fill('Reply draft');
  await frame(page).getByRole('button', { name: 'Edit comment 1', exact: true }).click();
  await frame(page).getByLabel('Edit comment', { exact: true }).fill('Root edit draft');
  await frame(page).getByLabel('Reply', { exact: true }).focus();
  await frame(page).getByRole('button', { name: 'Refresh comments', exact: true }).click();
  await expect(frame(page).getByLabel('Edit comment', { exact: true })).toHaveValue('Root edit draft');
  await expect(frame(page).getByLabel('Reply', { exact: true })).toHaveValue('Reply draft');
  await frame(page).getByLabel('Reply', { exact: true }).fill('Send reply without dropping edit');
  await frame(page).getByRole('button', { name: 'Add reply', exact: true }).click();
  await expect(frame(page).getByLabel('Edit comment', { exact: true })).toHaveValue('Root edit draft');
  await expect(frame(page).getByLabel('Reply', { exact: true })).toHaveValue('');
});

test('uninstall/reinstall leaves persisted comments intact and never saves automatically', async ({ page }) => {
  await open(page); await install(page); await compose(page, 'Survive uninstall');
  await expect(frame(page).getByRole('article')).toContainText('Survive uninstall');
  const disk = await savedText(page);
  await page.evaluate(() => (window as any).nativeMenu('manage-plugins'));
  await page.getByRole('button', { name: 'Remove Markdown Collaboration', exact: true }).click();
  await page.getByRole('button', { name: 'Remove plugin', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.plugin-sidebar')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).diskText('/workspace/first.md'))).toBe(disk);
  await install(page); await expect(frame(page).getByRole('article')).toContainText('Survive uninstall');
  await expect(page.locator('#save-file')).toBeDisabled();
});

test('long external authors, quotes, and comments remain within the sidebar and pass WCAG checks', async ({ page }) => {
  const t = threadFixture(); t.comments[0].author = 'Reviewer'.repeat(60); t.comments[0].body = 'UnbrokenText'.repeat(200);
  await page.setViewportSize({ width: 600, height: 600 });
  await open(page, inlineDocument([t])); await install(page);
  await expect(frame(page).getByRole('article')).toContainText('UnbrokenText');
  expect(await frame(page).locator('body').evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect(results.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) })), colorScheme).toEqual([]);
  }
});

test('orphaned threads keep replies and can be deleted without leaving dangling anchor markers', async ({ page }) => {
  await open(page, inlineDocument([threadFixture()], '<!--mc:a:a1-->Content was removed.'));
  await install(page); await expect(frame(page).getByRole('article')).toContainText('Source location unavailable');
  await frame(page).getByRole('button', { name: 'Reply…', exact: true }).click();
  await frame(page).getByLabel('Reply', { exact: true }).fill('Retained discussion');
  await frame(page).getByRole('button', { name: 'Add reply', exact: true }).click();
  await expect(frame(page).getByRole('article')).toContainText('Retained discussion');
  await frame(page).getByRole('button', { name: /^Delete comment thread/ }).click();
  await frame(page).getByRole('button', { name: /^Confirm delete/ }).click();
  await expect(frame(page).getByRole('article')).toHaveCount(0);
  const disk = await savedText(page); expect(disk).not.toContain('<!--mc:a:'); expect(disk).not.toContain('<!--mc:t ');
});

test('deleting a thread never removes literal anchor examples in a code fence', async ({ page }) => {
  const sample = '```html\n<!--mc:a:a1-->Example<!--mc:/a:a1-->\n```\n\n';
  await open(page, inlineDocument([threadFixture()], sample + '<!--mc:a:a1-->Select this text<!--mc:/a:a1--> for feedback.')); await install(page);
  await expect(frame(page).getByRole('article')).toContainText('Initial comment');
  await frame(page).getByRole('button', { name: /^Delete comment thread/ }).click();
  await frame(page).getByRole('button', { name: /^Confirm delete/ }).click();
  await expect(frame(page).getByRole('article')).toHaveCount(0);
  const disk = await savedText(page); expect(disk).toContain(sample); expect(disk).not.toContain('<!--mc:t ');
});

test('rapid double-click submission is serialized into one comment', async ({ page }) => {
  await open(page); await install(page); await select(page); await page.getByRole('button', { name: 'Add comment', exact: true }).click();
  await frame(page).getByLabel('Comment', { exact: true }).fill('Exactly one');
  await frame(page).locator('#comment-form').evaluate(form => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  await expect(frame(page).getByRole('article')).toHaveCount(1);
  const disk = await savedText(page); expect(disk.match(/Exactly one/g)).toHaveLength(1);
});

for (const [name, text, start, end, nth, before, marked] of [
  ['table repeated cells', '# Review\n\n| Left | Right |\n| --- | --- |\n| Same | Same |\n', 'Same', 'Same', 1, '| Same | ', 'Same'],
  ['Unicode and entities', '# Review\n\nA caf&eacute; &amp; tea with 你好 🎉.\n', 'café', 'tea', 0, 'A ', 'caf&eacute; &amp; tea'],
  ['inline code', '# Review\n\nA `const x = 1` example.\n', 'const x', '= 1', 0, 'A ', '`const x = 1`'],
  ['reference link', '# Review\n\nA [reference][ref] here.\n\n[ref]: https://example.com\n', 'reference', 'reference', 0, 'A [', 'reference'],
  ['task list', '# Review\n\n- [ ] First task\n- [x] Second task\n', 'Second', 'task', 0, '- [x] ', 'Second task'],
] as const) {
  test(`rendered selections anchor without changing visible content: ${name}`, async ({ page }) => {
    await open(page, text); await install(page);
    await selectRendered(page, start, end, nth);
    await page.getByRole('button', { name: 'Add comment', exact: true }).click();
    await frame(page).getByLabel('Comment', { exact: true }).fill(`Review ${name}`);
    await frame(page).getByRole('button', { name: 'Add comment', exact: true }).click();
    await expect(frame(page).getByRole('article')).toContainText(`Review ${name}`);
    const disk = await savedText(page);
    const prefix = disk.split('<!--mc:a:')[0]; expect(prefix.endsWith(before)).toBe(true);
    const content = /<!--mc:a:[a-z0-9]+-->([^]*?)<!--mc:\/a:/.exec(disk)![1]; expect(content).toBe(marked);
  });
}

for (const action of ['resolve', 'delete', 'reply']) {
  test(`cancelled ${action} approval preserves the thread and any unsent text`, async ({ page }) => {
    await open(page, inlineDocument([threadFixture()]));
    await install(page, { ...plugin, permissions: [...plugin.permissions.filter((p: string) => !['document.write', 'document.save'].includes(p)), 'document.propose'] });
    await expect(frame(page).getByRole('article')).toContainText('Initial comment');
    await page.evaluate(() => { (window as any).config.confirm = false; });
    if (action === 'resolve') await frame(page).getByRole('button', { name: 'Resolve', exact: true }).click();
    if (action === 'delete') {
      await frame(page).getByRole('button', { name: /^Delete comment thread/ }).click();
      await frame(page).getByRole('button', { name: /^Confirm delete/ }).click();
    }
    if (action === 'reply') {
      await frame(page).getByRole('button', { name: 'Reply…', exact: true }).click();
      await frame(page).getByLabel('Reply', { exact: true }).fill('Retry this reply');
      await frame(page).getByRole('button', { name: 'Add reply', exact: true }).click();
    }
    await expect(frame(page).getByRole('alert')).toContainText('Edit cancelled');
    await expect(frame(page).getByRole('article')).toContainText('Initial comment');
    await expect(frame(page).getByRole('heading', { name: 'Open comment', exact: true })).toBeVisible();
    if (action === 'reply') await expect(frame(page).getByLabel('Reply', { exact: true })).toHaveValue('Retry this reply');
    await expect(page.locator('#save-file')).toBeDisabled();
  });
}

test('many threads can be filtered, resolved, reopened and saved without losing other threads', async ({ page }) => {
  const threads = Array.from({ length: 60 }, (_, i) => ({ ...threadFixture(), id: i.toString(36), status: i % 2 ? 'open' : 'resolved', comments: [{ ...threadFixture().comments[0], body: `Thread ${i}` }] }));
  const prose = threads.map(t => `Paragraph <!--mc:a:${t.id}-->quote ${t.id}<!--mc:/a:${t.id}-->.`).join('\n\n');
  await open(page, inlineDocument(threads, prose)); await install(page);
  await expect(frame(page).getByRole('article')).toHaveCount(30);
  await frame(page).getByRole('combobox', { name: 'Filter comments' }).selectOption('all');
  await expect(frame(page).getByRole('article')).toHaveCount(60);
  await frame(page).getByRole('button', { name: 'Reopen', exact: true }).first().click();
  await expect(frame(page).getByRole('article')).toHaveCount(31);
  await frame(page).getByRole('combobox', { name: 'Filter comments' }).selectOption('all');
  const disk = await savedText(page); expect(disk.match(/<!--mc:t /g)).toHaveLength(60);
  await expect(frame(page).getByRole('alert')).toBeHidden();
});

test('the released archive contains exactly the plugin sources', () => {
  const entries = readZip(new Uint8Array(archive));
  expect([...entries.keys()].sort()).toEqual(['LICENSE', 'README.md', 'plugin.json', 'view.html', 'view.js']);
  for (const [name, data] of entries) expect(Buffer.from(data).equals(fs.readFileSync(name === 'LICENSE' ? path.join(repo, 'LICENSE') : path.join(source, name))), name).toBe(true);
  expect(plugin.views![0].code).toBe(fs.readFileSync(path.join(source, 'view.js'), 'utf8'));
});

test('undoing an automatically saved comment is an unsaved change, not a silent write', async ({ page }) => {
  await open(page); await install(page); await compose(page, 'Undo me');
  await expect(frame(page).getByRole('article')).toContainText('Undo me');
  const disk = () => page.evaluate(() => (window as any).diskText('/workspace/first.md'));
  expect(await disk()).toContain('Undo me');
  await page.locator('#toggle-source').click();
  await page.locator('.cm-content').focus(); await page.keyboard.press('Meta+z');
  await expect(frame(page).getByRole('article')).toHaveCount(0);
  await expect(page.locator('#save-file')).toBeEnabled();
  expect(await disk()).toContain('Undo me');
});

test('typing at the end of a commented document keeps comments working', async ({ page }) => {
  await open(page); await install(page); await compose(page, 'First note');
  await expect(frame(page).getByRole('article')).toContainText('First note');
  await page.locator('#toggle-source').click();
  await page.locator('.cm-content').click(); await page.keyboard.press('Meta+End'); await page.keyboard.type('Written last.');
  await expect(frame(page).getByRole('article')).toContainText('First note');
  await expect(frame(page).getByRole('alert')).toBeHidden();
  await page.locator('#save-file').click(); await expect(page.locator('#save-file')).toBeDisabled();
  await page.locator('.cm-line').filter({ hasText: 'Written last.' }).last().evaluate(line => {
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT); let node: Node | null;
    while ((node = walker.nextNode()) && !node.textContent!.includes('Written last.')) { /* skip */ }
    const at = node!.textContent!.indexOf('Written last.'), range = document.createRange(); range.setStart(node!, at); range.setEnd(node!, at + 7);
    const selection = getSelection()!; selection.removeAllRanges(); selection.addRange(range);
  });
  await page.getByRole('button', { name: 'Add comment', exact: true }).click();
  await frame(page).getByLabel('Comment', { exact: true }).fill('Second note');
  await frame(page).getByRole('button', { name: 'Add comment', exact: true }).click();
  await expect(frame(page).getByRole('article')).toHaveCount(2);
  const disk = await page.evaluate(() => (window as any).diskText('/workspace/first.md')) as string;
  expect(disk).toMatch(/feedback\.\n\n<!--mc:a:(\w+)-->\nWritten<!--mc:\/a:\1--> last\.\n\n<!--mc:threads:begin-->\n[^]*<!--mc:threads:end-->\n$/);
});
