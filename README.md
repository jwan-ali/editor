# @ja/editor

A tiptap rich-text editor for Svelte 5, built on the `@ja/ui` kit.

## Use it

```bash
# today: the app's pnpm-workspace.yaml `overrides` maps "@ja/editor" and "@ja/ui" to
#        link:../editor and link:../ja-ui (run `pnpm package` in both first)
```

```svelte
<script lang="ts">
  import "@ja/ui/tokens.css"; // once, in the root layout
  import { Editor } from "@ja/editor";
</script>

<Editor initialValue={json} {uploadImage} ariaLabel="Document" onUpdate={(markdown) => save(markdown)} />
```

Peer dependencies: `svelte` ^5, `@lucide/svelte` ^1, `@ja/ui` ^0.4.0. The
editor renders in the browser. Images need `uploadImage` or `uploadUrl`; no endpoint is built in.

## Saving and loading

Store `EditorFns.getJSON()` and pass it back as `initialValue` or to `setJSON`. It is `''` only
for a blank document. Markdown is a one-way export.

An `onUpdate` still waiting (next frame, or `onUpdateDebounceMs`) runs at once on unmount, before
`setJSON`, and when the page is hidden or closed. Change the record it saves to only after
`setJSON` returns. While an image uploads, `getJSON()` does not have it yet, so hold the save until
`onUploadingChange` reports `false`. `setJSON` also cancels uploads in progress, so do not echo a saved document back
through it. A request made while the page closes is cancelled unless it can outlive the
page: use `fetch` with `keepalive: true` (body limit 64 KiB) or `navigator.sendBeacon`. After
unmount the getters still return the final document.

A string the editor cannot load unchanged (unknown node, mark or attribute, broken structure, not
JSON) is not edited: the editor shows an empty, locked document, `onContentError` fires, and
`getJSON()` returns the string as it was.

### Markdown limits

`getMarkdown()` output read by `@ja/editor/server/markdown` keeps text and block types, with
these exceptions:

- Text and highlight colour, alignment, image size, column spans, link `target` and `rel`.
- Two lists side by side (they merge), lists in table cells (they become text), a table without
  a header row (it gains an empty one), two paragraphs in one table cell (they become one, with a
  line break).
- Spaces and line breaks at the edges of a paragraph, leading spaces of code that opens one,
  empty headings, and a bullet list whose only item is empty.
- A bare URL in text becomes a link.
- Bold, italic or strikethrough that touches other formatting with punctuation at the seam can
  come back as literal asterisks or tildes.
- `\|` written in code inside a table cell loses its backslash.

## Entry points

| Import                          | Contents                                                |
| ------------------------------- | ------------------------------------------------------- |
| `@ja/editor`                    | `Editor`, its prop and function types, menus, constants |
| `@ja/editor/pure`               | Helpers that do not load tiptap                         |
| `@ja/editor/content`            | Import/export extension sets and stored-content checks  |
| `@ja/editor/server/markdown`    | Markdown to JSON                                        |
| `@ja/editor/server/word/import` | `.docx` import (needs `jszip`, `mammoth`)               |
| `@ja/editor/server/word/export` | `.docx` export (needs `jszip`, `html-to-docx`)          |

## Theming

The editor follows the kit: `data-theme="dark"` on `<html>`, on an ancestor or on one
instance. Override `--ed-*` custom properties to change the editor alone, or kit tokens to
change both.

## Inside a kit overlay

`Dialog`, `Drawer` and `TaskModal` can hold the editor. **`Popover` is not a supported
container.** The slash menu is mounted on `body`, so a click on one of its commands counts as a
press outside and closes the popover, and the popover is small for the editor's floating panels.

The editor's floating surfaces are `position: fixed`. Any host element around the editor that
sets `transform`, `filter` or `contain` becomes their containing block and offsets them.

## Develop

`pnpm dev` (playground, port 5002), `pnpm check`, `pnpm test`, `pnpm package`. Image upload in the
playground works under `pnpm dev` only.
See [docs/editor.md](./docs/editor.md).
