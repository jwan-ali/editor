# Editor public surface

The import surfaces. Which one a symbol goes on is a design decision. Props and callbacks as the
host sees them at run time are in [editor-host-contracts.md](editor-host-contracts.md).

| Surface                      | For                                                                                             | Must stay light?               |
| ---------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------ |
| `@ja/editor`                 | Hosts embedding the editor.                                                                     | Yes: tiptap-free at load time. |
| `@ja/editor/pure`            | Code that must not pull the tiptap graph (SSR `load`, download buttons, `Content-Disposition`). | Yes.                           |
| `@ja/editor/content`         | The import/export extension sets and the stored-content checks, for servers.                    | **No**: it loads tiptap.       |
| `@ja/editor/server/markdown` | Markdown to JSON.                                                                               | n/a                            |
| `@ja/editor/server/word/*`   | `.docx` `import` and `export`. `jszip`, `mammoth`, `docx` and `turndown` are optional peers.    | n/a                            |

**Everything but `@ja/editor` loads in plain Node**, so a script or unbundled server can use it. Node
adds no extension to an import, so every relative import reachable from those entries, lazy and
type-only included, names the built file (`./x.js`, `./x.svelte.js`). `node-imports.test.ts` fails on
one that does not; the bundler and `pnpm check` accept both.

There is no entry for building your own shell from the editor's stores and menus.

**`pure` is the only supported non-editor entry point** (no deep imports). It is the barrel's helpers
plus `docxContentDisposition`, which is server-only and not on the client barrel;
`surface.dom.test.ts` pins both directions.

**The barrel's "tiptap-free at load time" is fenced by a GRAPH walk.** The barrel is in every editor
page's eager chunk, so one static `@tiptap/*` VALUE import anywhere in its closure would put tiptap
there. `surface.dom.test.ts` walks the static import graph from `index.ts` with no allow-list (a
dynamic `import()` is not an edge), and separately allow-lists, by file and with a reason, the files
that may import tiptap values at all. Where a shared module needs a tiptap function, it is INJECTED,
so the module stays `import type` only. The same seam serves `find-regex.ts`: the find bar's regex
gate is the extension's compiler, which `mount-editor.ts` supplies from the deferred graph.

## What the barrel exports

`Editor.svelte` and its types (`EditorProps`, `EditorHandle`, `EditorLabels`, `SlashCommandAction`);
`onEditorError`; the menu config (`editorMenus`, `EditorMenusConfig`, `ContextMenuAction`,
`ContextMenuActionCtx`, `MenuTargetType`); link helpers (`normalizeUrl`, `openInNewTab`,
`isSafeHref`, `isRenderableHref`, `applyLink`, `SAFE_PROTOCOLS`, `FILE_PROTOCOL`); copy and download
(`copyText`, `safeFilenameBase`, `MAX_FILENAME_BYTES`, `downloadMarkdownFile`, `markdownFilename`);
images (`pickImageFile`, `uploadImageFile`, `MAX_IMAGE_BYTES`, `UploadResult`, `UploadProgress`,
`UploadImageOptions`). Inserting is `EditorHandle.insertImage`, not a helper, since an upload the
component does not know about is not cancelled when the document changes under it.

A name here can break an app when it changes, so messages, timings, colour and language tables,
input attribute sets, resolvers and the extension factories are not on it. The factories are on
`@ja/editor/content`. `./pure` carries the two timings an app's own buttons read.

**`safeHrefOrNull` and the image-source predicates are not on the barrel.** `SafeLink` cannot be
either: it is a tiptap `Mark`.

`Editor.svelte` has no `<script module>` re-exporting the types; consumers read them from the barrel.

## `EditorProps` and `EditorHandle`

`EditorProps` is in `types.ts`, so a host can import types without the component. `Editor.svelte`
takes them as one object (`const props: EditorProps = $props()`) and reads `props.x`, so no prop is
listed twice and each read is live. Defaults sit at the read.

Names follow the platform: callbacks are lowercase (`onchange`), ARIA and `class` props are spelled
as the attributes, so the kit's `FieldAria` object spreads onto the editor.

`EditorHandle` is what `onready` and `onchange` hand over: `getValue`, `getMarkdown`, `setValue`,
`isEmpty`, `focus`, `insertImage`. There is one per editor (`wireEditorInstance`). **A throw from
`onready` is contained** and reported, and the editor stays mounted.

**`uploadImageFile` takes its optional arguments as an object.** `uploadAndInsertImageAt` is
internal.

**`insertImage` goes through the upload store**, so a host's file gets the toolbar's one attempt,
status row, Retry and cancellation. It answers `false`, sending nothing, when the document cannot be
edited, and inside `setValue`, where an image would land in the next document.

**`labels` names the module's chrome** (`EditorLabels` in `types.ts`): surface names, control names,
the find, link and image form strings, the upload row's actions, the table size picker and
`messages`. All are optional and default to English, and are read live. `blockType` and `align` name
both the panel and the toolbar trigger that opens it, including the trigger's `<name>: <value>`.
`paletteGroup` is a FUNCTION of the palette's name, so that a suffix is not left in English. It
exists so that two editors on one page do not ship identically named toolbars, and so a host can
localise; see
[editor-names-and-tips.md](editor-names-and-tips.md#two-editors-on-one-page-the-chromes-names-are-props).

**Only `initialValue` is read once at mount.** A later change is a DEV warning
(`state/mount-props.ts`, one table of snapshot, getter and message per prop). The getter is read
unconditionally, outside the DEV guard, or the effect would have no dependency in production.

## Wording

`labels` is kept complete by four rules, and `Editor.labels.dom.test.ts` checks the first three: it
marks every key, opens the editor's surfaces and fails on English left over.

- **A status or error sentence is read through `messages.ts`**, never as a literal at its
  site. The table there gives `labels.messages` its type, so a new sentence gets its key by being
  added to it. It is read at each use, so a new `labels` object shows.
- **A new surface is added to the walk** in that test. The walk only proves what it opens.
- **A name is read through `names.ts`**, which holds every default beside its key. It is read at each
  use like a sentence, an empty string counts as no name, and a function that throws is reported
  and answered by the default.
- **A component reads the wording with `useLabels()`** (`labels-context.ts`). A `mount()`ed one gets
  `labelsContextMap` as its context, and one mounted alone reads the English defaults. No component
  takes `labels` or a single name as a prop.

A code block's node view draws its own text, so `sync` redraws it when `labels.codeBlock` changes.
A built-in button is renamed only while the registry still holds the built-in under that id, so a
host's own action keeps its `label`.

**Left in English:** the `oncontenterror` message, `uploadImageFile` called by the host itself,
code language names, and the developer warnings.

## Actions and extension points

A host extends the editor through props: `actions` adds its own menu buttons, `slashCommands` its
own `/` commands, `menus` reorders or removes the built-in buttons, and `uploadImage` replaces the
upload. Each belongs to one editor; see
[editor-context-menus.md](editor-context-menus.md#a-hosts-own-actions) and
[editor-slash-commands.md](editor-slash-commands.md#the-catalog-and-how-a-host-extends-it).

`ContextMenuAction.run` and `pressed`, and `SlashCommandAction.run`, receive the raw Tiptap
`Editor`. The public API hands it out nowhere else, and it follows Tiptap's versions, not this
package's. There is no prop for custom Tiptap extensions. Each also receives an `AbortSignal`,
because the `Editor` outlives the document it was started on
([editor-context-menus.md](editor-context-menus.md#a-hosts-own-actions)).

**Its commands are typed by reference lines at the top of `types.ts`.** Tiptap's commands are module
augmentations, one per extension package, and a consumer sees only the ones the built declarations
reach. Packaging drops `import type {}` lines, and TypeScript drops a reference without
`preserve="true"`. An extension that adds commands gets a line there. `pnpm package` type-checks
`typecheck/consumer.ts` against `dist/`; a check against the sources passes whatever the lines say.

`needsSafeHref` disables a row on an unsafe link. It has to be a flag per action: one test applied
to every row once disabled `editLink` and `removeLink` too, the only in-place ways to fix or delete
such a link. `menu-resolve.test.ts` asserts that exactly the built-ins whose `run` consults
`isRenderableHref` carry it. "No URL" is not "an unsafe URL": the predicate keeps a `url !== ''`
conjunct, so a `copy` on a plain text selection stays live.

Registry actions carry an explicit `danger` flag (destructive styling + divider) instead of the
renderer guessing from id prefixes. `editorMenus` is deep-frozen.

### `actions.runContextAction`

`runContextAction(editor, id, ctx?)` carries the anchor (`type`, `el`, `href`, `src`). It returns
the action's outcome: `false` for an unknown id (warned once), a missing editor or an unsafe URL,
`true` for a void dispatch, a `Promise` for an async copy. It ignores a `ctx.editor` and does not
run a mutating action on a read-only editor unless the action is marked `readonly`. A missing `type`
with an anchor is warned in DEV and derived from the anchor (`href`, `src`, else table).

An action is settled in one place, `runSettled`
([the dispatch ladder](editor-context-menus.md#the-dispatch-ladder)). Callers float its promise, so
it never rejects. A host thenable that never calls back stays pending: a timeout would report a slow
action as a fault. A throw from `onSettled` is reported and answers `false`, and `onSettled` does
not run after a fault.

### `withEditor`

`withEditor(editor, fn, options?)` returns the callback's value, `true` for `undefined`, and `false`
with no live editor or when `fn` throws (a command can throw in a teardown race; it is reported, not
left to escape a click handler). Command wrappers pass on the `false` of tiptap's `.run()`.

**It has ONE signature.** With a `void` overload ahead of the generic one, the generic could never
be selected, so a value-returning call would type as `boolean`. `actions.dom.test.ts` pins the type.
`createEditorActions().withEditor` is the bound one-argument form (`WithEditor`).

**`{ mutating: true }` is the read-only guard, and it is opt-in**, because the same seam reads
(`getHTML`, `canUndo`) and those must work in view mode. A new mutating command declares it. Context
actions have their own ladder, since copy and open must work on a read-only bubble.

`state/shell.ts#PaletteConfig` is exported because `PanelSwitch` types the record it is handed.
