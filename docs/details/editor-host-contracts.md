# Editor host contracts: focus, mode, changes and errors

What the component does at run time for the app around it. Entry points and props are in
[editor-public-surface.md](editor-public-surface.md).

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

**Read-only** editors give the ProseMirror surface `tabindex="0"`, so a keyboard user can enter the
document. The document-bound Ctrl+F ignores presses inside another editor's wrapper, and task
checkboxes are disabled through a `childList` observer (tiptap renders them focusable, where Space
would toggle and revert).

## `onchange` and `setValue`

**`onchange` goes through a live getter and is coalesced to one run per frame.** It receives the
handle, so the document is serialized only if the handler asks. The coalescing is because a handler
that does ask walks the whole document — a burst of transactions (an IME composition, a command that
dispatches more than once) would pay that walk per step while only the last state is observable.

`changeDebounceMs` is an opt-in quiet period: a positive value replaces the frame with a timeout, so
a burst across frames is one call. It is read per transaction and clamped to
`UPDATE_DEBOUNCE_MAX_MS`.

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

## Refused documents and errors

`oncontenterror` says one thing: **a stored string was refused**
([editor-stored-documents.md](editor-stored-documents.md#refused-documents)). The sentences live in
`stored-document.ts`, since hosts show them verbatim; the cause goes to the console and
`onEditorError`. A `contentError` that tiptap raises after mount is a refused insert: it reaches
`onEditorError` only and locks nothing.

`setValue('')` or whitespace is an intentional clear. `setValue` does not call `onchange`
(`emitUpdate: false`).

**`onEditorError` is the production half of the logging policy, and it exists because the DEV-only
console left a hole.** The seam (`state/defer.ts#reportDegradation`) is deliberately silent in a
shipped build — a hot-path failure would log once per keystroke — so the class it covers (a
detached anchor, a band command that threw, a host callback that threw) had no breadcrumb at all
once deployed, while the user saw only "Action could not be completed". A handler gets the
module's own sentence without the `Editor: ` prefix the console channel adds, plus the caught
value when there was one.

It is a page-wide export rather than a prop, because the reporting code does not know which editor
it belongs to. A report reaches each handler once however often it subscribed, each release removes
its own subscription, and a throw from a handler is swallowed.

## Content height

`contentMaxHeight` is checked for shape, because the browser drops an unparseable value without a
sign. What is refused is in [editor-content-height.md](editor-content-height.md#which-cap-values-are-refused).
