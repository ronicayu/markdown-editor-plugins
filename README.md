# Markdown Editor plugins

Plugins for [Markdown Editor](https://github.com/ronicayu/markdown-editor-downloads), and the tools and documentation to build your own.

| Plugin | What it does |
|---|---|
| [Markdown Collaboration](plugins/collaboration/) | Select text to add comments; replies, resolve and reopen in a docked review sidebar. Comments are stored in the Markdown file. |
| [AI Review](plugins/ai-review/) | Review the suggestions an external AI added to your document in a docked sidebar, and apply or dismiss each. |

## Install a plugin

In Markdown Editor, choose **Plugins → Manage Plugins…** in the menu bar. This repository's marketplace is listed there by default: select **Install…** next to a plugin, review the permissions it requests, and approve. The editor checks the download against the SHA-256 the marketplace lists.

Or install a file by hand:

1. Download a `.mdplugin` file from [Releases](https://github.com/ronicayu/markdown-editor-plugins/releases). Each release lists the file's SHA-256.
2. In Markdown Editor (0.1.3-beta.5 or later), choose **Plugins → Manage Plugins…** in the menu bar.
3. Select **Install plugin package**, choose the file, review the permissions it requests, and approve.

## Run your own marketplace

A marketplace is one JSON file, served over https, that lists plugins by download URL and SHA-256:

```json
{
  "marketplaceVersion": 1,
  "name": "Team plugins",
  "description": "Plugins our team uses.",
  "plugins": [
    {
      "id": "yourname.hello", "name": "Hello", "version": "0.1.0",
      "description": "Shows the document length.",
      "permissions": ["document.read", "ui.view"],
      "url": "https://example.com/hello-0.1.0.mdplugin",
      "sha256": "<sha-256 of that file, lowercase hex>",
      "homepage": "https://example.com/hello"
    }
  ]
}
```

Make or update an entry from the exact package you publish, and check the file:

```sh
node scripts/mdplugin.mjs index marketplace.json dist/hello-0.1.0.mdplugin --url https://example.com/hello-0.1.0.mdplugin --name "Team plugins"
node scripts/mdplugin.mjs validate-index marketplace.json
```

Users add it in **Plugins → Manage Plugins…** under **Add a marketplace**, by the address of the JSON file. The editor refuses a download whose SHA-256, id, version or permissions differ from its entry, and still asks the user to approve the permissions before it installs anything.

Plugins are unsigned JavaScript. Install only plugins you trust.

## Build your own plugin

A plugin is a folder with a `plugin.json` manifest and the files it names:

```text
plugins/hello/
  plugin.json
  view.html
  view.js
```

```json
{
  "apiVersion": 1,
  "id": "yourname.hello",
  "name": "Hello",
  "version": "0.1.0",
  "description": "Shows the document length.",
  "permissions": ["document.read", "ui.view"],
  "commands": [],
  "views": [{ "id": "main", "title": "Hello", "placement": "sidebar", "htmlFile": "view.html", "scriptFile": "view.js" }]
}
```

```js
// view.js runs inside a sandboxed frame with `api` and its own view.html DOM.
const doc = await api.documents.snapshot();
document.body.append(`${doc.path}: ${doc.text.length} characters`);
api.documents.onDidChange(async () => { /* snapshot again and re-render */ });
```

Then validate and package it (Node.js 22.2 or later, no dependencies):

```sh
node scripts/mdplugin.mjs validate plugins/hello
node scripts/mdplugin.mjs pack plugins/hello     # writes dist/hello-0.1.0.mdplugin
```

Install the `.mdplugin` file as above; reinstall after each change. The full API — permissions, commands, views, selection actions, decorations, edits and limits — is in [docs/api.md](docs/api.md). [plugins/collaboration](plugins/collaboration/) is a complete example.

## Repository layout

- `plugins/<name>/` — one folder per plugin; each is versioned and released independently. Packages include the repository `LICENSE` unless the folder has its own.
- `scripts/mdplugin.mjs` — validator and reproducible packer (`validate` / `pack`, `--all`), and marketplace files (`index` / `validate-index`).
- `scripts/test-with-app.sh` — runs `tests/*.spec.ts` inside a Markdown Editor checkout so plugins are tested in the real editor UI.
- `docs/api.md` — plugin API v1 reference.

## Release a plugin

Bump `version` in `plugins/<name>/plugin.json`, merge, then push a tag `<name>-v<version>`, for example `collaboration-v0.3.0`. The release workflow checks the version, builds the archive, and publishes it with its SHA-256 to GitHub Releases. It then updates the marketplace: `marketplace.json` on the `marketplace` release, which the editor lists by default, now offers this version.

## License

[MIT](LICENSE)
