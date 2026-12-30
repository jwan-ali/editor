# Changelog

What an app needs to know before upgrading `@ja/editor`. Newest first.

## Unreleased

First package version, moved from WebLARS `src/lib/editor`. For code coming from there:

### Fixed

- A backslash in a link or image title no longer leaves HTML live in `getMarkdown()` output, where
  `marked` ran the title on into the text after it. Titles now write `\`, `&`, `<` and `>` as
  references, which the server import and the Markdown paste read back.
- `contentToHtml` and `createExportExtensions` write a refused link without an `href`. It was
  `href=""`, which opened the current page again.
- A pasted task item's checked state is always stored as `true` or `false`. Forged clipboard data
  could store any value, and `"false"` showed as checked.
- `getMarkdown()` no longer writes an image whose address could not be stored, such as
  `//host/x.png`, which whatever rendered the export would fetch. Only its alt text is written.
- A backtick in an image's alt text no longer leaves HTML live in `getMarkdown()` output. Alt text
  is now written with backticks escaped and `&`, `<` and `>` as references, and both the server
  import and the Markdown paste read those back. A backslash in alt text no longer doubles on
  re-import.
- A `|` in the title, alt text or address of an image in a table cell no longer splits the cell in
  `getMarkdown()` output, which could leave HTML live.
- `getMarkdown()` no longer lets these turn text into a link, an image or live HTML in other
  Markdown readers: link text that looks like a link, a bare address directly followed by
  formatting, code or a link, strikethrough directly followed by code (now written `<del>`), an
  empty list item with a list or code under it, a newline in text that left a blank line, and a
  `!` before text that follows a refused link. Several also lost content on re-import. Render
  the export's HTML through a sanitizer all the same (README, Markdown limits).
- Code could be read as live HTML by other Markdown readers when it sat in an inner numbered,
  lettered or roman list, or in a table cell. `getMarkdown()` now indents what is under a
  numbered item by the marker's width, adds a blank line where a list or code would be read as
  text, and writes a code block in a table cell as one code span per line.
- `@ja/editor/server/markdown` no longer adds a space to code that is indented by the marker's
  width under a numbered item, as Markdown from other tools is.
- An uploaded image is its own undo step, so one undo no longer takes text typed just before or
  after it. Each image of a batch is its own step too.
- A paste or drop with images and other files now says how many files were skipped.
- "Too large" messages round the sizes and use KB or bytes for small limits.
- A rejected file, or a cancelled image picker, no longer discards a pending Retry. A message
  shown beside that Retry says the earlier image can still be retried.
- A Google Docs list that skips levels no longer pastes empty items, or turns the numbered items
  after them into bullets.
- The `editor` that `actions` and `slashCommands` receive is typed with the editor's commands
  (`toggleBold`, `toggleHeading`, `getMarkdown` and so on). An app's type check used to know only
  Tiptap's core commands.
- A surrounding `<fieldset disabled>` now disables the editor. See Breaking.
- A command run against a readonly or disabled editor, such as an action finishing late, no longer
  changes the document. See Breaking.

### Added

- `ctx.signal` in `actions` and `slashCommands`: an `AbortSignal` aborted by `setValue`,
  `readonly`, `disabled` and unmount. Check it after an `await`, or a late write lands in the
  document `setValue` loaded.
- `EditorHandle.insertImage(file)`: uploads a file your code holds and inserts it, through the
  toolbar's upload path. Resolves to `false` when nothing was inserted.
- `contentToHtml(json)` in `@ja/editor/content`: a stored string as HTML, with no Tiptap import in
  the app. On a server it needs `happy-dom`, a new optional peer dependency (`^20.8.9`).
- `checkStoredContent(json)` in `@ja/editor/content`: whether the editor would load a stored
  string, for checking a database before an upgrade. Resolves to `null` or an `Error` with the
  `oncontenterror` message.
- Props `disabled`, `id`, `name` (submits the JSON with the surrounding form), `required`,
  `aria-describedby`, `aria-invalid` and `class`.
- Props `onfocus`, `onblur` and `autofocus`, and `data-*` attributes on the editor's outer element.
  `onfocus` and `onblur` follow the editor as a whole, toolbar and menus included, and a pending
  `onchange` runs before `onblur`.
- `labels` reaches every string the editor shows or announces, through the new groups
  `menuActions`, `commands`, `blockTypes`, `alignments`, `colors`, `codeBlock` and `messages`.
- `EditorHandle.isEmpty()` and `focus()`. `setValue` also accepts `null`.
- Types `UploadProgress` and `ContextMenuActionCtx` are exported.
- `initialValue={null}` is accepted and means an empty document.
- `docxToPageContent`'s `helpers` argument is optional, and so is each helper in it: what you
  leave out uses the editor's own. The default `htmlToMarkdown` needs the new optional peer
  dependency `turndown` `^7.2.4`. If you pass your own, nothing changes for you.
- `actions`: your own buttons for one editor's text, link or image menu, with optional
  `pressed`, `copies`, `needsSafeHref` and `showInReadonly`.
- `slashCommands`: your own commands in one editor's `/` menu, with the type
  `SlashCommandAction`.
- Props `placeholder` and `maxImageBytes`.
- `onEditorError(handler)` reports the failures the editor contains, from every editor on the
  page, and returns the unsubscribe function.
- Type `UploadImageOptions`.
- `labels` also translates `loading`, `loadFailed`, `retry`, `moreBelow` and `emptyDocument`.
- Escape, then Tab or Shift+Tab, moves focus out of a code block or a table, where Tab is
  otherwise the editor's. The editor says so at its bottom edge once a Tab has been used there,
  and the editing area is described by the same sentence. `labels.tabExitHint` translates it.
- The editing area's description names Shift+F10 (actions) and Alt+Shift+T (table actions).
  `labels.menuShortcutHint` and `labels.tableShortcutHint` translate them.
- A plain-text paste that looks like Markdown stays as typed and is offered a **Convert** button,
  up to 100,000 characters. The button sits at the top right,
  under the toolbar. `labels.markdownOffer`
  translates it. While it is shown, Shift+F10 goes to it and Escape dismisses it.

### Fixed

- A table with overlapping spans no longer throws on "add row", "toggle header row" and other
  table commands, whether it was pasted or stored that way.
- A table with overlapping spans or short rows is now repaired without moving a cell: a span that
  runs into another is narrowed, and empty cells go at the end of a row. It used to gain cells at
  the start of some rows, which moved text to another column.
- `setValue` closes the link and image forms, the link preview and the toolbar's link panel, and
  forgets the link draft. Left open, they could write the previous document's link and text into
  the new one.
- An `$effect` that calls `setValue` no longer subscribes to what `oncontenterror` reads or to the
  editor's props. It could run until Svelte threw `effect_update_depth_exceeded`.
- Leaving a document during an image upload no longer loses a save that was held for the upload.
  See the callback order under Breaking.
- A cancelled upload is dropped at once, also when your `uploadImage` ignores the abort signal.
  It used to stay in memory for 30 seconds or more.
- The toolbar shows the block type and alignment at the caret as soon as the editor has loaded,
  not only after the first click or edit.
- A bubble action run from the keyboard that opens a dialog leaves focus in the dialog. Focus
  used to jump back to the text behind it, where typing changed the document. Such an action's
  `run` is now called with the text focused, not the bubble's button.
- Inside a kit `Dialog` or `Drawer`, Escape with an editor tooltip showing hides only the tip. It
  used to close the overlay too. A test that closed one with a single press while a tip was up
  presses twice.
- The `@ja/ui` peer range also takes 0.7 and 0.8.
- A code block added to a short document that had none now has its language menu and syntax
  colours, and Tab indents in it. The code block chunk (about 124 KB gzip) is now loaded by
  every editor, not skipped for such a document.
- Tab on a code block's frame no longer indents or adds a table row at the caret.
- Inside a kit `Dialog` or `Drawer`, Escape with the caret in a code block or a table no longer
  closes the overlay at once. The next Escape does. A test that closed one from there with a
  single press presses twice.
- The editing area's `aria-describedby` holds two ids after yours: the shortcuts and the Tab
  sentence. A test that compared the whole value finds three ids.
- WCAG 2.2 AA:
  - A tooltip stays up with the pointer on it.
  - In forced colors, a pressed button is filled and a selected swatch has a thick border. Both
    used to look like the focus ring.
  - The link card's URL uses `--ed-link`, not `--ed-primary`, and reads in the dark theme.
  - The slash menu no longer announces "No matching commands" between keystrokes.
  - Tab or Shift+Tab from an open toolbar or bubble menu goes on from the button that opened it.
  - The find counter is announced as "1 of 3". `labels.findControls.matchPosition` translates it,
    with `{index}` and `{total}`.
  - "Match case" and "Use regular expression" are 24px wide, and a task's checkbox has a 24px
    press target.
- In the dark theme, fields in the find bar, the link and image forms and the table panel no longer
  take the colour of the panel behind them. They use the kit's `ui-raised-fields` class; a kit
  without that class leaves them as they were.

### Breaking

- An empty string in `labels` now always means the default name. In the single names (`toolbar`,
  `link`, `retry` and so on) it used to be written as it was, which left a control without an
  accessible name. To hide a hint such as `tabExitHint`, there is no replacement.
- Svelte 5.56.5 or newer is required (was any Svelte 5). The components use declaration tags,
  which older versions cannot compile. Update `svelte` in the app.
- `internals`: the table commands moved from `table-handles` to `table-commands`, and the type
  `TableBandSide` is gone. Use `HandleSide`, the same union.
- `internals`: `messages` is required by `createUploadState`, `createFindState`,
  `createEditorShellState`, `createBubbleActionPredicates` and `wireEditorInstance`. Pass
  `DEFAULT_MESSAGES`, now exported there, or your own.
- `internals`: `createContextMenuState` requires `getMenus`, `caretTick` and `closeOrphanPalettes`,
  and `createEditorShellState` requires `getWrapEl` and `getLabels`. Pass `() => editorMenus`,
  `createCaretTick()` (exported there), `() => {}`, `() => null` and `() => undefined` for the old defaults. The
  caller ends the counter it passes with `destroy()`.
- `internals`: `createUploadState` requires `canUpload` and `onUploadingChange`. Pass `() => true` and
  `() => {}` for the old behaviour. Call `reportUploading()` in an `$effect` to hear of changes.
- `internals`: the upload store has one insert function, `uploadAndInsert(files, { at, skipped })`, in
  place of `uploadAndInsert(file)` and `uploadAndInsertFiles(files, at, skipped)`. It resolves to the
  number of images inserted, and the type `UploadOutcome` is gone.
- `internals`: every member of `wireEditorInstance`'s argument is required. Pass a function that does
  nothing, or returns `undefined`, for one you left out.
- The table size grid's hover announcement needs `MediaQueryList.addEventListener` (Safari 14).
- `internals`: a `PaletteConfig` has `action` (the toolbar control that opens it) and `icon` in
  place of `label`.
- The panel store's actions are attachments: use `{@attach panel.panelAttachment}` for
  `use:panel.panelAction` and `{@attach panel.triggerAttachment(id)}` for
  `use:panel.triggerAction={id}`. `adoptPanelEl` is gone: the attachment re-runs on a slot change.
- The upload store's `clearImageStatus()` (`createUploadState` in `internals`) is now
  `dismissImageStatus()`: during an upload it hides the row and keeps the batch.
- The bubble store (`createContextMenuState` in `internals`) hands out its two forms' stores
  instead of forwarding their fields. `contextLinkOpen`, `contextLinkUrl`, `contextLinkText`,
  `contextLinkInput`, `contextLinkTextInput`, `contextLinkHasLink`, `linkHref`,
  `adoptLinkMirror` and `markHref` are now on `bubble.link`. `contextImageAltOpen`,
  `contextImageAlt` and `contextImageAltInput` are `bubble.imageAlt.open`, `.alt` and `.input`.
  `openLinkForm`, `resolveDisplayHref` and `panelHooks` are on `bubble.link` too.
- `@ja/editor/internals` no longer exports `createFormIds`. In a component, use Svelte's
  `$props.id()`.
- The panel store (`createPanelState`, and the `panel` of `createEditorShellState`, both from
  `internals`) no longer has `getFindTrigger()`. Use `getTrigger('find')`.
- The `@tiptap/*` dependencies start at `3.35.3` (`@tiptap/extension-find-and-replace` is exactly
  `3.35.3`), which has the fixes for GHSA-j95f-988m-3j2f and GHSA-cp6q-959q-f8rh. An app that
  installs or overrides `@tiptap/*` itself moves every one of them to `3.35.3` or later. The
  document schema is unchanged.
- The optional `happy-dom` peer is `^21.0.4`, replacing `^20.8.9`: every 20.x release has the
  server-side request forgery GHSA-c8p4-j97h-3vg8 or the code execution GHSA-834v-8h66-3h79.
  Install `happy-dom@^21.0.4`.
- A link to a UNC path (two leading slashes, at least one a `\`, as in `\\server\share`) is no
  longer clickable, as `file:` links already were not. `isRenderableHref` returns `false` for it,
  the rendered `href` is empty, Open and Copy URL are disabled, pasted HTML loses the link, and it
  cannot be set on selected text. Stored documents load and save as before. There is no
  replacement: link to an `https:` address.
- The upload bar uses `Progress`'s `formatValue`, which `@ja/ui` 0.9.0 has. On
  0.6 to 0.8 the bar still works, but assistive tech hears the percentage during a batch and not
  "2 of 5 images". Upgrade the kit with the editor.
- The toolbar is one Tab stop. Tab no longer goes from button to button: use the arrow keys,
  Home and End. A test that tabbed to a toolbar button presses arrows instead.
- When unmount, `setValue`, `readonly` or `disabled` cancels an upload, `onuploadingchange(false)`
  now comes before the pending `onchange`, not after it. Both still see the document being left. In
  the `false` handler, read `getValue()` from the handle instead of a copy that `onchange` stored,
  which may not have the last edit yet.
- Word export uses the `docx` library. Replace the `html-to-docx` peer dependency with
  `docx` `^9.21.0` (`pnpm remove html-to-docx && pnpm add docx`). `docx` needs Node 22 or
  later. `jszip` is still needed.
- `pageContentToDocx` now throws for a string that is not a stored document (invalid JSON,
  HTML, `{}`), for an unknown mark, and for a table over 1000 columns or 50,000 grid cells.
  It used to return a blank `.docx` for the first. Handle the rejection where you call it.
- Exported `.docx` files look different: A4 paper with 2.54 cm margins, the `docx` library's
  heading styles, and code, quotes and task boxes drawn as described in the README.
- The `@ja/ui` peer starts at `0.6.0`, which renames every colour token to `--color-*` / `--shadow-*`.
  The editor reads the new names, so it does not work with an older kit. An app that overrode an
  old kit token to restyle the editor renames it, using the table in the kit's CHANGELOG (0.6.0).
- `setValue` no longer repairs an irregular table as it loads it. It used to add empty cells,
  which could move text to another column, change column widths and row spans, and remove a
  table with no cells. It now keeps the table as stored, as `initialValue` does, and repairs it
  once it is edited. Code that used `setValue` and `getValue` to tidy stored tables no longer
  does that.
- Types: `EditorFns` is now `EditorHandle`, `HostProps` is now `EditorProps`.
- `registerContextAction` and `unregisterContextAction` are gone. Pass `actions` to the editor;
  an action now needs `menu` and `run`, and needs no entry in `menus`.
- `COPY_ACTION_IDS`, `TOGGLE_ACTION_IDS`, `HREF_GATED_ACTION_IDS`, `isCopyAction`,
  `isToggleAction` and `isHrefGatedAction` are gone. Set `copies`, `pressed` or `needsSafeHref`
  on the action.
- `ContextMenuAction.readonlySafe` is now `showInReadonly`. `hook` and `palette` are gone from the
  type.
- `UploadResult`: a cancelled upload is `{ aborted: true }`, no longer `{ error: "" }`. An empty
  `error` without a `url` now shows the upload-failed message.
- `@ja/editor` exports less. Gone, with no replacement: `resolveMenuActions`, the message strings
  and message functions, the timing constants, `PLAIN_TEXT_INPUT_ATTRS`, `PROSE_INPUT_ATTRS`,
  the colour tables and `isSafeCssColor`, `SwatchHex`, `MAX_IMAGE_MB`,
  `MAX_SHAPE_TEST_LENGTH`, the language catalog (`buildLanguageOptions`,
  `compareLanguageLabels`, `GROUP_ORDER` and their types) and `createClientExtensions` with
  `ClientExtensionOpts`. `createImportExtensions` and `createExportExtensions` are on
  `@ja/editor/content`; `REVOKE_OBJECT_URL_MS` and `COPY_FLASH_MS` are on `@ja/editor/pure`.
- Callback props are lowercase: `onReady` → `onready`, `onUpdate` → `onchange`,
  `onContentError` → `oncontenterror`, `onUploadingChange` → `onuploadingchange`,
  `onFindOpen` → `onfindopenchange`, `onUpdateDebounceMs` → `changeDebounceMs`.
- The `onError` prop is gone. Subscribe with `onEditorError(handler)`, once for the page.
- `EditorHandle.getJSON()` and `setJSON()` are now `getValue()` and `setValue()`. What is stored
  is unchanged.
- `uploadImageFile(file, url, signal, onProgress)` is now
  `uploadImageFile(file, url, { signal, onProgress, maxBytes })`.
- `uploadAndInsertImage` and `UploadAndInsertOptions` are gone. Call `insertImage(file)` on the
  `EditorHandle`: it uses the editor's `uploadImage` or `uploadUrl`, and shows its own messages.
  The old helper could put an image into the document `setValue` had since loaded, or into a
  readonly one.
- A surrounding `<fieldset disabled>` disables the editor as the `disabled` prop does: it cannot be
  edited or focused, `name` is not submitted and uploads are cancelled. It used to stay editable.
  Move the editor out of a fieldset that must not reach it.
- A readonly or disabled editor drops every document change made through the raw `editor`, so a
  `showInReadonly` action that edits no longer does. Load a new document with `setValue`.
- `ContextMenuActionCtx` has a required `signal`. A test that calls `run` or `pressed` itself
  passes one, e.g. `new AbortController().signal`.
- `ariaLabel` is now `aria-label` and `ariaLabelledby` is now `aria-labelledby`.
- `onUpdate(markdown)` is now `onchange(editor)`: call `editor.getMarkdown()` or
  `editor.getValue()` for what you save. Nothing is serialized unless you ask, so the DEV warning
  about `onUpdate` on a large document is gone.
- `readonly`, `aria-label` and `aria-labelledby` take effect when they change. Remove a
  `{#key readonly}` around the editor: it throws away the undo history.
- CSS properties the editor declared but no longer used are gone; setting them had no effect. If
  your own CSS reads one, use the kit's token: `--ed-fs-md` → `--font-size-sm`,
  `--ed-shadow-tip` → `--shadow-bubble`, `--ed-tip-max-w` → `--size-tooltip-max`,
  `--ed-ctl-h`, `--ed-ctl-xs` and `--ed-btn-h` → `--size-input-sm`, the nearest (28px).
- `--ed-find-rgb` and `--ed-hairline-outline` are gone. Set `--ed-find-match` and `--ed-find-current`
  for the find highlight; the outline was never visible in a browser with `color-mix()`.
- Browsers without `color-mix()` (before Chrome 111, Safari 16.2 and Firefox 113) no longer get plain
  colours instead, so tints such as the find highlight are missing there.
- Class names, if your own CSS targets the editor's: `ed-disabled` → `is-disabled`, `ed-ic-s` →
  `ed-ic--sm` (now beside `ed-ic`), `ed-item-lbl` → `ed-item-label`, `ed-tgrid-lbl` →
  `ed-tgrid-label`, `ed-trig--lbl` → `ed-trig--label`, `code-lang-lbl` → `code-lang-label` and
  `code-lang-opt-lbl` → `code-lang-opt-label`. `ed-ic-sp` is gone; it had no effect.
- Import from `@ja/editor` (see README for the entry points) and import `@ja/ui/tokens.css`.
- Needs `@ja/ui` 0.5.0 or later.
- A stored string the editor cannot load unchanged now locks it: it shows an empty, read-only
  document, `oncontenterror` fires, and `getValue()` returns the string as it was. This covers
  invalid JSON, broken structure and unknown nodes, marks, attributes or keys. Unknown
  attributes and keys used to be dropped without a word, so check stored documents before
  upgrading. The `oncontenterror` messages changed, and it no longer fires for an insert
  refused after mount (`onEditorError` does).
- A `setValue` that throws while applying a document locks the editor the same way, with
  "Stored content could not be loaded". It used to leave the previous document on screen and
  editable without telling the host, so the next save could write one record into another.
- `setValue` starts a new undo history. Ctrl+Z used to bring back the previous document, or insert
  text deleted from it into the new one. For a change the user can undo, use the editor's commands
  (`ctx.editor` in an action or slash command) instead.
- `getValue()` returns `''` only for one blank paragraph. An empty table, heading, list, quote,
  code block, centred paragraph or several blank lines are now saved; they used to be `''`.
- A pending `onchange` is no longer dropped. It runs at once on unmount, before `setValue`
  replaces the document, and when the page is hidden or closed. If `onchange` saves to a record
  id, change the id after `setValue` returns. A save made while the page closes needs `keepalive`
  or `sendBeacon` to get through.
- After unmount, `EditorHandle.getValue()` and `getMarkdown()` return the final document. They used
  to return `''`, so a save from `onDestroy` could overwrite a stored document with nothing.
- `DEFAULT_WEBLARS_UPLOAD_URL` is gone. Pass `uploadUrl` or `uploadImage`.
- Dark mode is `data-theme="dark"`. The `.dark` class and `data-ed-theme` are no longer read.
- `setValue` now cancels uploads in progress and drops a pending Retry, even when the new document
  equals the current one. Instead of echoing a saved document back through `setValue`, keep the
  editor's own copy.
- Pasted text is no longer turned into formatting: `**bold**`, `__init__` or `*x*` stay as
  pasted. Links are still detected, and typing the same characters still formats.
- `ContextMenuAction.run` may return a promise that resolves to nothing. Code that calls `run`
  itself and types the result `Promise<boolean>` must accept `Promise<boolean | void>`; only
  `false` means the action failed.

### Security

Changes of behaviour, compared with WebLARS:

- `hasSafeContentAttributes` now rejects a document nested deeper than
  `MAX_CONTENT_WALK_DEPTH` (it used to accept that part unchecked), and a table
  `colwidth` that is not a list of whole widths from 0 to 10000.
- Clicking a link while editing no longer opens it. It did so without `noopener`, giving
  the opened page a handle on the editor's tab. Use the link bubble's Open action.

Fixed:

- On a link with a refused URL, such as a `javascript:` or `file:` one, Open, Copy URL and
  `needsSafeHref` actions looked enabled, and the link card showed no URL. They are now disabled,
  the card shows the URL as text, and `ctx.href` is `''` in `run` and `pressed`.
- Word export wrote a UNC path, or a `//host` address, into the `.docx` as it was, which Word on
  Windows may open as a network share. A UNC link is now plain text, and `//host` is written as
  `https://host`.
- An image whose source is refused exported its alt text unescaped in `getMarkdown()` output, so
  HTML in it went live in a page rendered from that Markdown. It is now escaped.
- A document holding the characters U+FDD0 to U+FDD3, which a paste can bring in, could turn a
  title into live HTML, or a link address into a `javascript:` link, in a page rendered from
  `getMarkdown()` output. The output now leaves them out. Stored documents are unchanged.
- A link written with character references, such as `javascript&colon;…`, became a live
  `javascript:` link in a page rendered from `getMarkdown()` output. In a link or image address
  without a scheme, the `&` of a reference now exports as `%26`. Stored documents are unchanged.
- A crafted clipboard could paste an alignment that `hasSafeContentAttributes` refuses, or an
  invalid heading level or list numbering. Pasted and dropped content now loses them.
- Removing an editor that had focus, as `{#key}` or `{#if}` does, threw Svelte's
  `state_unsafe_mutation`.
- A table `colwidth` could inject CSS into `getHTML()` and `generateHTML()` output.
- Code containing backticks could leave its code block or span in `getMarkdown()` output,
  turning any HTML inside it live for a renderer that allows raw HTML.
- A table nested past the depth cap kept an unbounded `colspan`, which could freeze the page.
- Pasted links with several classes or an unusual `target` or `rel`, and typed
  `![alt](src)` with a refused source, made a document that failed
  `hasSafeContentAttributes`. A pasted link's `class` is now dropped.
- A link stored with `rel: null` rendered `target="_blank"` without `rel`.
- Pasted and dropped tables are repaired like loaded ones.
- A pasted code block with a language `hasSafeContentAttributes` refuses no longer keeps it.
- `setValue('')` clears the document. It used to keep the previous one and report an error, as
  did `setValue` with an invalid string, so a reused editor could save one record into another.
- `setValue` turned an address written as plain text (`www.example.com`, also `install.sh`) into
  a link when it ended the first block of text and another block followed. This also brought back
  links the user had removed. Documents saved after such a load can hold these links.
- A document with an unknown node used to leave a blank editable editor that saved `''`.
- Markdown and Word import no longer refuse a whole file over a code fence such as
  `js {1,3}`: the first word is kept if it is a valid language, else none.
- Text in `getMarkdown()` output could read back as something else: a paragraph starting `#`,
  `-`, `1.` or `Dr.` became a heading or list, `|` broke a table, bold next to punctuation
  became asterisks, and line breaks split headings, task items or paragraphs. The output now carries
  backslash escapes, numeric character references and `<br>` where needed, so compare
  documents, not Markdown strings. README lists what Markdown still cannot keep.
- Markdown import reads `<br>`, `<em>`, `<strong>`, `<del>` and numeric character references
  on a server. They were literal text. The readers are part of `createImportExtensions()` and
  `createExportExtensions()`.
- Markdown import no longer refuses a whole file over an empty quote or numbered item.

### Added

- `onUploadingChange`, called when an image upload starts or ends. Hold a save while it is
  `true`, or the saved document lacks the image.
- The `UploadProgress` and `ContextMenuActionCtx` types are exported from `@ja/editor`.
- `initialValue` accepts `null`, as an empty document.
- A custom action's `run` can be `async` without returning a value.

### Changed

- With neither `uploadUrl` nor `uploadImage`, there is no Image button or `/image` command, and a
  pasted or dropped image is refused with "Images can't be uploaded here." Picking a file used
  to end in a message meant for developers.
- A dropped image lands where it was dropped, not at the caret.
- `/image` shows progress, Cancel and Retry, like the toolbar button.
- The 30 s upload ceiling now counts from the last progress, so a slow upload that keeps moving
  is not cut off.
- A paste from Word or Excel takes the text and ignores the picture of it on the clipboard.
- An uploaded image is no longer left selected. If the caret has not moved, it goes to the line
  after the image, and an empty paragraph is added when there is none; otherwise the selection is
  left alone. This applies to `insertImage` too.
- Code highlighting re-reads only the block you edit. A block with no language keeps the
  detected one while you type and is detected again after a half-second pause, so a new block
  has no colours until then.
- `@tiptap/extension-code-block-lowlight` is no longer a dependency.
- Buttons, text fields and the loading skeleton are the kit's; colours, radii, spacing and
  layers come from kit tokens.
- The upload progress bar is the kit's `Progress`, so it takes the kit's `--accent` and no longer
  follows `--ed-primary`. The `.ed-imgbar-fill` and `.ed-imgbar--indeterminate` classes and the
  `--ed-dur-sheen` token are gone.

### Fixed

- Word import dropped GIF images without a warning. They are kept now. With your own
  `sniffImage`, it has to name GIF too. Serve `.gif` from your uploads.
- Word import lost strikethrough, and bold or italic between a letter and punctuation came in
  as literal asterisks. Typed text such as `~~x~~`, `&amp;`, `<strong>`, `++x++` or `==x==`
  turned into formatting or another character, and a plain-text address holding `_` got
  backslashes in its link. These apply to the default `htmlToMarkdown`; your own is unchanged.
- Word import lost merged table cells. They are restored where the imported table lines up
  with the original.
- Markdown and Word import dropped the address of a link around inline code or an image. A
  link now stays on the code, which loses its code style, and the address of a linked image is
  written as a link under it.
- `@ja/editor/content`, `/pure` and the `/server/*` entries failed in plain Node with
  `ERR_MODULE_NOT_FOUND`. They load without a bundler now.
- Markdown and Word import failed on the whole file when an image with a relative, `data:` or
  `//host` address stood on its own or in a quote. The image becomes its description.
- Markdown and Word import dropped the cells a table row had beyond its header, which a merged
  header cell in a Word table produces. The table is widened instead; one that would pass
  50,000 cells that way is refused. Converting pasted Markdown keeps them too.
- Word export left out content without an error: task lists, a second paragraph or nested
  list in a list item, an image in a quote, a table in a list item. It also lost italic
  under bold, underline under italic, strikethrough, inline code, text colour, highlight,
  dividers, list start numbers and code line breaks. All are written now. A local GIF is
  embedded, and an image that cannot be embedded is named instead of removed.
- Pressing End while the slash menu opens no longer leaves the last row partly hidden.
- Inserting a table row or column no longer logs a ProseMirror "TextSelection endpoint" warning.
- Typing just after an image was uploaded could replace it.
- A finishing upload pulled the caret away from where the user was typing.
- Several pasted or dropped images were inserted in reverse order.
- An upload still running during `setValue` put its image into the new document.
- Pasting deleted `*`, `_`, `~`, `=` and backtick characters that looked like Markdown.
- Lists pasted from Word arrived as paragraphs with typed bullets.
- Highlights from Word and Google Docs, and Google Docs checklists, were lost on paste.
- Pasted images that could not be kept disappeared without a word.
- Dropping a file that is not an image, or any file on the toolbar, opened it in the browser.
- A file too large or of the wrong format offered a Retry that could not succeed. One just over
  the limit read "5.0 MB — maximum 5 MB".
- After a divider was added to an empty document, Chrome typed above it.
- PowerShell, Dockerfile and nginx blocks are recoloured when their grammars finish loading.
- On a narrow screen, the table-size panel's Insert button no longer sticks out past the panel.
- Editing a link from its preview card no longer inserts a second link beside it. It did so
  whenever text came before the link in its paragraph, so check stored documents for a link
  repeated back to back with the old and the new address.
- Changing only a link's address keeps its display text and formatting. Bold and colour inside
  the link were dropped, and a label over 100 characters could be cut to 100. A label over 400
  characters now leaves "Display text" empty, which keeps it.
- Tab moves between the controls of the link card, the link form and the alt-text form. It used
  to close them and drop what was typed. The bubble closes when Tab takes focus out of it.
- Opening the link form or the alt-text form by keyboard keeps focus in the form.
- Pressed toolbar and bubble buttons have a ring. Their fill was invisible in dark mode.
- Image actions work from the keyboard: arrow onto the image, then press the context-menu key or
  Shift+F10. A selected image now has a focus ring, and its menu is no longer replaced by the
  text bubble when focus moves into it.
- Table row and column actions work from the keyboard: Alt+Shift+T focuses the current row's
  handle, Tab reaches the column handle, and Escape returns to the text. Over a merged cell or a
  multi-cell selection the key still opens "Merge or split cells".
- Moving a row or column with Alt+Arrow keeps focus on its handle. Browsers dropped it after one
  move and removed the handles.
- Coloured text is readable on the light theme. Colours lighter than 4.5:1 allows are painted
  darker (yellow reads as dark gold); stored documents keep the colour that was picked.
- Black and other dark text is readable on the dark theme. Pasted text often carries such a
  colour. The picker's colours look as before.
- The slash menu's selected row has a ring. Its fill was barely visible.
- The upload status row shows during every toolbar, paste and drop upload, with its progress bar
  and Cancel. It used to appear only once there was a message, so a normal upload could not be
  cancelled. Dismissing a message mid-upload keeps the upload's progress.
- In Windows high-contrast mode, error text and destructive controls are readable: they are
  marked with a background, not written in the highlighter colour.
- Escape with the caret in the text closes the selection bubble and link card. It used to do
  nothing there.
- Inside a `@ja/ui` `Dialog` or `Drawer`, Escape that closes something in the editor no longer
  closes the dialog too.
- Closing the find bar with Escape no longer throws.
- Removing a focused control that shows a tooltip no longer throws `state_unsafe_mutation`.
- Escape closes the menu of a clicked table handle, and cancels a row or column drag. In a kit
  `Dialog` or `Drawer` it used to close the whole dialog.
- A sideways touch drag on a table handle no longer swipes a kit `Drawer` shut.
- Ctrl/Cmd+F in a modal that does not contain the editor is left to the browser. A read-only
  editor behind the modal used to open its find bar there and take focus.
- The slash menu closes when focus moves elsewhere, so it no longer stays on top of a dialog
  that opens over the editor.
- The table menu opened with `Alt+Shift+T` or the context-menu key no longer closes right after
  it opens. It now opens only over a merged cell or a multi-cell selection, where "Merge or split
  cells" can run. Elsewhere in a table the context-menu key shows the text bubble for a
  selection, and the browser's own menu at a bare caret.
- The Insert table button no longer advertises `Alt+Shift+T`, which never inserted a table. The
  key still opens the table menu.
- Fixed in `@ja/ui`, so these need a version newer than 0.3.0: Tab that indents a list or moves
  between table cells no longer also moves focus in a `Dialog`, `Drawer` or `TaskModal`, and
  popups are no longer offset in a movable or centred dialog.

`@ja/ui` `Popover` is not a supported container for the editor; see the README.
