# AI Review plugin

Reviews one suggestion at a time that an external AI appended to a Markdown document. It needs no AI service, credentials or network access.

Ask an AI that can edit your file to append:

```html
<!--mdview-suggestion
{"original":"Unique existing text", "replacement":"Suggested text", "reason":"Why this helps"}
-->
```

Open the document, then choose **Review next AI suggestion** in **Plugins → Manage Plugins…**. The plugin proposes replacing the original text and removing the comment; you review the change before it is applied as one undoable draft edit. The original must occur exactly once before the comment. Try it with `example.md`.

Permissions: `document.read`, `document.propose` (every edit needs your approval).
