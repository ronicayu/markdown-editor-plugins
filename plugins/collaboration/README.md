# Markdown Collaboration plugin

An independently released Markdown Editor plugin. The editor has no dependency on it. It owns the Add comment action, comment form, thread display, replies, resolved state, anchoring rules, and file format.

## Install

Download `collaboration-<version>.mdplugin` from this repository's [releases](https://github.com/ronicayu/markdown-editor-plugins/releases) and install it with **Plugins → Manage Plugins…** in Markdown Editor's macOS menu bar.

To build from source, run `node scripts/mdplugin.mjs pack plugins/collaboration` from the repository root. It writes `dist/collaboration-<version>.mdplugin`, a reproducible zip of this folder. Reinstall after changing the plugin.

The review sidebar opens beside an available Markdown document after installation. Existing comments and replies can be edited or deleted, and an entire comment thread can be deleted from the thread card. On subsequent launches it initializes during idle time after the document has painted, rather than blocking startup. Select text, choose **Add comment** in the nearby floating popover, and submit the sidebar composer. Comments become highlighted ranges in the document. Click a highlight to activate its thread; click a thread's quoted text to scroll to the range. Reply and resolve directly in the sidebar. Use the Open/All/Resolved filter or **Show resolved** to find resolved threads and reopen them.

The tab-bar **Document comments** button toggles the sidebar. Highlights remain when the sidebar is hidden; clicking one reopens its thread. The sidebar follows document/tab changes and refreshes saved external edits. **Refresh comments** retries after a stale-revision or metadata error. On narrow content panes the sidebar overlays the document and can be dismissed.

The package requests explicit `document.write` permission at installation: comment/reply/resolve actions write undoable changes to the draft without per-edit prompts. With `document.save`, each comment action also saves the file at once, but only when the document had no other unsaved changes. If you have unsaved edits, the comment stays in the draft with them until you save (⌘S). Version 0.6.0 needs a Markdown Editor version that supports `document.save`. A host/plugin configuration using only `document.propose` instead retains per-edit confirmation.

## Storage and external AI collaboration

The plugin follows the Markdown Collab inline format. Commented text is wrapped by paired anchor markers, and threads are stored in a block at the end of the document:

```text
<!--mc:a:a1b2c-->Selected text<!--mc:/a:a1b2c-->

<!--mc:threads:begin-->
<!--mc:t {"id":"a1b2c","quote":"Selected text","status":"open","comments":[{"id":"c1","author":"You","ts":"2026-11-27T00:00:00.000Z","body":"Please clarify this."}]}-->
<!--mc:threads:end-->
```

Text typed after the block is ordinary document text: comments keep working, and the block moves back to the end with the next comment change.

At Markdown block boundaries, markers can occupy separate lines. This preserves paragraphs, lists, and fenced code blocks. Source selections can include adjacent Markdown syntax to keep those blocks intact.

The plugin reads this format and also migrates the older Markdown Editor collaboration block format to paired inline anchor markers the next time a comment changes.

External tools can read and edit these thread lines while preserving thread IDs and comment IDs. Escape `<` and `>` inside JSON strings as `\u003c` and `\u003e` so message text cannot terminate the HTML comment. The plugin does this automatically when writing. Malformed metadata, duplicate IDs, and duplicate metadata blocks disable comment actions until you repair the source and refresh. Each document supports up to 500 threads. Fenced code examples of the format are not treated as live metadata.

Comments are plain text rendered through DOM textContent. They are not HTML, executable instructions, or automatically submitted to an AI service. No AI connection or network permission is used.

## Anchoring and limitations

Selections in Read and Visual Edit views are mapped to the Markdown source, even when they cross formatting, links, list markers or paragraph breaks. The markers are placed so emphasis and link syntax stay balanced. Repeated text is anchored at the occurrence you selected (needs a Markdown Editor release later than 0.1.4-beta.1; older releases ask you to select it in Source view). Selections cannot start or end inside a code block or front matter, or include collaboration metadata. If the document changes after selection, select the passage again before submitting. Failed or cancelled writes retain the comment or reply draft for retry. Deleting the anchored passage leaves the thread unanchored rather than moving it to other text. Unresolved threads are highlighted; the active thread uses a stronger highlight. Resolved threads keep their markers but are not highlighted. Visual Edit hides the markers and moves them with their text while you edit. Markdown Editor 0.1.4-beta.6 and earlier offer only Source editing once a document has anchors.

Comments remain in the file when the plugin is disabled or removed, and are hidden by ordinary Markdown renderers. Disabling/removing the plugin removes its sidebar, floating actions, and highlights. Only one plugin view can run at a time in this host version; switching to another plugin view stops this view. Unsent composer drafts are not persisted across document switches or application restarts. Unsaved comment changes participate in the editor's draft recovery and save-conflict protection. Other editors that drop HTML comments can remove the metadata; keep backups when using such tools. This prototype does not implement author authentication, cryptographic attribution, real-time collaboration, or multi-writer merging.
