# AI Review plugin

Reviews the suggestions that an external AI added to a Markdown document. It needs no AI service, credentials or network access.

Ask an AI that can edit your file to add each suggestion after the text it is about:

```html
<!--mdview-suggestion
{"original":"Unique existing text", "replacement":"Suggested text", "reason":"Why this helps"}
-->
```

Open the document and choose **AI suggestions** above it. The sidebar lists every suggestion with its reason and the text before and after, and marks the text in the document.

- **Apply** replaces the original text and removes the comment, as one draft edit that you can undo.
- **Dismiss** removes only the comment.

The original must occur exactly once before its comment. Otherwise the sidebar says so and offers only Dismiss. Try it with `example.md`.

The sidebar shows one plugin at a time: to go back to your comments, choose **Document comments**.

Permissions: `document.read`, `document.write` (nothing changes until you choose Apply or Dismiss), `document.decorate`, `ui.view`. Version 0.1 asked for `document.propose` and had a command in the Plugins dialog; the new permissions need your approval when you install this version.
