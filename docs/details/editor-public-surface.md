# Editor public surface

Three import surfaces and one that is deliberately absent. Getting a symbol onto the right one is
a design decision, not a convenience.

| Surface                      | For                                                                                                               | Must stay light?               |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `@ja/editor`                 | Hosts embedding the editor. The single public import surface.                                                     | Yes: tiptap-free at load time. |
| `@ja/editor/pure`            | Non-editor consumers that must not pull the tiptap graph (SSR `load`, download buttons, a `Content-Disposition`). | Yes.                           |
| `@ja/editor/content`         | The import/export extension sets and the stored-content checks, for servers.                                      | **No**: it loads tiptap.       |
| `@ja/editor/server/markdown` | Markdown to JSON.                                                                                                 | n/a                            |
| `@ja/editor/server/word/*`   | `.docx` `import` and `export`. `jszip`, `mammoth`, `docx` and `turndown` are optional peers.                      | n/a                            |

**Everything but `@ja/editor` loads in plain Node**, so a script or an unbundled server can use
it. Node adds no extension to an import, so every relative import reachable from those entries,
lazy and type-only ones included, names the built file (`./x.js`, `./x.svelte.js`).
`node-imports.test.ts` fails on one that does not; the bundler and `pnpm check` accept both.

`internals` (hosts REWIRING the module) is **not** in `package.json` `exports` until a consumer
needs it.

**`@ja/editor/pure` is the only supported non-editor entry point.** Deep-importing
`@ja/editor/filename` or `@ja/editor/export-markdown` is the unsupported path the module is
trying to retire, so the app's own routes go through `pure`. `pure` is a superset of the barrel's
helpers EXCEPT for `docxContentDisposition`, which is server-only by design and deliberately absent
from the client barrel; `surface.dom.test.ts` pins both directions.

`internals` is explicitly NOT light: it re-exports `code-block-highlight` and
`slash-command.svelte` as values, so it pulls the tiptap suggestion graph and the whole lowlight
grammar set. Its header says so. The honest limit: routing the slash handler registry through
`slash-handlers` buys module hygiene, NOT bytes.

**A seam is a HOME, and a home is only a home if the module can reach it.** `find-regex.ts` is the
same kind of thing: the find bar's regex gate has to be the extension's own compiler, and that
compiler is a `@tiptap/*` value — so a static import in the state layer would put the tiptap graph
in the eager host barrel, and a DEEP import is the path `index.ts` calls unsupported. The seam is
filled by `mount-editor.ts` from the deferred graph it already loads, and the state layer reads it
through the seam. `slash-handlers.ts` is the precedent, and `internals` exports both of its
functions.

**The barrel's "tiptap-free at load time" is fenced by a GRAPH walk, because a list of files
cannot answer a question about a graph.** The barrel is the eager chunk every editor page
loads, and one static `@tiptap/*` VALUE import anywhere in its closure puts the 305 kB tiptap
chunk there.

`code-block-language.ts` was such an import (`mergeAttributes`), and `surface.dom.test.ts`'s
allow-list of files permitted it — by FILENAME, with a documented reason for each entry. The
allow-list was green, because the file was ON the list, and the list was what the fence
consulted: an allow-list answers "may THIS file import a tiptap value?", and the question that
mattered was "may any file the BARREL can REACH import one?". The file was statically imported
by `extensions.ts`, which the barrel re-exported then, so the 305 kB chunk (91.6 kB gzip) was in the KB page's eager graph again.

The repair is the pattern the module already used for `safeImage` and `safeTableCell`: the
merge is INJECTED, so the file is `import type`-only against `@tiptap/core` and off the eager
graph. Measured on the KB page's eager chunk graph: **713.2 kB → 408.7 kB raw** (234.5 → 142.8
kB gzip).

And the fence now has both halves, cross-checked: the file-scoped allow-list (four files, each
with a documented reason), and a walk of the **static import graph from `index.ts`** that
asserts nothing reachable from the barrel binds a `@tiptap/*` value — with NO allow-list,
because for the eager barrel the rule is absolute. A dynamic `import()` is not an edge (the
whole deferral rests on those being dynamic), and a file that joins the allow-list and also
becomes barrel-reachable fails one of the two.

## What the barrel exports

`Editor.svelte` and its types (`EditorProps`, `EditorHandle`, `EditorLabels`,
`SlashCommandAction`); the menu config
(`editorMenus`, with the types `EditorMenusConfig`, `ContextMenuAction`, `ContextMenuActionCtx`,
`MenuTargetType`); link helpers (`normalizeUrl`, `openInNewTab`, `isSafeHref`, `isRenderableHref`,
`applyLink`, `SAFE_PROTOCOLS`, `FILE_PROTOCOL`); copy and download (`copyText`,
`safeFilenameBase`, `MAX_FILENAME_BYTES`, `downloadMarkdownFile`, `markdownFilename`); images
(`pickImageFile`, `uploadImageFile`, `MAX_IMAGE_BYTES`, and the types `UploadResult`,
`UploadProgress`, `UploadImageOptions`). Inserting is `EditorHandle.insertImage`, not a helper: an
upload the component does not know about is not cancelled when the document changes under it.

A name here can break an app when it changes, so messages, timings, colour and language tables,
input attribute sets, resolvers and the extension factories are not on it. The factories are on
`@ja/editor/content`. `./pure` still carries the two timings an app's own button reads.

**The two-step link gate, `safeHrefOrNull`, is NOT on the barrel.** It is on `internals`, along with the
image-shape pair (`isSafeImageSource`/`isStorableImageSource`) and `createFormIds`, since a host
rewiring a custom image path or any form surface needs all of them. `SafeLink` is on `internals`
too, because it is a tiptap `Mark` and its `Link` import would pull `@tiptap/core` into the eager
chunk every host pays for; a host composing its own extension set is rewiring, which is what this
seam is for.

`Editor.svelte` deliberately has **no** `<script module>` re-exporting the two types. It existed to
make `import Editor, { type EditorHandle } from './Editor.svelte'` work, and nothing used it — every
consumer reads them from the barrel, which is the access route the module's policy points at
anyway. Two spellings of one type on a file the barrel already re-exports is the ambiguity this
module spends its fences removing.

## What `internals` carries, and why

The rewire seams: state factories, placement/roving math, dispatch actions. It exports the rove
selectors (`ROVE_BUTTON_SELECTOR`, `BUBBLE_ROVE_SELECTOR`) and the slash-palette extension plus its
selection helpers, so a host rewiring the toolbar, the bubble, or the extension set does not have to
deep-import `../roving` or `../slash-command.svelte` — the one thing the seam exists to prevent. It
also carries the slash palette's image handler (`setSlashImageHandler`
and its getter), which was reachable only by the deep import the same doc calls unsupported —
which is not what "canonical home" should mean.

Also: the whole-graph `createEditorShellState` + its `EditorShellState` return type, for a host
replacing `Editor.svelte` with its own shell; all TEN state modules' return types, by the
convention stated at the top of the file (eight `XState = ReturnType<typeof createXState>` aliases,
plus `HoverTracker` for the plain-`.ts` module and `ViewportWatch`); `createRafCoalescer` and
`createTimeout`, since
a hand-rolled equivalent in a re-skinned surface has to re-derive the teardown verb as well as the
schedule; the floating-surface geometry (`PANEL_GAP_PX` / `BUBBLE_GAP_PX` / tooltip gaps,
`COPY_FLASH_MS`, …), `MOUNT_WAIT_FRAMES` / `MOUNT_WAIT_SLICE_MS` (the frame budget and its
wall-clock bound) and `DRAG_THRESHOLD_PX`; the table/DOM seams (`table-handles`, `menu-dom`); the
code-block menu factories; the upload/hover state factories; the picker's timing contract
(`FALLBACK_CANCEL_MS` / `FOCUS_GRACE_MS` / `PICKER_CEILING_MS`), `UPLOAD_FETCH_TIMEOUT_MS`, the
alt-text contract (`MAX_ALT_LENGTH` / `clampImageAlt` / `sanitizeImageAlt`), the slash command list, and the find
typing contract (`FIND_DEBOUNCE_MS` / `FIND_SEED_MAX_CHARS`). `resetPlatformMemo` is deliberately NOT here: it is a TEST seam, so
tests import it straight from `state/toolbar.svelte` rather than through the barrel.

**The panel's palette VOCABULARY rides along** — `PALETTE_IDS` and the two predicates — because
`PALETTE_IDS` is the single source `PaletteId` and `MenuId` are derived from, and it was reachable
only by deep import, INCLUDING from the module's own `mount-editor.ts` and `Editor.svelte`. A host
replacing either is exactly the scenario this seam exists for.

`MOUNT_WAIT_FRAMES` and the rewiring constants are exposed for rewiring via `internals.ts`, not the
barrel, so the public import surface stays free of the tiptap suggestion graph.

**Every export of `panel-focus.ts`, `menu-dom.ts`, `table-handles.ts` and `editor-menus.ts` is on
`internals`**, and the completeness of that is checked rather than intended — see
[editor-focus.md](editor-focus.md#the-seam-is-fenced-and-the-sites-that-missed-it-are-why).
`editor-menus.ts` is the FOURTH derivation and the one whose absence was invisible from every other
module: thirteen of its twenty-four value exports reached no rewire surface at all, while `internals`
re-exported every module that CONSUMES them — including `wireEditorInstance`, re-exported precisely
so a host can replace `Editor.svelte` wholesale, whose contract takes the press gate
(`sectionOpensOnPress(menus[target.type])`) as an input. Such a host therefore had to deep-import
`../editor-menus`, which is the path this file's own header calls unsupported.

The rule the fourth fence encodes is that a name is off the seam for exactly TWO reasons, and the
fence derives the complement as their union so a third reason arrives as a failure: the PUBLIC barrel
already carries it (`editorMenus` — duplicating the supported API gives a host two import paths to
check a surface against one), or it is a LEDGER seam (`warnOnce`, and `resetWarnOnceLedger` for the same
reason `resetPlatformMemo` is withheld — a test seam whose only production effect would be to silence
every config-typo warning for the rest of the session). `contextMenuRegistry` has its own separate
check: it is the one mutable map in the module and must stay off BOTH barrels.

`registerLanguageGrammar(name, grammar)` is on the seam and is the ONE supported way to add a
language. `lowlight` is a module singleton and deliberately not rewirable, so a host reaching for
`lowlight.register` directly would register the grammar and never reach `languageSetVersion` — the
memo key for the language menu — leaving a feature that highlights correctly but never appears in
the picker and never resolves a label. The seam exists for that one reason: the invalidation is
the part a direct call cannot reach. `code-languages.ts` documents registration as supported and
`code-block-highlight.ts` used to forbid it outright; the two headers disagreed about the same
extension point, and the seam settles it. `resetGrammarMemo` stays TEST-ONLY, which is only
coherent because production has nothing to invalidate by hand.

The `editor-menus` fence locates its block by SPECIFIER and walks back to the `export {` that opens
it, rather than matching `export { … } from './editor-menus'` non-greedily — on a barrel with thirty
such statements that match spans from the first to the last and reads as though every name between
were carried. It also drops comment lines before splitting on commas, for the same reason the module
has been bitten three times already: these blocks are heavily commented, and a comment's own commas
parse as names, which then fail the membership test and make a correct barrel look wrong.

**A type on the seam is a SHAPE a host may read, so a redundant field is a breaking change.** The
`internals` fence pins the seam's NAMES, not the shapes behind them, so a field removed from a type
the seam carries passes every fence while a host that read it stops compiling. `HandlePosition` carried
`horizontal: boolean` beside `side: 'row' | 'column'` — a second spelling of the same fact, written by
`computeHandles` and read by nothing in the module. It is gone, and the field the type already had is
the one answer. The rule is the one the module applies to code: **one answer per question**, and a
duplicated definition is a shared definition not yet written.

## `EditorProps` and `EditorHandle`

`EditorProps` lives in `types.ts` so hosts can import the types without touching the component file,
and `index.ts` re-exports it. `Editor.svelte`'s destructure carries the structural annotation
`: EditorProps = $props()`, so adding a prop without destructuring it surfaces as a
prop-type mismatch at its next use. The other direction — a prop on the type that the destructure
does not NAME — is one call to `assertPropsCovered<EditorProps>(…)` (`state/mount-props.ts`) over
the same names: its parameter is `Record<keyof Props, unknown>`, so a missing key is a compile
error that names it. The names object is built inside `untrack`, which is what keeps a list of
props that nothing derives from from tripping svelte-check's "captures initial value" warning on
every one of them.

Names follow the platform: callbacks are lowercase (`onchange`), ARIA and `class` props are spelled
as the attributes, so the kit's `FieldAria` object spreads straight onto the editor.

`EditorHandle` is what `onready` and `onchange` hand over: `getValue`, `getMarkdown`, `setValue`,
`isEmpty`, `focus`, `insertImage`. There is one per editor, built in `wireEditorInstance`. **A throw from
`onready` is contained**, like every other host callback: it is reported through the module's one
logging policy and the editor stays mounted. The handoff runs at the end of
`wireEditorInstance`, so before the containment existed a host's own coding error tore the
instance down and was reported to the user as "the editor failed to load" — the one failure
class where the message named the wrong cause.

**`uploadImageFile` takes its optional arguments as an object** (`UploadImageOptions`).
`uploadAndInsertImageAt` is the module's own and is not exported.

**`insertImage` goes through the upload store**, so a host's file has the toolbar's lease, status
row, Retry and cancellation. It answers `false` without sending anything when the document cannot
be edited, and inside `setValue`: the handlers that run there (`onuploadingchange`, the pending
`onchange`) still see the outgoing document, but an image they asked for would land in the next one.

**`labels` is the accessible-name seam for the module's chrome** (`EditorLabels` in `types.ts`):
`toolbar`, `blockType`, `align`, `find`, `table`, `tableSize`, `tableSizeForm`, `link`, `tableControls`,
`tableActions`, `toolbarActions` (the formatting bar's CONTROL names — `undo`, `bold`, `find`, … — which
the two surface keys above never covered, so a localising host used to get a translated panel beside an
English bar), `findControls` (the find bar's field labels, placeholders, option toggles, match steppers,
replace/undo verbs, and the counter's "No results"), `imageStatusActions` (the upload status row's
Retry / Cancel / Dismiss names and its three Dismiss tips), `linkFormControls` (the link form's two
field labels and placeholders plus its Cancel / Open / Open-current / Remove / Apply verbs) and
`imageFormControls` (the alt-text form's label, placeholder, empty-alt hint and Cancel / Save), plus the selection bubble's four names (`bubbleActions`, `linkPreview`,
`linkForm`/`linkFormGroup`, `imageForm`/`imageFormGroup`), all optional and defaulting to the shipped English. `blockType` and `align` name BOTH surfaces — the panel and the toolbar trigger that owns it, including the trigger's composed `<name>: <value>` label — so a host renaming a menu renames the control that opens it. (`tableSize` names the size GRID inside the `table` dialog and `tableSizeForm` the typed form
beside it — separate names for separate surfaces, since the dialog, the grid a reader steps into
and the form are three control groups.) It exists because two editors on one page otherwise ship two identically named
toolbars — the same per-editor-not-per-page argument as `createFormIds`' instance ids — and because
a host localising the chrome had no reachable string. Read live, like the other optional props. It
covers every string the editor shows or announces; see [Wording](#wording). The typed table-size
form's `tableRows`, `tableColumns`, `tableInsert` and `tableSizeHint` are fields here beside
`tablePreview`, because each names a control inside that panel. `paletteGroup` is a FUNCTION taking
the palette's own name and returning its swatch menu's whole name — a suffix left in English would
survive a translated `toolbarActions.textColor`, which is the partial translation the seam removes. See
[editor-accessibility.md](editor-accessibility.md#two-editors-on-one-page-the-chromes-names-are-props).

**Only `initialValue` is read once at mount.** `Editor.svelte` DEV-warns on a later change, and in
production it stays a silent no-op. Every other prop is live.

## Wording

Three rules keep `labels` complete, and `Editor.labels.dom.test.ts` checks the first two: it marks
every key of `EditorLabels`, opens the editor's surfaces and fails on any English left over.

- **A status or error sentence is read through `messages.ts`**, never from `constants.ts` at its
  site. The table there gives `labels.messages` its type, so a new sentence gets its key by being
  added to it. It is read at each use, so a new `labels` object shows.
- **A new surface is added to the walk** in that test. The walk only proves what it opens.
- **A component reads the wording with `useLabels()`** (`labels-context.ts`). A `mount()`ed one gets
  `labelsContextMap` as its context, and one mounted alone reads the English defaults.

A code block's node view draws its own text, so `sync` redraws it when `labels.codeBlock` changes.
A built-in button is renamed only while the registry still holds the built-in under that id, so a
host's own action keeps its `label`.

**Left in English:** the `oncontenterror` message, `uploadImageFile` called by the host itself,
code language names, and the developer warnings.

## Focus on the editor as a whole

`onfocus` and `onblur` come from `state/focus-within.ts`, not from the text area's events, which
also fire for every press on the toolbar. The wrapper, the slash popup and the code language menu
count as inside. Focus that the editor drops by itself (a press on a part that cannot hold it, a
button that disables itself, a control that is removed) is not a leave until a press or focus lands
outside. `onblur` delivers a waiting `onchange` first.

## Mode and surface attributes

`readonly` and `disabled` switch the one tiptap instance, so the document, selection and undo history
stay. `Editor.svelte` calls the instance's `sync()` when either, or an id or ARIA prop, changes.

**A `<fieldset disabled>` counts as `disabled`.** The browser disables only native controls, so the
editing surface would stay editable and submitted. An unnamed hidden input in the wrapper answers
`:disabled` for us, the `<legend>` exemption included, and `state/fieldset-disabled.ts` watches the
fieldsets around it, as found at mount. A submit reads the input directly, because the observer
runs a microtask later. happy-dom does not apply `:disabled` through a fieldset, so those suites
run on jsdom.
Attributes and editability are applied in one `setOptions`, which makes ProseMirror and tiptap's
own plugins re-read them; `surfaceAttributes` in `mount-editor.ts` is the one list of them.

On a change of mode, in this order:

1. Uploads are abandoned, when leaving edit mode, and the host hears `onuploadingchange(false)`.
2. The pending `onchange` is delivered.
3. The open panel and bubble close.
4. Editability and attributes are applied, and node views are rebuilt (they read editability when
   built: the code block's language menu, task checkboxes). The same rebuild follows a refused
   document locking or unlocking the editor.
5. The keydown, drag, page-hide and readonly listeners are replaced as one set. A disabled editor has
   no keyboard shortcuts.

Extensions cannot change after creation, so all of them load in every mode. The slash menu opens
only on an editable document.

**`disabled`** keeps the toolbar in view but inert, greys the toolbar's controls and the document with
`--opacity-disabled`, turns `menus.enabled` off (no bubbles or table handles) and stops clicks on
links.

**`name`** appends `getValue()` to the form's data on its `formdata` event, so nothing is serialized
while typing. The listener sits on the editor's root node and matches the closest `<form>`. Before
the editor exists it appends `initialValue`. A disabled editor appends nothing.

**The DEV guard for those props is ONE table, and the latch lives inside it.** The guard
used to keep three parallel structures for one fact — a snapshot record, a `warned` record
and a rows table — so a fifth mount-read prop had to be added to all three with nothing
checking that they agreed: a row naming a key the latch record did not have would warn on
every change, and a latch key no row named would never fire. `state/mount-props.ts` owns
the mechanism now, and a row is the whole story about one prop — its snapshot, its live
value and its message.

Two properties of the mechanism are load-bearing and they are stated there rather than at
the call site: the live value is read through a GETTER, because that read is what registers
the caller's effect's dependency (a captured value would be a snapshot like any other, and
the guard would never see a change); and the read is UNCONDITIONAL, because
`DEV` (from `esm-env`) folds to `false` in a production build and a read inside a DEV guard
would leave the effect with no sources at all — it would run once and never again, which is
exactly the shape the guard exists to detect. The report goes through `reportDegradation`,
the module's ONE logging policy.

**`onEditorError` is the production half of the logging policy, and it exists because the DEV-only
console left a hole.** The seam (`state/defer.ts#reportDegradation`) is deliberately silent in a
shipped build — a hot-path failure would log once per keystroke — so the class it covers (a
detached anchor, a band command that threw, a host callback that threw) had no breadcrumb at all
once deployed, while the user saw only "Action could not be completed". A handler gets the
module's own sentence without the `Editor: ` prefix the console channel adds, plus the caught
value when there was one.

It is a page-wide export rather than a prop, because the reporting call sites do not know which
editor they belong to. As a prop it received every editor's failures under one editor's name. A
report reaches each handler once, however many times it subscribed, and each release removes its
own subscription. A throw from the handler is swallowed. It must not be confused with
`oncontenterror`, which is about one editor's DOCUMENT (a rejected stored JSON) and has its own
always-reported contract.

**`contentMaxHeight` is checked for shape, because an unparseable value is dropped
SILENTLY.** The prop is a raw string, and an invalid inline `max-height` is discarded by
the browser — so the stylesheet's own clamp applies instead, and the host's requested cap
is simply not in effect. A typo (`'60 vh'`) is therefore a silent wrong result with no
error anywhere. `placement.ts`'s `isValidCssLength` answers "could the browser read this?",
and `resolveContentCap` answers the follow-up this prop actually needs — "can a
`max-height` use it" — which is why a non-finite or negative number and a bare negative
length (`'-12px'`) are refused rather than emitted: a negative cap dropped the declaration
AND collapsed the template's `min()` floor to `0`, so it removed both limits. Refused
values keep the stylesheet clamp and are DEV-warned once by `Editor.svelte`. The shape check
is not a parser: a function form (`calc()`, `min()`, `max()`, `clamp()`, `var()`) is accepted
when its parentheses balance, and a bare number with an optional unit is accepted — so a
syntactically well-formed length the browser still rejects (`60 quidnicks`) passes it. The
browser's own validation is the authority; the check exists to catch the typo.

Readonly editors receive an explicit `tabindex="0"` on the ProseMirror surface so keyboard users can
enter the document. Two readonly refinements: the document-bound Ctrl+F ignores presses inside
_another_ editor's `.tiptap-wrap` (two readonly editors on one page no longer both open their find
bar), and task-list checkboxes are disabled via a childList observer — tiptap renders them focusable
even when non-editable, where Space would toggle-then-revert, and disabled removes them from tab
order and announces them dimmed.

**`onchange` goes through a live getter and is coalesced to one run per frame.** It receives the
handle, so the document is serialized only if the handler asks. The coalescing is because a handler
that does ask walks the whole document — a burst of transactions (an IME composition, a command that
dispatches more than once) would pay that walk per step while only the last state is observable.

`changeDebounceMs` is the opt-in quiet period on top of that: a positive value replaces the frame
with a `createTimeout` handle, so a burst across several frames is one call. It is read live per
transaction, clamped to `UPDATE_DEBOUNCE_MAX_MS` (a quiet period must not become "autosave every
thirty seconds"), and a value of `0` — the default — is byte-for-byte the per-frame behaviour above.

**A pending delivery is flushed, never dropped** (`state/update-delivery.ts`). Three events cut
the wait short, because after any of them the edit may never be reported (a change of mode flushes too):

- **Teardown**, before the editor is destroyed. Svelte hands a teardown the PREVIOUS values of
  what changed, so under `{#key id}` the host's callback still reads the old `id`.
  A throw from the handler is still reported through `onEditorError`.
- **`setValue`**, before the document is replaced (and before its uploads are abandoned, see
  [editor-upload.md](editor-upload.md#setvalue-during-an-upload)). It runs inside the host's call, so no teardown
  rule protects the host here: it must change the record it saves to after `setValue` returns.
  The flush is `untrack`ed, as is the rest of `setValue`, so an effect that calls it subscribes to
  nothing the host's `onchange` or `oncontenterror` reads, and to none of the editor's props.
- **The page is hidden or closed** (`visibilitychange`, `pagehide`; edit mode only). No teardown
  runs then. An edit made while already hidden, such as an upload finishing, is timed instead of
  framed, because a hidden page gets no frames. The host's save has to outlive the page.

Teardown destroys the delivery after flushing it, so nothing reaches the host afterwards.

**`setValue` closes what belongs to the old document**: the selection bubble with its link and
image forms, the toolbar's link panel, the Markdown offer and uploads. It also forgets the link
draft, which is matched by position and would otherwise show up in the new document. The find bar
stays open and searches the new one. It does not compare the new content with the current one.

**The `EditorHandle` getters outlive the editor; `setValue` does not.** tiptap keeps the final state
through `destroy()`, and a host's `onDestroy` runs after the editor's teardown, so an empty answer
there would be saved over the stored document.

`oncontenterror` is passed as a live wrapper, while `onready` reads the current callback at its one
mount-time handoff (and is contained there — see above).

**`oncontenterror` says one thing: a stored string was refused.** Which strings are, and what
the lock does, is [editor-safe-content.md §Refused documents](editor-safe-content.md#refused-documents).
The three sentences live in `stored-document.ts`, because hosts render them verbatim; the cause
goes to the console and `onEditorError`. A `contentError` tiptap raises after mount is a refused insert,
not a stored string: it reaches `onEditorError` only, and locks nothing.

Empty input (`setValue('')`, whitespace-only) is an intentional clear, not corruption: it resolves
silently to an empty doc, symmetric with `getValue() === ''` and the empty `initialValue` mount path.
Schema checks are enabled on the client and on KB writes. Programmatic restores apply with `emitUpdate: false`,
so `onchange` never fires for `setValue`.

## Extension points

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
such a link. `editor-menus.test.ts` asserts that exactly the built-ins whose `run` consults
`isRenderableHref` carry it. "No URL" is not "an unsafe URL": the predicate keeps a `url !== ''`
conjunct, so a `copy` on a plain text selection stays live.

Registry actions carry an explicit `danger` flag (destructive styling + divider) instead of the
renderer guessing from id prefixes. `editorMenus` is deep-frozen.

### Three more seams so a host does not re-derive an invariant

- `panel-focus.ts#resolveActiveEditor` — the prop-then-getter instance accessor the two floating
  surfaces that declare their own.
- `state/shell.ts#PaletteConfig` — exported because `PanelSwitch` types the record it is
  handed, and a structural copy of that shape would be a second definition of the palette config,
  which is the thing the `palettes` map exists to stop.
- `state/form-ids.svelte.ts#nextFormUid` — the id sequence for a surface with no `onMount` to hang
  `createFormIds` on. It takes the id from the module that owns the sequence, so the SSR-safety rule
  is a property of the ALLOCATION rather than of the call site; the two hand-rolled counters it
  replaced were safe only because their surfaces are mounted imperatively, which is a fact about the
  caller.

## `actions.runContextAction`

`actions.runContextAction(editor, id, ctx?)` carries the anchor (`type`/`el`/`href`/`src`) so
registry actions keep their real target. It returns the action's outcome — `false` for unknown ids,
missing editors and unsafe-URL rejects; `true` for void dispatches; the `Promise` for async copy
actions — so a caller ignoring the result keeps fire-and-forget behaviour. It strips a runtime
`ctx.editor` (the explicit arg always wins) and no-ops mutating actions on a non-editable editor
unless the action carries `readonly`.

`withEditor` returns the callback's value (`true` for void/`undefined` callbacks only — `null`/`0`/`''`
propagate, `false` pre-mount or on a destroyed editor). It is **one signature, not overloads**: a void
overload declared AHEAD of the generic one is unreachable, because TypeScript picks the first
applicable signature and a value-returning callback is assignable to a `void` parameter. Command
wrappers propagate `false` from tiptap's `.run()`, so a failed selection, link, palette, table or
image operation does not report success.

**`withEditor` CONTAINS a throw, and that is where the containment belongs.** The callback is a
tiptap command (or a chain `.run()`), and a command can throw when the editor was destroyed
between the liveness check and the call — a teardown race. Uncaught, that escapes the DOM click
handler: the menu closes, the command silently does nothing, and the only trace is a console
error with no report. `false` is the honest answer — "it did not happen" — and it is the SAME
answer a dead editor gives, so every caller already handles it.

That is why the guard lives HERE and not at each call site: the toolbar, the menu panel, the
link form and the image form all dispatch through this one function, and the context-action path
has its own ladder because it has to settle a PROMISE as well. `reportDegradation` is DEV-only:
this is a hot path (every toolbar press dispatches through it), and a fault there is a fault
per press — a production log would be noise that buries the first occurrence.

**An overload that can never be selected is not a second spelling — it is a hole in the contract.** A
dead overload type-checks, reads like coverage, and never takes a branch, so the promise it appears
to make is one no caller ever receives. `withEditor` therefore declares ONE signature,
`withEditor<T>(editor, fn): T | boolean`, and its own docstring says why.

**And the promise that survives is the BOUND form's.** `createEditorActions().withEditor` is the
ONE-argument form, typed by the `WithEditor` alias
(`<T>(fn: (editor: Editor) => T, options?: WithEditorOptions) => T | boolean`), and it is the form
every component uses — so "value callbacks propagate their value" holds there. The
exported TWO-argument form is what a host rewiring through `internals` calls, and the void overload
is what types it: `withEditor(ed, e => e.getHTML())` types as `boolean` while the runtime returns the
callback's value. `actions.dom.test.ts` pins the type — `IsExactlyBoolean<typeof fromValue>` must not
resolve to `boolean`, and `pnpm check` is the runner — so the pair cannot come back.

**The third parameter is the readonly guard, and it is OPT-IN.** `withEditor(editor, fn, { mutating:
true })` returns `false` without running `fn` when the live editor is not editable. Opt-in rather
than unconditional because this seam is also how a component READS (`getHTML`, `canUndo`, the
selection), and a blanket guard would refuse those in view mode. The policy lives here for the
reason the seam exists: it is the one surface every caret-scoped command is dispatched through, and
the split it replaced was invisible — `applyMark` tested `isEditable` itself while all twenty-two
toolbar commands (`Toolbar.svelte`'s `cmd`) tested it nowhere, inert only because the bar is not
rendered in view mode. A new mutating command now either declares itself or is visibly assuming
edit mode. Context-menu dispatch is NOT part of this: it has its own ladder (`runContextAction`) with
the `showInReadonly` flag, because copy/open must keep working on a readonly bubble.

**An action result is settled in ONE place.** `settleActionResult(id, result, onOk?)` is the ladder
from "the action returned" to "did it work": `false` is a DECLINE and needs nothing said about it, a
REJECTION is a fault and is logged through the same `contextActionFailedMessage` the synchronous
throw uses, and it **never rejects and never throws** — which is the property the callers depend on,
since three of the four float it from an `onclick` with no handler anywhere.

What it does NOT promise is that it SETTLES: it waits on whatever it is handed, so a host thenable
whose `then` invokes neither callback leaves it pending forever. That boundary is recorded rather than
repaired, because the repair is a timeout and a timeout misreports a merely SLOW host action as a
fault.

A **rejected promise is a fault, not a decline**, and both `runContextAction` and `runMenuAction`
folded one to `false` with no log — the same value a deliberately-declining action returns, so the
documented contract made the failure look intentional. Both arms now report through one shared
`contextActionFailedMessage`, and `false` alone is not logged — otherwise the real faults are
unfindable. `ContextBubble` awaited the promise RAW with no rejection handler anywhere in the file
while floating it from two `onclick` handlers, so a host-registered async action that rejected left the
module as an unhandled rejection; `TableHandles` swallowed it in a bare `catch { return; }` and
returned _past_ its own `closeBubble()`/`clearHandles()`/`focusDocument()`, stranding a mounted handle
bar with focus on `<body>`.

`onOk` is how `runMenuAction` threads its `finish` through without re-spelling the `.then` pair, and
it runs on the resolved path only: a rejection must not close a panel on the strength of an action that
never reported. `isPromiseResult` is no longer reachable from any dispatch site (a rule applied in four
places is four chances to apply it three times), and `actions.dom.test.ts` fences that.

**`onOk` was the second unguarded third-party call in that function, and it broke the guarantee the
same paragraph claims.** `onOk` runs inside `finish`, and `finish` is the FULFILLED handler of the
`.then` pair — so a throw from it could not reach the rejection arm; it rejected the promise
`settleActionResult` RETURNED, and two of the four callers float that promise. That is the exact
unhandled-rejection shape the paragraph above records eliminating for a rejecting host action, and on
the synchronous path the same throw escaped straight out of an `onclick`. `onOk` is also on the
`internals` seam, so a host continuation is an expected input rather than a theoretical one. It is now
wrapped like the `isPromiseResult` dereference, reported through the same string, and folded to `false`
for the same reason. The contract is now unconditional rather than "true for the paths we
wrote". The `.then` pair carries **no** trailing `.catch`, and that is the fence: `finish` wraps
`onOk`, so the fulfilled handler cannot throw and a trailing `.catch` would be unreachable — and
if it ever fired it would report the SAME fault a second time through the same string, which is a
duplicate-report path inside the module's one reporting seam.

**The "resolve an id, and if it is unknown warn once" ladder is `lookupOrWarn`, and it lives with
the REGISTRY.** `runContextAction` uses the warned form and reports `false` for an unknown id; the
rule itself — the ledger key, the miss value, and the one caller that legitimately does not want the
warning — is in
[editor-context-menus.md](editor-context-menus.md#action-registry).

The SYNCHRONOUS throw stays a local `try` at each of the three dispatch sites that can receive one,
because an action that throws never returned and so has no result to settle; it is named and logged
the same way.

**Fixing a rejection seam at the inner promise leaves the outer one untouched, and the outer one is
the one the event handler actually calls.** `settleActionResult` never rejecting is what let
`runBubbleAction` `await` it bare — but `runBubbleAction` is itself `async`, so any synchronous throw
_inside_ it becomes a rejected promise, and both callers still passed it as `() => runBubbleAction(...)`,
which floats it. `ContextBubble` now floats it through `fireAndForget`, so the pairing is
unrepresentable rather than conventional.

An unknown id warns in DEV instead of silently rendering a dead button, and a missing `type` with an
anchor warns in DEV but still dispatches with an anchor-derived fallback (`href` → link, `src` → image,
else table — never a silent no-op). The warning tests the SAME three anchor fields the fallback reads;
tested against `ctx.el` alone it lets a link- or image-bearing dispatch that passes neither
warn nothing. Both warnings are shared builders in `editor-menus.ts`, because `actions.ts` otherwise held
the module's only two `console.*` calls without the `Editor: ` prefix its neighbours carried.

## Label callbacks must be referentially stable

`cellLabel`, `insertLabel` and the hover-message callbacks on the table-size grid are
read inside `$derived`s that rebuild the whole 100-cell label set. The built-in path
passes the module's own stable `labels.tableCell`, so this is invisible in the default
config — but a host passing an inline arrow (`cellLabel={(r, c) => …}`) creates a new
function identity on every render of its own component and therefore rebuilds every
label. Hoist or memoise them when passing them.

## `WithEditor` answers a union, not a boolean

`WithEditor` returns `boolean | 'failed'` (plus the action's own value), so "did the host
accept this?" has two spellings at the call sites (`result === false` and
`result === false || result === 'failed'`), and only the second is total. Treat `false`
and `'failed'` alike in new surfaces; the union is public, so narrowing it is a breaking
change.
