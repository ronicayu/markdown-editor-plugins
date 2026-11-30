# Markdown Collaboration plugin

An independently released Markdown Editor plugin. The editor has no dependency on it. It owns the Add comment action, comment form, thread display, replies, resolved state, anchoring rules, and file format.

## Install

Download `collaboration-<version>.mdplugin` from this repository's [releases](https://github.com/ronicayu/markdown-editor-plugins/releases) and install it with **Plugins → Manage Plugins…** in Markdown Editor's macOS menu bar.

To build from source, run `node scripts/mdplugin.mjs pack plugins/collaboration` from the repository root. It writes `dist/collaboration-<version>.mdplugin`, a reproducible zip of this folder. Reinstall after changing the plugin.

The review sidebar opens beside an available Markdown document after installation. Existing comments and replies can be edited or deleted, and an entire comment thread can be deleted from the thread card. On subsequent launches it initializes during idle time after the document has painted, rather than blocking startup. Select text, choose **Add comment** in the nearby floating popover, and submit the sidebar composer. Comments become highlighted ranges in the document. Click a highlight to activate its thread; click a thread's quoted text to scroll to the range. Reply and resolve directly in the sidebar. Use the Open/All/Resolved filter or **Show resolved** to find resolved threads and reopen them.

The tab-bar **Document comments** button toggles the sidebar. Highlights remain when the sidebar is hidden; clicking one reopens its thread. The sidebar follows document/tab changes and refreshes saved external edits. **Refresh comments** retries after a stale-revision or metadata error. On narrow content panes the sidebar overlays the document and can be dismissed.

The package requests explicit `document.write` permission at installation: comment/reply/resolve actions write undoable changes to the draft without per-edit prompts. It cannot save files. Save the document explicitly to persist changes to disk. A host/plugin configuration using only `document.propose` instead retains per-edit confirmation.

## Storage and external AI collaboration

The plugin appends one hidden HTML comment, on a single line, at the end of the document:

```text
<!--mdview-collaboration:v1 {"version":1,"threads":[{"id":"unique-thread-id","resolved":false,"anchor":{"quote":"Selected text","from":12,"to":25,"prefix":"","suffix":""},"messages":[{"text":"Please clarify this.","createdAt":"2026-11-27T00:00:00.000Z"}]}]} -->
```

The plugin also reads older multi-line blocks and rewrites them as one line the next time a comment changes.

An external AI can read this JSON and append replies or update resolved state while preserving thread IDs and other fields. Escape `<` and `>` inside JSON strings as `\u003c` and `\u003e` so message text cannot terminate the HTML comment. The plugin does this automatically when writing. It refuses to modify malformed metadata. This is a plugin-owned example format, not a markdown-collab-plugin compatibility implementation.

Comments are plain text rendered through DOM textContent. They are not HTML, executable instructions, or automatically submitted to an AI service. No AI connection or network permission is used.

## Anchoring and limitations

Anchors store the selected quote, source offsets when available, and 32 characters of source context. Read/Visual Edit selections crossing Markdown syntax may not have a literal source range. Ambiguous or changed quotes are retained with an attachment warning rather than silently moved. The plugin supplies generic range decorations and navigation requests to the host. Unresolved threads are highlighted; the active thread uses a stronger highlight. Resolved threads retain their quote but do not paint a range. Selection, thread cards, reply forms, filters, resolved state, and reattachment rules all remain plugin-owned. Cross-format selections or ambiguous repeated quotes may have no safe source location; the plugin does not invent offsets. Host overlays track scroll, resize, and editor layout without inserting marks into the editable document.

Comments remain in the file when the plugin is disabled or removed, and are hidden by ordinary Markdown renderers. Disabling/removing the plugin removes its sidebar, floating actions, and highlights. Only one plugin view can run at a time in this host version; switching to another plugin view stops this view. Unsent composer drafts are not persisted across document switches or application restarts. Unsaved comment changes participate in the editor's draft recovery and save-conflict protection. Other editors that drop HTML comments can remove the metadata; keep backups when using such tools. This prototype does not implement author authentication, cryptographic attribution, real-time collaboration, or multi-writer merging.
