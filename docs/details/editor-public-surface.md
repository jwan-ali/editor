# Editor public surface

Three import surfaces and one that is deliberately absent. Getting a symbol onto the right one is
a design decision, not a convenience.

| Surface                      | For                                                                                                               | Must stay light?               |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `@ja/editor`                 | Hosts embedding the editor. The single public import surface.                                                     | Yes: tiptap-free at load time. |
| `@ja/editor/pure`            | Non-editor consumers that must not pull the tiptap graph (SSR `load`, download buttons, a `Content-Disposition`). | Yes.                           |
| `@ja/editor/content`         | The import/export extension sets and the stored-content checks, for servers.                                      | **No**: it loads tiptap.       |
| `@ja/editor/server/markdown` | Markdown to JSON.                                                                                                 | n/a                            |
| `@ja/editor/server/word/*`   | `.docx` `import` and `export`. `jszip`, `mammoth` and `html-to-docx` are optional peers.                          | n/a                            |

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
through the seam. `slash-handlers.ts` is the precedent, and its registry exports ALL SIX of its
functions on `internals` — the progress pair was missing, so `mount-editor.ts` deep-imported it,
which is the exact situation the seam exists to prevent. A fence that pins a hand-written list of
names cannot see an omission in it: the list was the thing the fence read.

**The barrel's "tiptap-free at load time" is fenced by a GRAPH walk, because a list of files
cannot answer a question about a graph.** `index.ts` re-exports the extension factories from
`extensions.ts`, so the barrel is the eager chunk every editor page loads — and one static
`@tiptap/*` VALUE import anywhere in its closure puts the 305 kB tiptap chunk there.

`code-block-language.ts` was such an import (`mergeAttributes`), and `surface.dom.test.ts`'s
allow-list of files permitted it — by FILENAME, with a documented reason for each entry. The
allow-list was green, because the file was ON the list, and the list was what the fence
consulted: an allow-list answers "may THIS file import a tiptap value?", and the question that
mattered was "may any file the BARREL can REACH import one?". The file was statically imported
by `extensions.ts`, so the 305 kB chunk (91.6 kB gzip) was in the KB page's eager graph again.

The repair is the pattern the module already used for `safeImage` and `safeTableCell`: the
merge is INJECTED, so the file is `import type`-only against `@tiptap/core` and off the eager
graph. Measured on the KB page's eager chunk graph: **713.2 kB → 408.7 kB raw** (234.5 → 142.8
kB gzip).

And the fence now has both halves, cross-checked: the file-scoped allow-list (three files, each
with a documented reason), and a walk of the **static import graph from `index.ts`** that
asserts nothing reachable from the barrel binds a `@tiptap/*` value — with NO allow-list,
because for the eager barrel the rule is absolute. A dynamic `import()` is not an edge (the
whole deferral rests on those being dynamic), and a file that joins the allow-list and also
becomes barrel-reachable fails one of the two.

## What the barrel exports

`Editor.svelte` (+ `EditorFns`/`HostProps`, re-exported from `types.ts`); link helpers
(`normalizeUrl`, `openInNewTab`, `isSafeHref`, `isRenderableHref`, `applyLink`); the tiptap-free protocol lists
(`SAFE_PROTOCOLS`, `FILE_PROTOCOL`); filename (`safeFilenameBase`, `MAX_FILENAME_BYTES`);
markdown download (`downloadMarkdownFile`, `markdownFilename`, `REVOKE_OBJECT_URL_MS`); clipboard
(`copyText`, `COPY_FLASH_MS`); upload (`pickImageFile`, `uploadImageFile`,
`uploadAndInsertImage`); the upload/palette constants (`MAX_IMAGE_BYTES`, `MAX_IMAGE_MB`,
the `*_MESSAGE` vocabulary, `imageTooLargeMessage`,
`imageUploadHttpMessage`, `imagesInsertedMessage`, `UPLOADING_IMAGE_ROW_LABEL`,
`IMAGE_COMMAND_TITLE`, `IMAGE_STATUS_MS`, `TEXT_COLORS`, `HIGHLIGHT_COLORS`, `COLOR_NAMES`,
`isSafeCssColor`); extension factories (`createClientExtensions`, `createImportExtensions`,
`createExportExtensions`); menus (`editorMenus`, `resolveMenuActions`,
`registerContextAction`/`unregisterContextAction`); the language catalog
(`buildLanguageOptions`, `compareLanguageLabels`, `GROUP_ORDER`); and the three action-id lists
beside their predicates.

`IMAGE_COMMAND_TITLE` is the slash row's label, which a host may relabel freely. What is NOT
relabellable is the sentinel `isImageUploadingRow` matches — the row's **`id`**, against the
module-local `IMAGE_COMMAND_ID = 'ed.image'` — precisely so a rename of the visible title cannot
silently unhook the disabled-mid-upload state.

**Two href gates are NOT on the barrel**: `isHttpOrRootRelativeUrl` (the image-`src` shape gate)
and `safeHrefOrNull` (the two-step link gate). They are on `internals`, along with the
image-shape pair (`isSafeImageSource`/`isStorableImageSource`) and `createFormIds`, since a host
rewiring a custom image path or any form surface needs all of them. `SafeLink` is on `internals`
too, because it is a tiptap `Mark` and its `Link` import would pull `@tiptap/core` into the eager
chunk every host pays for; a host composing its own extension set is rewiring, which is what this
seam is for.

`Editor.svelte` deliberately has **no** `<script module>` re-exporting the two types. It existed to
make `import Editor, { type EditorFns } from './Editor.svelte'` work, and nothing used it — every
consumer reads them from the barrel, which is the access route the module's policy points at
anyway. Two spellings of one type on a file the barrel already re-exports is the ambiguity this
module spends its fences removing.

## What `internals` carries, and why

The rewire seams: state factories, placement/roving math, dispatch actions. It exports the rove
selectors (`ROVE_BUTTON_SELECTOR`, `BUBBLE_ROVE_SELECTOR`) and the slash-palette extension plus its
selection helpers, so a host rewiring the toolbar, the bubble, or the extension set does not have to
deep-import `../roving` or `../slash-command.svelte` — the one thing the seam exists to prevent. It
also carries the slash palette's _handler registry_ (`setSlashErrorHandler`/`setSlashUploadHandler`
and their getters), which was reachable only by the deep import the same doc calls unsupported —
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
already carries it (`editorMenus`, the three id lists, their `is*Action` predicates,
`registerContextAction` — duplicating the supported API gives a host two import paths to check a
surface against one), or it is a LEDGER seam (`warnOnce`, and `resetWarnOnceLedger` for the same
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

## `HostProps` and `EditorFns`

`HostProps` lives in `types.ts` so hosts can import the types without touching the component file,
and `index.ts` re-exports it. `Editor.svelte`'s destructure carries the structural annotation
`: HostProps = $props()`, so adding a `HostProp` without destructuring it surfaces as a
prop-type mismatch at its next use. The other direction — a prop on the type that the destructure
does not NAME — is one call to `assertPropsCovered<HostProps>(…)` (`state/mount-props.ts`) over
the same names: its parameter is `Record<keyof Props, unknown>`, so a missing key is a compile
error that names it. The names object is built inside `untrack`, which is what keeps a list of
props that nothing derives from from tripping svelte-check's "captures initial value" warning on
every one of them.

`EditorFns` is the `onReady` handoff: `getMarkdown`, `setJSON`, and the rest. The MODULE keeps no
copy of it: `Editor.svelte` forwards the argument to `HostProps.onReady` and retains nothing, so the
host owns the handle — and no second serialization route with its own idea of the format can grow
inside the editor. **A throw from `onReady` is contained**, like every other host callback: it is
reported through the module's one logging policy and the editor stays mounted. The handoff runs at
the end of `wireEditorInstance`, so before the containment existed a host's own coding error tore
the instance down and was reported to the user as "the editor failed to load" — the one failure
class where the message named the wrong cause.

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
is not every user-facing string: status sentences and the forms' error copy stay at their sites
pending a message catalogue, which is what a partial translation would need to avoid shipping an
English error paragraph inside a localised dialog. The typed table-size form's four fields are NOT
withheld: `tableRows`, `tableColumns`, `tableInsert` and `tableSizeHint` are fields here beside
`tablePreview`, because each names a control inside that panel. `paletteGroup` is a FUNCTION taking
the palette's own name and returning its swatch menu's whole name — a suffix left in English would
survive a translated `toolbarActions.textColor`, which is the partial translation the seam removes. See
[editor-accessibility.md](editor-accessibility.md#two-editors-on-one-page-the-chromes-names-are-props).

**`readonly` and `initialValue` are read once at mount.** The tiptap instance is created editable or
not, the Escape/Ctrl+F keydown binds to `document` (readonly) vs the wrapper (edit, so
toolbar/panel focus still reaches the shortcuts), and the slash extension and edit-only event wiring
likewise exist only in edit mode. `ariaLabel` and `ariaLabelledby` are read once when that surface is
created. Flipping a prop afterwards does nothing — remount with `{#key readonly}` when the mode can
change (the KB view/edit pages do). `Editor.svelte` DEV-warns once on each, and in production the
prop change stays a silent no-op. The contract lives on `HostProps.readonly`.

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

**`onError` is the production half of the logging policy, and it exists because the DEV-only
console left a hole.** The seam (`state/defer.ts#reportDegradation`) is deliberately silent in a
shipped build — a hot-path failure would log once per keystroke — so the class it covers (a
detached anchor, a band command that threw, a host callback that threw) had no breadcrumb at all
once deployed, while the user saw only "Action could not be completed". `onError` gets the
module's own sentence without the `Editor: ` prefix the console channel adds, plus the caught
value when there was one.

It is read LIVE — the installed sink closes over the prop, so adding a handler after mount takes
effect without remounting — and the sink is module-scoped, so with two editors mounted the most
recently mounted one owns the channel. A throw from the handler is swallowed. The rule it must
not be confused with: `onContentError` is about the DOCUMENT (a rejected stored JSON) and has its
own always-reported contract; `onError` is about the module's own swallowed failures.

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

**`onUpdate` goes through a live getter and is coalesced to one run per frame**, so presence is
evaluated at frame time: adding a handler from `undefined` later starts serialization without a
remount, while an absent handler still skips it entirely. The coalescing is because `getMarkdown()`
walks the whole document — a burst of transactions (an IME composition, a command that dispatches
more than once) would pay that walk per step while only the last state is observable. The closure
reads the document at frame time, so the host receives the FINAL markdown; the coalescer is
destroyed with the instance, so a queued frame never reaches the host after teardown.

`updateDebounceMs` is the opt-in quiet period on top of that: a positive value replaces the frame
with a `createTimeout` handle, so a burst across several frames still costs one serialization of
the final document. It is read live per transaction, clamped to `UPDATE_DEBOUNCE_MAX_MS` (a quiet
period must not become "autosave every thirty seconds"), and a value of `0` — the default — is
byte-for-byte the per-frame behaviour above. Teardown drops a pending delivery exactly as it drops
a queued frame.
`onContentError` is passed as a live wrapper, while `onReady` reads the current callback at its one
mount-time handoff (and is contained there — see above).

**`onContentError`'s string is the module's most drift-prone literal, and it is one builder**
(`schemaValidationMessage` in `mount-editor.ts`): the two tiptap code paths that can reject stored
content — `setContent` and the `new Editor()` constructor — each carried their own byte-identical
copy, so a host keying a "this page is broken" UI off the text would have split into two branches on
nothing but which path happened to reject first. The PHASE does not go in the string (the content
being rejected at constructor time is the same stored document) — it reaches the console. tiptap's
own message goes to `console.error` instead, because hosts render the host-facing sentence verbatim
and `[tiptap error]: Invalid JSON content` is not something an admin should read in the page.

**The CONSTRUCTOR path is tiptap's `contentError` HOOK, and matching its message was not
enough.** tiptap's `createDoc()` catches the content-validation error INTERNALLY — it builds a
fallback document and emits `contentError`, so `new Editor()` does not throw for invalid content at
all. The module's own `parseJsonContent` only checks that the stored JSON parses and is doc-shaped,
so a document whose nodes carry attributes the schema does not know passes it and fails tiptap's
`Node.check()` — and with the hook unwired, such a document rendered as an EMPTY editor with the
host told nothing, which is the one outcome `onContentError` promises never to be silent about. The
`onContentError` editor option is now wired to the same builder.

**And the message is tiptap's INTERNAL string, so the classification has a second half.** The
`setContent` path throws `new Error('[tiptap error]: Invalid JSON content', { cause })`, and the
CAUSE is ProseMirror's own `Node.check()` failure — a `RangeError`, a platform type rather than a
library's wording. Matching on the message alone means an upgrade that rewords it turns a
recoverable "empty doc + host `onContentError`" into a hard `loadFailed` / Retry row; the cause's
class survives the reword.

Empty input (`setJSON('')`, whitespace-only) is an intentional clear, not corruption: it resolves
silently to an empty doc, symmetric with `getJSON() === ''` and the empty `initialValue` mount path.
Schema checks are enabled on the client and on KB writes; hosts should keep Save disabled until a user
edits or explicitly replaces corrupt content. Programmatic restores apply with `emitUpdate: false`,
so `onUpdate` never fires for `setJSON`.

## Extension points

The module has exactly one shape of host extension point that is a LIST rather than a function: an
action id the host registers, which the module must then know how to treat. There are three such
lists, and they are adjacent in the barrel on purpose — they are the module's only "add your own id
here" lists, and a host that has never registered an action should find them by looking at one rather
than by searching for the concept.

**`COPY_ACTION_IDS` / `isCopyAction`** names the ids whose outcome gets a visible confirmation and
whose dispatch keeps the bubble open. See
[editor-bubbles.md](editor-bubbles.md#the-copy-flash-statecopy-flashsveltets).

**`TOGGLE_ACTION_IDS` / `isToggleAction`** was the same question asked by hand: a chain of four
string comparisons in the middle of `ContextBubble`, one function away from `isCopyAction` and
invisible to every fence. `registerContextAction` is the documented extension point, so a host
registering its own toggle action got a button that rendered, dispatched, and announced itself as a
plain action — with no `aria-pressed`, no `class:is-on`, and nothing failing.

**`HREF_GATED_ACTION_IDS` / `isHrefGatedAction`** names the ids whose `run` refuses an unsafe target
URL — `open` and `copy`, both of which gate on `isSafeHref`. `copy` is the interesting one: it gates
exactly as `open` does (an unsafe href on the clipboard executes somewhere else), so an
`id === 'open'` test missed it, and the registry refused while the button rendered live. The surface
that consumed it read `isActionDisabled('open')` — a loop-invariant expression applied to every
action in a `{#each}` — so an unsafe href disabled `editLink` and `removeLink` too, which are the
only in-place ways to FIX or DELETE an unsafe link.

Two things make this one different, and both are recorded in the file:

- **The set is derived, not declared**: `editor-menus.test.ts` asserts that every registry entry
  whose `run` mentions `isSafeHref` is in it AND that every id in it really does consult
  `isSafeHref`, because the membership is a property of the code rather than a constant anyone
  maintains.
- **"No URL" is not "an unsafe URL"**: `isSafeHref('')` is `false`, so gating on that alone disabled
  every href-gated id on a plain text selection — caught by a pre-existing test that registers a host
  `copy` override over a text target. The predicate reads a `url !== ''` conjunct for exactly that
  reason.

### Registering and unregistering

`registerContextAction` validates the id, label and single implementation before freezing the entry —
registry entries are frozen, so direct assignment is not the path. The unregister THUNK it returns is
**order-independent**: a single captured `previous` was not, because two registrations of one id
disposed in registration order left the FIRST host's action installed forever, silently — the first
disposer correctly declined to clobber its successor and correctly took the built-in with it. It is a
stack per id now, so the registry entry is always its top, and emptying the stack reaches
`builtInActions`.

`surface.dom.test.ts` asserts that `contextMenuRegistry` — the one mutable map in the module, whose own
policy says only its entries are sealed — is on no barrel at all, so a host cannot assign over a
sealed map.

Registry actions carry an explicit `danger` flag (destructive styling + divider) instead of the
renderer guessing from id prefixes. `editorMenus` is deep-frozen.

### Three more seams so a host does not re-derive an invariant

- `panel-focus.ts#resolveActiveEditor` — the prop-then-getter instance accessor the two floating
  surfaces that declare their own.
- `state/shell.svelte.ts#PaletteConfig` — exported because `PanelSwitch` types the record it is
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
unless the action carries `readonlySafe`.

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
the `readonlySafe` flag, because copy/open must keep working on a readonly bubble.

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
