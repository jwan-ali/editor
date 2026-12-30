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

<Editor
  initialValue={json}
  {uploadImage}
  aria-label="Document"
  onchange={(editor) => save(editor.getValue())}
/>
```

Peer dependencies: `svelte` ^5.56.5, `@lucide/svelte` ^1, `@ja/ui` 0.6 to 0.9. The
editor renders in the browser.

## Saving and loading

`onready(editor)` and `onchange(editor)` hand you an `EditorHandle`:

| Method           | What it does                                                              |
| ---------------- | ------------------------------------------------------------------------- |
| `getValue()`     | The document as a JSON string, `''` when blank. Store this.               |
| `getMarkdown()`  | Markdown export. It does not keep everything: see Markdown limits.        |
| `setValue(v)`    | Loads a stored string; `''` or `null` clears. No `onchange`; resets undo. |
| `isEmpty()`      | `true` for a blank document.                                              |
| `focus()`        | Focuses the document, readonly included. Does nothing when disabled.      |
| `insertImage(f)` | Uploads a `File` and inserts it at the caret: see [Images](#images).      |

An `onchange` still waiting (next frame, or `changeDebounceMs`) runs at once on unmount, before
`setValue`, before `readonly` or `disabled` takes effect, and when the page is hidden or closed.
Change the record it saves to only after `setValue` returns. While an image uploads, `getValue()`
does not have it yet, so hold the save until `onuploadingchange` reports `false`. Unmount,
`setValue`, `readonly` and `disabled` cancel an upload, and report that `false` before the waiting
`onchange`, while `getValue()` still returns the document you are leaving. A request made
while the page closes is cancelled unless it can outlive the page: use `fetch` with
`keepalive: true` (body limit 64 KiB) or `navigator.sendBeacon`. Closing the page does not report
`false`, so a save you are holding for an upload is never sent: while one runs, call
`preventDefault()` in a `beforeunload` listener, and the browser asks before it leaves. After
unmount the getters still return the final document.

Call `setValue` only to load another document, or one that changed outside the editor. It does not
compare: given the content it already has, it still moves the caret, clears undo, cancels uploads
and closes the link and image forms. So do not feed what `onchange` or a save returns back into it,
for example through an `$effect` on the value you save to.

A string the editor cannot load unchanged (unknown node, mark or attribute, broken structure, not
JSON), or one that makes `setValue` throw, is not edited: the editor shows an empty, locked
document, `oncontenterror` fires, and `getValue()` returns the string as it was.

To find such documents without opening them, for example before an upgrade, check the stored
strings on your server:

```ts
import { checkStoredContent } from "@ja/editor/content";

const refusal = await checkStoredContent(row.content);
if (refusal) console.log(row.id, refusal.message, refusal.cause);
```

It returns `null` when the editor would load the string, else an `Error` with the message
`oncontenterror` would get. `null` does not mean the next save is byte-identical (the editor
fills in default attributes, clamps table spans and widths it cannot draw, and repairs an uneven
table once it is edited) or that the content is safe (the check below).

### Check content on your server

The editor shows an unsafe URL or style as inert, but `getValue()` still returns what the document
holds, and a request to your endpoint need not come from the editor. Check every document on the
server before you store it:

```ts
import { hasSafeContentAttributes } from "@ja/editor/content";

/** `json` is the submitted `getValue()`. */
function isSafeToStore(json: string): boolean {
  if (json === "") return true; // a blank document
  try {
    return hasSafeContentAttributes(JSON.parse(json));
  } catch {
    return false;
  }
}
```

It checks attributes: link destinations, image sources, colours, alignment, table spans and widths,
and code languages. It does not check the document's size, or that it fits the editor's schema.

To show a stored document as HTML, use `contentToHtml`. It renders with the editor's extensions,
which drop unsafe values; stock tiptap extensions and your own renderer do not apply all of these
checks.

```ts
import { contentToHtml } from "@ja/editor/content";

const html = await contentToHtml(row.content); // '' for a blank document
```

It rejects a string the editor would refuse, with the error `checkStoredContent` returns. On a
server, install `happy-dom` (an optional peer dependency). Its styles are not included: the
editor's stylesheet is scoped to the editor, so style the HTML as your page's own.

## Pasting Markdown

Pasted text stays as typed. When a plain-text paste looks like Markdown, the editor offers
**Convert**; undo brings the text back. `labels.markdownOffer` translates it.

## Images

Pass `uploadUrl` or `uploadImage`; no endpoint is built in. With neither, the editor offers no
Image button or `/image` command, and a pasted or dropped image is refused with a message. Images
over `maxImageBytes` (default 5 MB) are refused before anything is sent.

`uploadUrl` gets a `POST` of `multipart/form-data` with the file in the field `image`. Answer
with JSON `{ "url": "…" }`: an `http(s)` URL or a root-relative path.

`uploadImage(file, signal, onProgress)` replaces that request. It resolves to `{ url }`,
`{ error: "message" }`, or `{ aborted: true }` once `signal` has aborted.

To insert a file your own code holds, from a media picker or a button of yours, call
`insertImage` on the handle:

```ts
const inserted = await editor.insertImage(file);
```

It is the toolbar's upload: your uploader, `maxImageBytes`, the status row with Retry and
`onuploadingchange`, and `setValue`, `readonly`, `disabled` and unmount cancel it. It resolves to
`false` when nothing was inserted, which includes a document that cannot be edited.

## Your own menu buttons

`actions` adds buttons to this editor's text, link or image menu, after the built-in ones. Pass a
new array to change them.

```svelte
<script lang="ts">
  import type { ContextMenuAction } from "@ja/editor";

  const actions: ContextMenuAction[] = [
    {
      id: "translate",
      label: "Translate",
      menu: "text",
      run: async ({ editor, signal }) => {
        const { from, to } = editor.state.selection;
        const text = await translate(editor.state.doc.textBetween(from, to), signal);
        if (signal.aborted) return;
        editor.chain().focus().insertContentAt({ from, to }, text).run();
      },
    },
  ];
</script>

<Editor {actions} />
```

| Field            | Effect                                                               |
| ---------------- | -------------------------------------------------------------------- |
| `icon`           | A Svelte component; without one the button shows the label.          |
| `pressed(ctx)`   | Makes it a toggle; read again as the selection moves.                |
| `copies`         | Keeps the menu open and shows the "Copied" confirmation.             |
| `needsSafeHref`  | Disabled on a link with an unsafe URL.                               |
| `showInReadonly` | Also offered when the editor is readonly. Do not change it in `run`. |
| `danger`         | Destructive styling.                                                 |

`run` may return `false`, or a promise of it, to report failure. It receives the raw Tiptap
`editor` as `ctx.editor`, as a slash command's does: the API hands it out nowhere else, and it
follows Tiptap's versions. An action with a built-in's `id` takes its place. `menus` reorders or
removes the built-ins.

For a link whose URL the editor refuses to open, such as a `javascript:` or `file:` one,
`ctx.href` is `''`.

### After an `await`

`ctx.signal` is aborted by `setValue`, `readonly`, `disabled` and unmount. Pass it to `fetch`, and
check `signal.aborted` before you touch the editor. A readonly or disabled editor drops changes
anyway, but after `setValue` the editor is editable again, and a command that does not check writes
into the new document. The signal does not follow the user: the caret, and the text you read, may
have moved or changed during the wait. Slash commands get the same signal.

## Your own slash commands

`slashCommands` adds commands to this editor's `/` menu, after the built-in ones. Pass a new array
to change them.

```svelte
<script lang="ts">
  import type { SlashCommandAction } from "@ja/editor";

  const slashCommands: SlashCommandAction[] = [
    {
      id: "signature",
      label: "Signature",
      description: "Insert my signature",
      keywords: ["sign", "name"],
      run: ({ editor }) => editor.chain().focus().insertContent("Kind regards").run(),
    },
  ];
</script>

<Editor {slashCommands} />
```

`description`, `keywords` and `icon` (a Svelte component) are optional; typing after the `/`
searches the label, description and keywords. The typed text is removed before `run`, which may
return `false`, or a promise of it, to report failure, and gets the same
[`ctx.signal`](#after-an-await) as an action. It can insert only what the editor already
supports. The built-in commands cannot be hidden or replaced.

## Errors

`onEditorError` reports the failures the editor contains, such as a throwing callback or menu
action, or a failed load. It is one subscription for every editor on the page:

```ts
import { onEditorError } from "@ja/editor";

onMount(() => onEditorError((message, error) => logger.warn(message, error)));
```

It returns the unsubscribe function. Subscribe in the browser: on a server it would outlive the
request. A stored string the editor refuses goes to that editor's `oncontenterror` instead.

## Wording

`placeholder` is the empty editor's hint. `labels` translates everything else the editor shows or
announces; what you leave out stays English. The type `EditorLabels` lists every key.

```svelte
<Editor
  labels={{
    toolbarActions: { bold: "Fett" },
    menuActions: { editLink: "Bearbeiten" },
    commands: { table: { label: "Tabelle", keywords: ["raster"] } },
    messages: {
      uploadFailed: "Upload fehlgeschlagen.",
      filesSkipped: (n) => `${n} Dateien übersprungen.`,
    },
  }}
/>
```

`menuActions` names the built-in bubble and table buttons, `commands` the slash menu's rows,
`messages` the status and error sentences, and `blockTypes`, `alignments`, `colors` and `codeBlock`
the menus' options. Code language names are not translated. Two things stay English: the
`oncontenterror` message, and the errors of `uploadImageFile` when your own code calls it.

## Focus and attributes

`onfocus(editor)` and `onblur(editor)` follow the editor as a whole: moving between the text, the
toolbar and the menus is not leaving, nor is switching windows or picking a file. A pending
`onchange` runs before `onblur`, so it is the place to save or validate a field. `autofocus`
focuses the start of the document once it has loaded. `data-*` attributes, such as `data-testid`,
go on the editor's outer element.

## Keyboard

The toolbar is one Tab stop: arrows, Home and End move among its buttons. In the text, Shift+F10
opens the actions for the selection, a link or an image, and Alt+Shift+T those of a table.

Tab indents in a code block and moves between cells in a table. To move focus out instead, press
**Escape**, then Tab or Shift+Tab. The editor says so at its bottom edge once Tab has been used in
either place, and screen readers announce it on the editing area.

## In a form

`name` adds the editor's JSON to the data of the surrounding `<form>`, when the browser collects
it (a submit, or `new FormData(form)`). With the kit's `Field`:

```svelte
<script lang="ts">
  import { Field, fieldIds } from "@ja/ui";
  import { Editor } from "@ja/editor";
</script>

<Field group controlId="body" label="Body" {error} required>
  {#snippet field(aria)}
    <Editor id="body" name="body" aria-labelledby={fieldIds("body").labelId} {...aria} />
  {/snippet}
</Field>
```

- A `<label for>` cannot name a rich-text surface, so pass `aria-labelledby` (under `group`) or
  `aria-label`.
- `required` only announces the field. There is no browser validation popup: check
  `editor.isEmpty()` or validate on the server.
- While the editor loads, or if it fails to, `initialValue` is submitted unchanged. So is a
  refused document. An image still uploading is not in it: block the submit through
  `onuploadingchange`.
- A form reset does not reset the document, and the `form="id"` attribute is not supported.
- A surrounding `<fieldset disabled>` disables the editor, exactly as the `disabled` prop does.
  `<fieldset disabled={saving}>` therefore also cancels an upload in progress.

## `readonly` and `disabled`

Both can change at any time, and the document and its undo history stay. A surrounding
`<fieldset disabled>` counts as `disabled`.

|                                 | `readonly` | `disabled`        |
| ------------------------------- | ---------- | ----------------- |
| Toolbar                         | hidden     | shown, greyed out |
| Focus, find, open or copy links | yes        | no                |
| Submitted with the form         | yes        | no                |

Switching either on cancels uploads in progress and aborts the [`signal`](#after-an-await) of running
actions. Neither lets a command change the document; `setValue` still loads one.

## Markdown import

```ts
import { markdownToPageContent } from "@ja/editor/server/markdown";

const json = await markdownToPageContent(markdown); // like `getValue()`: '' when blank
```

### Markdown limits

**Sanitize any HTML you render from `getMarkdown()` output.** Markdown allows raw HTML and
readers differ, so text in a document, pasted from a web page for example, can come out as live
markup in one of them. The export escapes what is known to do that, which is no guarantee.

Reading Markdown, an image whose address is not allowed becomes its description, and a table
row with more cells than its header widens the table. A link on inline code replaces the code
style, and a linked image gets its address as a link under it.

In Markdown from elsewhere:

- An image with a refused address (relative without a leading `/`, `data:`, `//host`) becomes its
  description. Without a description it is gone.
- HTML stays as text, comments included, apart from `<br>`, `<em>`, `<strong>` and `<del>`.
- Footnotes and front matter are not supported: a footnote can become a broken link, and front
  matter a divider and a heading.

`getMarkdown()` output read by `@ja/editor/server/markdown` keeps text and block types, with
these exceptions:

- Text and highlight colour, alignment, image size, link `target` and `rel`.
- Column widths, and column and row spans. After a row span, cells can move to another column.
- Header cells below the first row become ordinary cells.
- A numbered list that starts at 0 starts at 1.
- An image in a list item adds a line break to the text before it.
- Two lists side by side (they merge), lists in table cells (they become text), a table without
  a header row (it gains an empty one), two paragraphs in one table cell (they become one, with a
  line break).
- Spaces and line breaks at the edges of a paragraph, leading spaces of code that opens one,
  empty headings, and a bullet list whose only item is empty.
- A code block in a table cell becomes inline code, one span per line.
- A bare URL in text becomes a link. One that formatting or code follows without a space stays
  text.
- Bold, italic or strikethrough that touches other formatting with punctuation at the seam can
  come back as literal asterisks or tildes.
- `\|` written in code inside a table cell loses its backslash.
- A relative link or image address holding a character reference, such as `&copy;`, comes back
  with `%26` for its `&`.

## Word import

Install `jszip`, `mammoth` and `turndown` in the app.

```ts
import { docxToPageContent } from "@ja/editor/server/word/import";

const { content, title, imagesSaved, writtenFiles } = await docxToPageContent(buffer);
```

`content` is what `getValue()` would return, and `title` is the first heading or `null`. Images
are written to `static/uploads` and addressed under `/uploads`; pass another directory and base
as the third and fourth arguments, and the same pair to the export. `writtenFiles` lists what was
written, so you can delete it if you do not store the document.

`title` is plain text with entities decoded, so it can hold `<` and `>` from the document. Escape
it before you put it into HTML.

The second argument replaces single steps. Each one left out uses the editor's own:

| Helper           | What it does                                                              |
| ---------------- | ------------------------------------------------------------------------- |
| `sniffImage`     | Names an image's type from its bytes: PNG, JPEG, GIF, WebP. `null` skips. |
| `htmlToMarkdown` | Converted HTML to Markdown. With your own, `turndown` is not needed.      |
| `decodeEntities` | Decodes HTML entities, for the title and merged cells.                    |

GIF images are imported although the editor's upload refuses them, so serve them from your
uploads.

### What Word import loses

It goes through HTML and Markdown, so it keeps far less than export writes. Headings, bold,
italic, strikethrough, links, lists, tables and images come through, and typed text stays as
typed. These do not:

- Underline, inline code, text and highlight colour, alignment, link titles.
- Quotes and code blocks become ordinary paragraphs, and code loses its indentation. Dividers
  are removed.
- Task lists become paragraphs that start with `☒` or `☐`.
- Numbered lists restart at 1, without lettering. A second paragraph in a list item leaves the
  list.
- Image sizes, column widths, header cells below the first row, and lists in table cells (they
  become text). Merged cells are restored where the imported table lines up with the original.
- Tabs and repeated spaces become one space.

Images in other formats (BMP, TIFF, EMF and so on), images over 5 MB, and images past the first
100 or past 50 MB in total are left out without a warning.

The Markdown limits above apply too.

## Word export

```ts
import { pageContentToDocx } from "@ja/editor/server/word/export";

const buffer = await pageContentToDocx(json, title, uploadsDir, uploadsBase);
```

`json` is a stored `getValue()`. Every block and every text format is written. Only images
under `uploadsBase` and inline `data:` images are embedded; any other reads
`[Image: alt text]`. A task's box is the text `☒` or `☐`. WebP images need a recent Word.

It throws for a string that is not a stored document, for a node or mark the editor does
not have, and for a table too large to lay out, so handle the rejection in your route.

## Entry points

| Import                          | Contents                                               |
| ------------------------------- | ------------------------------------------------------ |
| `@ja/editor`                    | `Editor`, its types, `editorMenus`, helpers            |
| `@ja/editor/pure`               | Helpers that do not load tiptap                        |
| `@ja/editor/content`            | Extension sets, stored-content checks, `contentToHtml` |
| `@ja/editor/server/markdown`    | Markdown to JSON                                       |
| `@ja/editor/server/word/import` | `.docx` import (needs `jszip`, `mammoth`, `turndown`)  |
| `@ja/editor/server/word/export` | `.docx` export (needs `jszip`, `docx`, Node 22+)       |

## Theming

The editor follows the kit: `data-theme="dark"` on `<html>`, on an ancestor or on one
instance. Override `--ed-*` custom properties to change the editor alone, or kit tokens to
change both.

## Inside a kit overlay

`Dialog`, `Drawer` and `TaskModal` can hold the editor. **`Popover` is not a supported
container.** The slash menu is mounted on `body`, so a click on one of its commands counts as a
press outside and closes the popover, and the popover is small for the editor's floating panels.

**A minimized `TaskModal` keeps the editor mounted** in `@ja/ui` releases after 0.9.0, so the
text, undo history and a running upload survive. In 0.9.0 and earlier it unmounts its body, and
restoring it mounts a new editor from `initialValue`. There, keep the draft yourself, or the text
typed so far is lost:

```svelte
<script>
  // The stored document, or "" for a new one. A plain object, not `$state`: the editor reads
  // `initialValue` only when it mounts, and warns about a change after that.
  const draft = { json: "" };
</script>

<TaskModal bind:open title="Write">
  <Editor initialValue={draft.json} onchange={(editor) => (draft.json = editor.getValue())} />
</TaskModal>
```

An older `@ja/ui`, from before the snippet was renamed, takes the content as a `body` snippet instead.

When the editor unmounts, a pending `onchange` runs, so the last keystrokes are kept, and an
image upload still in progress is cancelled.

From a code block or a table, a dialog closes on the second Escape: the first hands the next Tab
to the browser (see [Keyboard](#keyboard)).

The editor's floating surfaces are `position: fixed`. Any host element around the editor that
sets `transform`, `filter` or `contain` becomes their containing block and offsets them.

## Develop

`pnpm dev` (playground, port 5002), `pnpm check`, `pnpm test`, `pnpm package`. Image upload in the
playground works under `pnpm dev` only. `pnpm package` ends by type-checking
[`typecheck/consumer.ts`](./typecheck/consumer.ts) against the built package.
See [docs/editor.md](./docs/editor.md).
