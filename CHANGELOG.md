# Changelog

What an app needs to know before upgrading `@ja/editor`. Newest first.

## Unreleased

First package version, moved from WebLARS `src/lib/editor`. For code coming from there:

### Added

- Props `disabled`, `id`, `name` (submits the JSON with the surrounding form), `required`,
  `aria-describedby`, `aria-invalid` and `class`.
- `EditorHandle.isEmpty()` and `focus()`. `setJSON` also accepts `null`.
- Types `UploadProgress` and `ContextMenuActionCtx` are exported.
- `initialValue={null}` is accepted and means an empty document.
- `actions`: your own buttons for one editor's text, link or image menu, with optional
  `pressed`, `copies`, `needsSafeHref` and `readonly`.
- `slashCommands`: your own commands in one editor's `/` menu, with the type
  `SlashCommandAction`.
- Props `placeholder` and `maxImageBytes`. `uploadImageFile` and `uploadAndInsertImage` take the
  limit as a new last argument.
- `labels` also translates `loading`, `loadFailed`, `retry`, `moreBelow` and `emptyDocument`.

### Breaking

- Types: `EditorFns` is now `EditorHandle`, `HostProps` is now `EditorProps`.
- `registerContextAction` and `unregisterContextAction` are gone. Pass `actions` to the editor;
  an action now needs `menu` and `run`, and needs no entry in `menus`.
- `COPY_ACTION_IDS`, `TOGGLE_ACTION_IDS`, `HREF_GATED_ACTION_IDS`, `isCopyAction`,
  `isToggleAction` and `isHrefGatedAction` are gone. Set `copies`, `pressed` or `needsSafeHref`
  on the action.
- `ContextMenuAction.readonlySafe` is now `readonly`. `hook` and `palette` are gone from the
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
- Callback props are lowercase: `onReady` → `onready`, `onUpdate` → `onchange`, `onError` →
  `onerror`, `onContentError` → `oncontenterror`, `onUploadingChange` → `onuploadingchange`,
  `onFindOpen` → `onfindopenchange`, `onUpdateDebounceMs` → `changeDebounceMs`.
- `ariaLabel` is now `aria-label` and `ariaLabelledby` is now `aria-labelledby`.
- `onUpdate(markdown)` is now `onchange(editor)`: call `editor.getMarkdown()` or
  `editor.getJSON()` for what you save. Nothing is serialized unless you ask, so the DEV warning
  about `onUpdate` on a large document is gone.
- `readonly`, `aria-label` and `aria-labelledby` take effect when they change. Remove a
  `{#key readonly}` around the editor: it throws away the undo history.
- `internals`: `wireEditorInstance` takes getters (`getReadonly`, `getDisabled`, `getSurface`,
  `getOnChange`, `getChangeDebounceMs`) instead of `readonly`, `ariaLabel`, `ariaLabelledby`,
  `getOnUpdate` and `getUpdateDebounceMs`. The returned instance also has `handle` and `sync`.
- `internals`: `isHttpOrRootRelativeUrl` (use `isStorableImageSource`, which also
  refuses `#anchor`), `caretHeaderPressedState` (use `headerPressedState` with `caretCellInfo`) and
  `isPlatformReady` (use a store's `platformReady`) are gone. So are the store methods
  `refreshToolbarDeferred` and `refreshContextMenuDeferred`: schedule `refreshToolbar` and
  `refreshContextMenu` on a `createRafCoalescer`. `caretCellInfo` no longer returns `spanned`, and
  `headerPressedState` no longer takes a fourth argument.
- `internals`: `TOOLTIP_MAX_WIDTH_PX` is 280 instead of 320, to match the kit's
  `--size-tooltip-max`. If you relied on the old width, use your own number.
- CSS properties the editor declared but no longer used are gone; setting them had no effect. If
  your own CSS reads one, use the kit's token: `--ed-fs-md` → `--font-size-sm`,
  `--ed-shadow-tip` → `--shadow-bubble`, `--ed-tip-max-w` → `--size-tooltip-max`,
  `--ed-ctl-h`, `--ed-ctl-xs` and `--ed-btn-h` → `--size-input-sm`, the nearest (28px).
- Class names, if your own CSS targets the editor's: `ed-disabled` → `is-disabled`, `ed-ic-s` →
  `ed-ic--sm` (now beside `ed-ic`), `ed-item-lbl` → `ed-item-label`, `ed-tgrid-lbl` →
  `ed-tgrid-label`, `ed-trig--lbl` → `ed-trig--label`, `code-lang-lbl` → `code-lang-label` and
  `code-lang-opt-lbl` → `code-lang-opt-label`. `ed-ic-sp` is gone; it had no effect.
- Import from `@ja/editor` (see README for the entry points) and import `@ja/ui/tokens.css`.
- Needs `@ja/ui` 0.4.0 or later.
- A stored string the editor cannot load unchanged now locks it: it shows an empty, read-only
  document, `oncontenterror` fires, and `getJSON()` returns the string as it was. This covers
  invalid JSON, broken structure and unknown nodes, marks, attributes or keys. Unknown
  attributes and keys used to be dropped without a word, so check stored documents before
  upgrading. The `oncontenterror` messages changed, and it no longer fires for an insert
  refused after mount (`onerror` does).
- `getJSON()` returns `''` only for one blank paragraph. An empty table, heading, list, quote,
  code block, centred paragraph or several blank lines are now saved; they used to be `''`.
- A pending `onchange` is no longer dropped. It runs at once on unmount, before `setJSON`
  replaces the document, and when the page is hidden or closed. If `onchange` saves to a record
  id, change the id after `setJSON` returns. A save made while the page closes needs `keepalive`
  or `sendBeacon` to get through.
- After unmount, `EditorHandle.getJSON()` and `getMarkdown()` return the final document. They used
  to return `''`, so a save from `onDestroy` could overwrite a stored document with nothing.
- `DEFAULT_WEBLARS_UPLOAD_URL` is gone. Pass `uploadUrl` or `uploadImage`.
- Dark mode is `data-theme="dark"`. The `.dark` class and `data-ed-theme` are no longer read.
- `setJSON` now cancels uploads in progress and drops a pending Retry, even when the new document
  equals the current one. Instead of echoing a saved document back through `setJSON`, keep the
  editor's own copy.
- Pasted text is no longer turned into formatting: `**bold**`, `__init__` or `*x*` stay as
  pasted. Links are still detected, and typing the same characters still formats.
- `internals`: `setSlashUploadHandler`, `setSlashProgressHandler`, `setSlashErrorHandler` and
  their getters are gone. Register one `setSlashImageHandler(editor, pickImage)` instead, with
  `pickImage` from `createUploadState`. Its `reportProgress` is gone too.
- `internals`: `wireEditorInstance` no longer takes `uploadImage` or `uploadProgress`. Pass
  `pickImage`.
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
- `setJSON('')` clears the document. It used to keep the previous one and report an error, as
  did `setJSON` with an invalid string, so a reused editor could save one record into another.
- A document with an unknown node used to leave a blank editable editor that saved `''`.
- Markdown and Word import no longer refuse a whole file over a code fence such as
  `js {1,3}`: the first word is kept if it is a valid language, else none.
- Text in `getMarkdown()` output could read back as something else: a paragraph starting `#`,
  `-`, `1.` or `Dr.` became a heading or list, `|` broke a table, bold next to punctuation
  became asterisks, and line breaks split headings, task items or paragraphs. The output now carries
  backslash escapes, numeric character references and `<br>` where needed, so compare
  documents, not Markdown strings. README lists what Markdown still cannot keep.
- Markdown import reads `<br>`, `<em>`, `<strong>` and numeric character references on a
  server. They were literal text. The readers are part of `createImportExtensions()` and
  `createExportExtensions()`.
- Markdown import no longer refuses a whole file over an empty quote or numbered item.

### Added

- `onUploadingChange`, called when an image upload starts or ends. Hold a save while it is
  `true`, or the saved document lacks the image.
- The `UploadProgress` and `ContextMenuActionCtx` types are exported from `@ja/editor`.
- `initialValue` accepts `null`, as an empty document.
- A custom action's `run` can be `async` without returning a value.

### Changed

- A dropped image lands where it was dropped, not at the caret.
- `/image` shows progress, Cancel and Retry, like the toolbar button.
- The 30 s upload ceiling now counts from the last progress, so a slow upload that keeps moving
  is not cut off.
- A paste from Word or Excel takes the text and ignores the picture of it on the clipboard.
- An uploaded image is no longer left selected. If the caret has not moved, it goes to the line
  after the image, and an empty paragraph is added when there is none; otherwise the selection is
  left alone. This applies to `uploadAndInsertImage` too, which takes a new optional seventh
  argument that the batch path uses.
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

- Typing just after an image was uploaded could replace it.
- A finishing upload pulled the caret away from where the user was typing.
- Several pasted or dropped images were inserted in reverse order.
- An upload still running during `setJSON` put its image into the new document.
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
