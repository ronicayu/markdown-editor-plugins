# Markdown Editor plugin API (v1)

This is the reference for plugin authors. Markdown Editor provides commands, floating selection-action slots, isolated plugin-owned dialogs and docked sidebars, document range decorations and navigation, and permission-controlled document edits. It does not interpret plugin-specific formats such as comments or threads; those belong to plugins.

The host does not provide a marketplace, signature verification, automatic plugin updates, native plugin access, a credential service or an AI provider.

## Installing a plugin

Choose **Plugins → Manage Plugins…** in the macOS menu bar (or **Manage Plugins…** in the command palette), select **Install plugin package**, pick a `.mdplugin` file, review its permissions, and approve. Installed plugins persist across launches and can be disabled or removed from the same window. Replacing a plugin requires approving its permissions again. Plugin IDs and publisher names are self-declared, not verified.

## Example: collaborate with an external AI (AI Review plugin)

Ask an AI that can edit your file to append a suggestion in this format:

```html
<!--mdview-suggestion
{"original":"Unique existing text", "replacement":"Suggested text", "reason":"Why this helps"}
-->
```

The original must occur exactly once before the comment. The AI Review command proposes replacing it and removing the comment. It processes one suggestion per run and refuses ambiguous matches. This is a new example format, not a markdown-collab-plugin compatibility layer. Existing file-change reconciliation still applies: clean files refresh; unsaved drafts are protected from external edits.

## Startup loading

Plugin packages are not read during core startup. After document/session restoration finishes, the host allows two animation frames for the document to paint, then reads installed packages during idle time (with a 1.5-second idle timeout). Plugin UI is dynamically imported only for enabled views or when configuration is requested. Disabled plugins never execute or fetch their UI.

Choosing **Plugins → Manage Plugins…** explicitly loads configuration immediately, even before the scheduled idle task. A later idle callback is idempotent and does not reload the registry or close the manager. A small SDK/store and generic document integration remain part of the core; plugin loading is deferred, not the entire host removed from startup.

## Package formats

**`.mdplugin` archive (recommended).** A zip file with `plugin.json` at the top level, or inside a single top-level folder. Views and commands name their source files instead of embedding them:

```text
my-plugin.mdplugin
  plugin.json
  view.html
  view.js
```

```json
{
  "apiVersion": 1, "id": "example.my-plugin", "name": "My Plugin", "version": "0.1.0",
  "description": "A locally installed plugin.", "permissions": ["ui.view"], "commands": [],
  "views": [{ "id": "main", "title": "My view", "htmlFile": "view.html", "scriptFile": "view.js" }]
}
```

Commands use `"scriptFile"` in place of `"code"`. Paths are relative to `plugin.json`. Files that are not referenced, such as a README, are ignored. Use `node scripts/mdplugin.mjs pack plugins/<name>` from this repository, or any zip tool, for example `cd my-plugin && zip -r ../my-plugin.mdplugin .`.

The editor reads archives in memory and never extracts them to disk. It accepts stored and deflate entries and rejects:
- archives over 2 MB, more than 200 entries, any file over 512 KB, or more than 2 MB in total;
- absolute paths, `..` segments, backslashes, and duplicate paths;
- encrypted, zip64, and multi-disk archives;
- entries that fail their CRC check, references to missing files, and files that are not UTF-8.

`__MACOSX/` and `.DS_Store` entries are ignored. After the referenced files are resolved, the result is validated exactly like a single-file package below, including the 256 KB limit. In API v1 a view still runs one HTML file and one script, so additional modules or assets inside the archive are not loadable at runtime yet.

**Single-file `.mdplugin.json` (legacy).** One UTF-8 JSON file, at most 256 KB, with sources inlined as `code` and `html` strings. It remains supported but is not recommended for new plugins.

## Package API

The single-file form of a package looks like this:

```json
{
  "apiVersion": 1,
  "id": "example.my-plugin",
  "name": "My Plugin",
  "version": "0.1.0",
  "description": "A locally installed plugin.",
  "permissions": ["document.read", "document.propose"],
  "commands": [
    {
      "id": "greet",
      "title": "Suggest a greeting",
      "code": "return { message: 'Insert a greeting?', edits: [{ from: 0, to: 0, insert: 'Hello!\\n\\n' }] };"
    }
  ]
}
```

`code` is the body of an async function receiving `api`:

- With `document.read`, `api.document` contains `{ path, text }`, captured from the active document, including its unsaved draft. Otherwise it is `null`.
- Return `{ message: string, edits: Array<{ from, to, insert }> }`. Return an empty edits array for an informational result.
- `document.propose` is required for nonempty edits.
- Offsets are zero-based UTF-16 offsets into the captured text, including both characters of CRLF. Ranges are half-open, sorted, and nonoverlapping.
- A message is at most 10,000 characters; at most 100 edits are allowed, with total inserted text limited to 1,000,000 characters.

Commands run only when the user selects them in the Plugins dialog. They are not background activation hooks or command-palette contributions in API v1. A fresh worker is created per invocation and terminated after completion or a 10-second timeout. There is no persistent plugin process or plugin-specific storage API.

## Plugin-owned views and selection actions

Packages may add `views` (up to 10), with `commands: []` for a view-only plugin:

```json
{
  "id": "my-view",
  "title": "My view",
  "selectionTitle": "Do something with selection",
  "placement": "sidebar",
  "autoOpen": true,
  "html": "<h1>My plugin interface</h1><div id=\"content\"></div>",
  "code": "const doc = await api.documents.snapshot(); document.getElementById('content').textContent = doc.text;"
}
```

Each view requires `ui.view`. A `selectionTitle` additionally requires `document.selection`; the host displays that action when text is selected. Clicking it opens the plugin view with a captured selection (or sends a selection event to an already-running view). `placement` defaults to `dialog`; `sidebar` docks the view beside the document. Sidebar views may opt into `autoOpen` when a document is available. The host adds a tab-bar toggle for each sidebar view. Neither the action label nor its behavior is hardcoded in the editor.

A view owns its HTML, CSS, and JavaScript. `code` is an async function body receiving this generic API:

- `api.context.selection`: `{ path, text, from, to, occurrence, occurrences }` for a selection-action invocation, otherwise `null`. `text` is the text as displayed. `from`/`to` are UTF-16 source offsets including CRLF. In Source view they are exact. In Read view they come from the preview's source map and can span Markdown syntax, so `text` may differ from the source slice. In Visual Edit, or where the preview has no source map, they fall back to the unique literal match of `text`, or `null`. `occurrence` (0-based) of `occurrences` says which match of the selection's letters and digits, among all matches in the rendered document, was selected; both are `null` in Source view or when unknown. Plugins must not guess an attachment when neither identifies the selection. `occurrence`, `occurrences` and Read view source-map offsets need a Markdown Editor release later than 0.1.4-beta.1.
- `await api.documents.snapshot()`: `{ path, text, revision }`. Requires `document.read`.
- `await api.documents.applyEdits(revision, edits)`: requests an undoable draft edit against an issued revision. Requires a prior snapshot and either `document.propose` (native per-edit confirmation) or `document.write` (explicit installation-time approval for direct draft edits). Both retain revision, disk-conflict, undo, and recovery checks. Cancellation or stale state rejects the request. The prior editor mode is restored afterward. It resolves to `{ applied: true, saved }`. With the additional `document.save` permission (requires `document.write`), the host saves the file right after the edit, but only when the document had no other unsaved changes; `saved` says whether it did. A failed save never rejects the request: the edit stays in the draft.
- `api.onSelection(listener)`: receives subsequent selection-action invocations. Requires `document.selection`.
- `api.documents.onDidChange(listener)`: receives `{ path }` when the document text, mode, or active path changes; `path: null` indicates an unavailable/loading document. Requires `document.read`. Re-fetch a snapshot before editing or decorating.
- `await api.documents.setDecorations(revision, items)`: replaces the view's decorations. Requires `document.decorate`. Items contain `{ id, label, quote, from, to, active? }`; use null offsets for rendered-only anchors. The host paints ephemeral ranges without rewriting the document DOM. Decorations are hidden immediately when their captured text no longer matches.
- `api.documents.onDidActivateDecoration(listener)`: receives `{ id }` when a user clicks a decorated document range. Requires `document.decorate`.
- `await api.documents.revealDecoration(id)`: scrolls to the registered range. Requires `document.decorate`. Plugins own anchor resolution, IDs, labels, and how range clicks change their UI.
- `await api.close()`: closes a dialog, or hides a sidebar while retaining its runtime and decorations.

Frames use `sandbox="allow-scripts"` without same-origin access. A hash-authorized bootstrap creates plugin scripts inside the frame; a MessageChannel provides the narrow API. Frame CSP disables network requests, nested frames, workers, and form navigation. Disabling, replacing, or removing a plugin closes its frame and invalidates pending writes. Dialogs are active only while open. A sidebar remains active while hidden so its decorations and document subscriptions continue to work; disabling/removing its plugin destroys it. Only one plugin view session runs at a time in this first host version.

### Light and dark appearance

View frames follow the editor's theme, not just the system's. When the user picks **Light**, **Dark**, or **Follow System**, the host changes `prefers-color-scheme` for every frame, including plugin views. The change is live, so an open view switches immediately. Frames cannot read the host's CSS variables, so define your own colors and switch them with the media query:

```css
:root { color-scheme: light dark; --surface: #fff; --text: #253047; }
@media (prefers-color-scheme: dark) { :root { --surface: #1d232e; --text: #e0e6f0; } }
body { background: var(--surface); color: var(--text); }
```

`color-scheme: light dark` also gives native form controls and scrollbars the matching appearance. Hosts before Markdown Editor 0.1.4-beta.1 follow only the system appearance.

## Safety and limitations

The host renders results as text, validates permission and edit ranges, and requires either per-edit approval or installation-time `document.write` permission before applying changes. It checks the active document, captured text, pending conflicts, and disk content before applying. Stale results are rejected, not automatically merged. Disabling, removing, or replacing a plugin invalidates its outstanding proposal. Plugin edits use the editor's undo, dirty-state, and draft-recovery mechanisms; plugins cannot save directly; `document.save` only lets the host save a plugin's own change to an otherwise clean document.

Workers do not receive the app DOM or Tauri bridge; view frames receive only their own DOM. The packaged content security policy is inherited by blob workers; this API offers no network or filesystem service. Worker/frame isolation is **not** a hardened sandbox for hostile code: resource exhaustion and browser/runtime vulnerabilities are outside its protection. Install only packages you trust. Permissions describe the host APIs available, not an operating-system capability boundary. Opening a Markdown document never installs or executes a plugin.

Snapshot checks are optimistic, not filesystem locks: another process can still write after the final check. The existing external-change/save-conflict handling remains necessary. Arbitrary in-document plugin widgets, AI provider integrations, signed distribution, and automatic updates require future API work. On narrow content panes a sidebar becomes a dismissible overlay to preserve usable document width. Range decorations paint visible text; they are not modifications to the Markdown or editor schema.
