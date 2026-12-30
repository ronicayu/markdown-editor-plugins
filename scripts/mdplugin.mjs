#!/usr/bin/env node
// mdplugin: validate and pack Markdown Editor plugin folders into .mdplugin archives.
//
//   node scripts/mdplugin.mjs validate plugins/<name>
//   node scripts/mdplugin.mjs pack plugins/<name> [--out dist]
//   node scripts/mdplugin.mjs pack --all [--out dist]
//   node scripts/mdplugin.mjs index <marketplace.json> <archive.mdplugin> --url <download-url> [--name <marketplace name>]
//   node scripts/mdplugin.mjs validate-index <marketplace.json>
//
// Requires Node.js 22.2+ (zlib.crc32). No dependencies.
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

// Mirrors the editor's API v1 rules (Markdown Editor src/plugin-manifest.ts).
export const PERMISSIONS = ['document.read', 'document.propose', 'document.write', 'document.save', 'document.selection', 'document.decorate', 'ui.view'];
const LIMITS = { entries: 200, entry: 512 * 1024, total: 2 * 1024 * 1024, archive: 2 * 1024 * 1024, resolved: 256 * 1024, code: 100000 };
const SKIP = new Set(['node_modules', 'dist', '.DS_Store']);

async function files(dir, prefix = '') {
  const out = [];
  for (const entry of (await readdir(path.join(dir, prefix), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith('.') || SKIP.has(entry.name) || /\.(spec|test)\.[cm]?[jt]s$/.test(entry.name)) continue;
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...await files(dir, name)); else if (entry.isFile()) out.push(name);
  }
  return out;
}

export async function validate(dir) {
  const errors = [], err = message => errors.push(message);
  const list = await files(dir);
  let manifest;
  try { manifest = JSON.parse(await readFile(path.join(dir, 'plugin.json'), 'utf8')); } catch (e) { return { errors: [`plugin.json: ${e.message}`], files: list }; }
  const text = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
  const m = manifest;
  if (m.apiVersion !== 1) err('apiVersion must be 1.');
  if (!text(m.id, 100) || !/^[a-z0-9]+(?:[.-][a-z0-9]+)+$/.test(m.id)) err('id must look like "publisher.plugin-name" (lowercase, dots or dashes).');
  if (!text(m.name, 80)) err('name is required (max 80 characters).');
  if (!text(m.version, 40)) err('version is required.');
  if (typeof m.description !== 'string' || m.description.length > 1000) err('description must be a string (max 1000 characters).');
  if (!Array.isArray(m.permissions) || m.permissions.some(p => !PERMISSIONS.includes(p))) err(`permissions must be drawn from: ${PERMISSIONS.join(', ')}.`);
  if (!Array.isArray(m.commands) || m.commands.length > 20) err('commands must be an array (max 20); use [] for view-only plugins.');
  const views = m.views ?? [];
  if (!Array.isArray(views) || views.length > 10) err('views must be an array (max 10).');
  const perms = Array.isArray(m.permissions) ? m.permissions : [];
  if (perms.includes('document.save') && !perms.includes('document.write')) err('document.save requires document.write permission.');
  const sources = {};
  const source = async (file, where) => {
    if (typeof file !== 'string' || !file) return err(`${where} must name a file.`);
    if (!list.includes(file.replace(/^\.\//, ''))) return err(`${where}: "${file}" does not exist in the plugin folder.`);
    const content = await readFile(path.join(dir, file), 'utf8');
    if (content.length > LIMITS.code) err(`${where}: "${file}" exceeds ${LIMITS.code} characters.`);
    sources[file] = content;
  };
  for (const [i, c] of (Array.isArray(m.commands) ? m.commands : []).entries()) {
    if (!text(c?.id, 80) || !/^[a-z0-9.-]+$/.test(c.id)) err(`commands[${i}].id is invalid.`);
    if (!text(c?.title, 100)) err(`commands[${i}].title is required.`);
    if ('code' in (c ?? {})) err(`commands[${i}]: use "scriptFile" in a package folder, not inline "code".`);
    await source(c?.scriptFile, `commands[${i}].scriptFile`);
  }
  for (const [i, v] of (Array.isArray(views) ? views : []).entries()) {
    if (!text(v?.id, 80) || !/^[a-z0-9.-]+$/.test(v.id)) err(`views[${i}].id is invalid.`);
    if (!text(v?.title, 100)) err(`views[${i}].title is required.`);
    if ('html' in (v ?? {}) || 'code' in (v ?? {})) err(`views[${i}]: use "htmlFile"/"scriptFile", not inline "html"/"code".`);
    await source(v?.htmlFile, `views[${i}].htmlFile`); await source(v?.scriptFile, `views[${i}].scriptFile`);
    if (v?.placement !== undefined && !['dialog', 'sidebar'].includes(v.placement)) err(`views[${i}].placement must be "dialog" or "sidebar".`);
    if (v?.autoOpen && v.placement !== 'sidebar') err(`views[${i}]: only sidebar views can autoOpen.`);
    if (v?.selectionTitle !== undefined && !text(v.selectionTitle, 100)) err(`views[${i}].selectionTitle is invalid.`);
    if (v?.selectionTitle && !perms.includes('document.selection')) err(`views[${i}].selectionTitle requires the document.selection permission.`);
  }
  if (views.length && !perms.includes('ui.view')) err('views require the ui.view permission.');
  if (Array.isArray(m.commands) && !m.commands.length && !views.length) err('a plugin must contribute a command or a view.');
  for (const [key, items] of [['command', m.commands], ['view', views]]) if (Array.isArray(items) && new Set(items.map(x => x?.id)).size !== items.length) err(`duplicate ${key} ids.`);
  // Size of the resolved manifest the editor stores after installation.
  const resolved = JSON.stringify({ ...m, commands: (m.commands ?? []).map(({ scriptFile, ...c }) => ({ ...c, code: sources[scriptFile] ?? '' })),
    views: views.map(({ htmlFile, scriptFile, ...v }) => ({ ...v, html: sources[htmlFile] ?? '', code: sources[scriptFile] ?? '' })) });
  if (resolved.length > LIMITS.resolved) err(`installed size ${resolved.length} exceeds ${LIMITS.resolved} characters.`);
  if (list.length > LIMITS.entries) err(`more than ${LIMITS.entries} files.`);
  let total = 0;
  for (const file of list) { const { size } = await stat(path.join(dir, file)); total += size; if (size > LIMITS.entry) err(`"${file}" exceeds 512 KB.`); }
  if (total > LIMITS.total) err('plugin folder exceeds 2 MB.');
  return { errors, manifest, files: list };
}

// Deterministic zip: fixed timestamps and sorted paths, so identical sources give identical bytes.
export function zip(entries) {
  const local = [], central = []; let offset = 0;
  for (const { name, data } of entries) {
    const packed = deflateRawSync(data, { level: 9 }), file = Buffer.from(name), header = Buffer.alloc(30), entry = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x0800, 6); header.writeUInt16LE(8, 8);
    header.writeUInt16LE(0x21, 12); header.writeUInt32LE(crc32(data), 14); header.writeUInt32LE(packed.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(file.length, 26);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); header.copy(entry, 6, 4, 28); entry.writeUInt32LE((0o100644 << 16) >>> 0, 38); entry.writeUInt32LE(offset, 42);
    local.push(header, file, packed); central.push(entry, file); offset += 30 + file.length + packed.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

export async function pack(dir, out = 'dist') {
  const result = await validate(dir);
  if (result.errors.length) throw new Error(`${dir} is invalid:\n  - ${result.errors.join('\n  - ')}`);
  const entries = await Promise.all(result.files.map(async name => ({ name, data: await readFile(path.join(dir, name)) })));
  // Ship the license with the plugin: the folder's own, else the nearest one above it.
  if (!result.files.includes('LICENSE')) {
    for (let at = path.resolve(dir, '..'); ; at = path.dirname(at)) {
      const data = await readFile(path.join(at, 'LICENSE')).catch(() => null);
      if (data) { entries.push({ name: 'LICENSE', data }); entries.sort((a, b) => a.name.localeCompare(b.name)); break; }
      if (at === path.dirname(at)) break;
    }
  }
  const archive = zip(entries);
  if (archive.length > LIMITS.archive) throw new Error(`${dir}: archive exceeds 2 MB.`);
  await mkdir(out, { recursive: true });
  const target = path.join(out, `${path.basename(path.resolve(dir))}-${result.manifest.version}.mdplugin`);
  const sha256 = createHash('sha256').update(archive).digest('hex');
  await writeFile(target, archive); await writeFile(`${target}.sha256`, `${sha256}  ${path.basename(target)}\n`);
  return { target, sha256, manifest: result.manifest };
}

// Reads a .mdplugin (zip) into a map of path → bytes. Enough for the archives
// `zip` writes and for folders zipped by hand; the editor's reader is stricter.
export function unzip(archive) {
  const files = new Map();
  let end = -1;
  for (let i = archive.length - 22; i >= Math.max(0, archive.length - 65557); i--) if (archive.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error('not a zip archive.');
  let at = archive.readUInt32LE(end + 16);
  for (let i = archive.readUInt16LE(end + 10); i > 0; i--) {
    if (archive.readUInt32LE(at) !== 0x02014b50) throw new Error('corrupt zip directory.');
    const method = archive.readUInt16LE(at + 10), packed = archive.readUInt32LE(at + 20), nameLength = archive.readUInt16LE(at + 28);
    const local = archive.readUInt32LE(at + 42), name = archive.toString('utf8', at + 46, at + 46 + nameLength);
    at += 46 + nameLength + archive.readUInt16LE(at + 30) + archive.readUInt16LE(at + 32);
    if (name.endsWith('/')) continue;
    const data = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28), raw = archive.subarray(data, data + packed);
    files.set(name, method === 8 ? inflateRawSync(raw) : Buffer.from(raw));
  }
  return files;
}

// --- Marketplaces -----------------------------------------------------------
// A marketplace is one JSON file listing plugins the editor can install:
//
//   { "marketplaceVersion": 1, "name": "…", "description": "…",
//     "plugins": [{ "id", "name", "version", "description", "permissions",
//                   "url": "https://…/x.mdplugin", "sha256": "<hex>", "homepage"? }] }
//
// The editor downloads `url`, refuses it unless its SHA-256 matches, and checks
// the package's own id and version against the entry. Mirrors the editor's
// rules (Markdown Editor src/marketplace.ts).
export const MARKETPLACE_LIMITS = { plugins: 200, name: 80, description: 1000, url: 2000 };

export function validateMarketplace(m) {
  const errors = [], err = message => errors.push(message);
  const text = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
  const https = v => { try { return typeof v === 'string' && v.length <= MARKETPLACE_LIMITS.url && new URL(v).protocol === 'https:'; } catch { return false; } };
  if (!m || typeof m !== 'object' || Array.isArray(m)) return ['the marketplace must be a JSON object.'];
  if (m.marketplaceVersion !== 1) err('marketplaceVersion must be 1.');
  if (!text(m.name, MARKETPLACE_LIMITS.name)) err(`name is required (max ${MARKETPLACE_LIMITS.name} characters).`);
  if (m.description !== undefined && (typeof m.description !== 'string' || m.description.length > MARKETPLACE_LIMITS.description)) err('description must be a string.');
  if (!Array.isArray(m.plugins) || m.plugins.length > MARKETPLACE_LIMITS.plugins) return [...errors, `plugins must be an array (max ${MARKETPLACE_LIMITS.plugins}).`];
  for (const [i, p] of m.plugins.entries()) {
    const at = `plugins[${i}]`;
    if (!text(p?.id, 100) || !/^[a-z0-9]+(?:[.-][a-z0-9]+)+$/.test(p.id)) err(`${at}.id is invalid.`);
    if (!text(p?.name, 80)) err(`${at}.name is required.`);
    if (!text(p?.version, 40)) err(`${at}.version is required.`);
    if (typeof p?.description !== 'string' || p.description.length > 1000) err(`${at}.description must be a string.`);
    if (!Array.isArray(p?.permissions) || p.permissions.some(x => !PERMISSIONS.includes(x))) err(`${at}.permissions must be drawn from: ${PERMISSIONS.join(', ')}.`);
    if (!https(p?.url)) err(`${at}.url must be an https:// address.`);
    if (typeof p?.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(p.sha256)) err(`${at}.sha256 must be 64 lowercase hex digits.`);
    if (p?.homepage !== undefined && !https(p.homepage)) err(`${at}.homepage must be an https:// address.`);
  }
  if (Array.isArray(m.plugins) && new Set(m.plugins.map(p => p?.id)).size !== m.plugins.length) err('duplicate plugin ids.');
  return errors;
}

// Adds a packaged plugin to a marketplace file, or replaces its entry. The
// entry is read from the archive itself, so it describes exactly the bytes at `url`.
export async function addToMarketplace(file, archivePath, url, { name, description, homepage } = {}) {
  const archive = await readFile(archivePath);
  const entries = unzip(archive), root = entries.has('plugin.json') ? '' : `${[...entries.keys()][0]?.split('/')[0]}/`;
  const manifest = JSON.parse(entries.get(`${root}plugin.json`)?.toString('utf8') ?? 'null');
  if (!manifest?.id) throw new Error(`${archivePath} has no plugin.json.`);
  const existing = await readFile(file, 'utf8').then(JSON.parse, error => { if (error.code === 'ENOENT') return null; throw error; });
  const marketplace = existing ?? { marketplaceVersion: 1, name: name ?? 'Plugins', plugins: [] };
  if (name) marketplace.name = name;
  if (description) marketplace.description = description;
  const entry = {
    id: manifest.id, name: manifest.name, version: manifest.version, description: manifest.description ?? '',
    permissions: manifest.permissions ?? [], url, sha256: createHash('sha256').update(archive).digest('hex'),
    ...(homepage ? { homepage } : {}),
  };
  const plugins = [...(marketplace.plugins ?? []).filter(p => p.id !== entry.id), entry].sort((a, b) => a.name.localeCompare(b.name));
  const { marketplaceVersion, name: title, description: about, plugins: _, ...rest } = marketplace;
  const result = { marketplaceVersion, name: title, ...(about ? { description: about } : {}), ...rest, plugins };
  const errors = validateMarketplace(result);
  if (errors.length) throw new Error(`${file} would be invalid:\n  - ${errors.join('\n  - ')}`);
  await mkdir(path.dirname(path.resolve(file)), { recursive: true });
  await writeFile(file, `${JSON.stringify(result, null, 2)}\n`);
  return entry;
}

function option(args, flag) {
  const at = args.indexOf(flag);
  return at >= 0 ? args.splice(at, 2)[1] : undefined;
}

async function main([command, ...args]) {
  if (command === 'index') {
    const url = option(args, '--url'), name = option(args, '--name'), description = option(args, '--description'), homepage = option(args, '--homepage');
    const [file, archive] = args;
    if (!file || !archive || !url) { console.error('usage: mdplugin.mjs index <marketplace.json> <archive.mdplugin> --url <download-url> [--name <name>] [--description <text>] [--homepage <url>]'); process.exit(2); }
    try { const entry = await addToMarketplace(file, archive, url, { name, description, homepage }); console.log(`${file}: ${entry.id} ${entry.version}`); }
    catch (error) { console.error(String(error.message ?? error)); process.exit(1); }
    return;
  }
  if (command === 'validate-index') {
    const [file] = args;
    if (!file) { console.error('usage: mdplugin.mjs validate-index <marketplace.json>'); process.exit(2); }
    let errors;
    try { errors = validateMarketplace(JSON.parse(await readFile(file, 'utf8'))); } catch (error) { errors = [String(error.message ?? error)]; }
    if (errors.length) { console.error(`✗ ${file}\n  - ${errors.join('\n  - ')}`); process.exit(1); }
    console.log(`✓ ${file}`);
    return;
  }
  const outAt = args.indexOf('--out'), out = outAt >= 0 ? args.splice(outAt, 2)[1] : 'dist';
  const dirs = args.includes('--all') ? (await readdir('plugins', { withFileTypes: true })).filter(d => d.isDirectory()).map(d => path.join('plugins', d.name)) : args;
  if (!['validate', 'pack'].includes(command) || !dirs.length) { console.error('usage: mdplugin.mjs validate|pack <plugin-dir...> | --all [--out dist]'); process.exit(2); }
  let failed = false;
  for (const dir of dirs) {
    try {
      if (command === 'validate') {
        const { errors } = await validate(dir);
        if (errors.length) { failed = true; console.error(`✗ ${dir}\n  - ${errors.join('\n  - ')}`); } else console.log(`✓ ${dir}`);
      } else { const { target, sha256 } = await pack(dir, out); console.log(`${target}  sha256:${sha256}`); }
    } catch (error) { failed = true; console.error(String(error.message ?? error)); }
  }
  process.exit(failed ? 1 : 0);
}
if (import.meta.url === `file://${process.argv[1]}`) await main(process.argv.slice(2));
