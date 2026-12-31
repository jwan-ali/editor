# Editor shell: logging, teardown and listeners

The state graph and the panel slot are in [editor-shell.md](editor-shell.md).

## The one logging policy

`state/defer.ts#reportDegradation` is the module's ONE logging seam, and it is the rule in
[editor.md](../editor.md#repairs-and-degradation) as code: **every swallowed `catch` needs a
named benign cause, and "it threw" is not one.** The judgement each time is whether the failure
is RECOVERABLE-BY-DESIGN (the module's default) or DEGRADES-SILENTLY-AND-FOREVER (a panel that
never focuses, a node stranded in the DOM, a listener never released). **Only the second earns a
log, and a log in DEV only.**

**A failure the user already sees is not logged again**: a failed mount renders the Retry row, a
failed upload the status row, and a refused document goes to `oncontenterror`.

**DEV only, because a failure on a hot path is one per keystroke**: a throwing `onchange` handler
would spam a production console.

**Every host callback is CONTAINED** (`callHostCallback`): `onchange`, `oncontenterror`, the upload
error handlers, the panel hooks and `onready`. A throwing `onready` must not look like a failed
mount and render the Retry row over a working editor.

**That is the rule for DIAGNOSTICS, and the module has a second tier the rule does not cover:**
a fault whose CAUSE no surface can carry logs in **production**, once per occurrence. The
criterion is the surface, not the severity — if the user-facing message already says everything
there is to say ("Upload failed."), the console is the only place the cause can exist, and
suppressing it leaves a report with no diagnosis:

- the dynamic tiptap chunk failing to load (`Editor.svelte`) — the Retry row cannot say
  _offline / stale deploy / CDN_;
- a failed transfer or a host `uploadImage` that threw (`upload.ts`) — the status row carries
  one sentence for every cause, and `uploadFailedMessage(source)` names which half faulted;
- a stored document that fails schema validation (`mount-editor.ts`) — the user is told the
  document could not be read, and the validation error is the only explanation of WHY;
- the Word exporter answering 200 with an empty document (`server/word/export.ts`) — a server
  has no status row at all;
- the slash menu's Image row with no picker registered (`slash-command.svelte.ts`) — a wiring
  fault that leaves the press doing nothing.

Two consequences worth stating, because both are load-bearing rather than incidental. A site in
this tier must log **once per occurrence**, never per frame or per keystroke — which is why the
`onchange` path above cannot use it. And it may not invent a second sentence: it logs the
`Error` or the shared message helper, so the console and the surface say the same thing about
the same event.

**`warnOnce` (`warn-once.ts`) is the third answer to "how should this module log", and it is
DEV-gated too** — hence this seam rather than a fourth spelling. The two differ in WHAT they
report: `warnOnce` is a CONFIG fault (an unknown action id, a missing `ctx.type`), repeated
once per fault; `reportDegradation` is a RUNTIME fault (an action threw, an upload failed).

**A host can take the same events in PRODUCTION through `onEditorError`** (`state/defer.ts`,
exported), and `reportDegradation` calls its handlers **before** the `DEV` (`esm-env`) gate.

Three constraints on that channel, all stated where it is defined:

- **the subscriptions are PAGE-wide, and a report reaches every handler once.** The failures are
  raised from modules with no host reference (`dom.ts`, `bubble-actions.ts`,
  `table-handles.ts`), and threading a host parameter through every one of them would put an
  argument on functions whose design is that they take none. So the API is a module export, not a
  prop that would claim to be about one editor.
- **each release removes only its own subscription**, so two callers that passed the same function
  cannot unsubscribe each other.
- **the handler is called inside a `try`**, and its own throw is dropped — reporting a broken error
  channel through the error channel is a loop.

The console half is unchanged and is what a host with no `onEditorError` handler still gets in DEV.

**A bare `if (DEV) console.*` is NOT one of the three.** It is a line for the developer about something
the user hears of in another way (a failed upload has its status row) or that needs no action from the
host, such as an undo step that joins the typing. Whatever a host should count goes through
`reportDegradation`.

## Teardown

**Every store the shell owns has a `destroy()`, and the shell calls all of them**: `tableGrid`,
`toolbar`, `bubble`, `caretTick`, `tooltip`, `find`, `panel`. Upload state is the component's. A
store must reset itself in its own `destroy()`, not by a hand-written line in the fan-out.

A `destroy()` owes:

- **The DOM nodes its `bind:this` fields hold** (`bubble.el`, `link.input`, `link.textInput`,
  `imageAlt.input`, `tableGrid.gridEl`, `find.input`), for a store driven without a component. Read
  the list off the `bind:` sites; `link.textInput` is bound in two. The test binds each field before
  asserting it is null.
- **An end to what it started elsewhere**: `find.destroy()` ends the extension's search, or its
  highlights would outlive the bar.
- **A stop to what it reports**: `toolbar.destroy()` resets `tb` and `platformReady`, or a destroyed
  shell would still report a current swatch.
- **The drafts** (`link.url`, `link.text`, `imageAlt.alt`). A close keeps them for a re-open; a
  teardown has nothing to re-open.
- **Nodes a tracker holds outside `bind:this`**, such as the hover tracker's anchor.

**`createBubbleState` closes its latch AFTER teardown's own final `close()`.** Closed first, the
funnel would refuse the very call that releases the target. The public methods that write are
wrapped where the store hands them out, with `latch.whileOpen(fn)`: after teardown they do nothing.

`triggerAttachment` / `panelAttachment` return a cleanup, so unmount releases trigger and panel
nodes instead of leaving them dangling on detached zero-rects.

**An attachment's cleanup runs when the ELEMENT unmounts, not when the STORE is destroyed — and those can be different events.** The store can be
destroyed with the panel still mounted, so the store holds every live `ResizeObserver`
release too (a `Set`: a slot swap briefly has two) and drains it in `destroy()`. `observeSize`'s
release is idempotent, so both owners may call it.

**A slot change can KEEP the element, so the attachment re-runs on the slot.** `setSlot` drops
`openPanelEl` on every id change, because the replacement is usually a different component. Two
pairs are backed by the SAME component — `blockType` ↔ `align` (`MenuPanel`) and `ctxColor` ↔
`ctxHighlight` (`PalettePanel`) — and there Svelte re-renders props in place and the node survives.
`panelAttachment` reads `openMenu`, so it runs again and hands the node back. Without that the panel
keeps the previous trigger's coordinates, `repositionPanels` skips it, and `panelKeys` roves against
a null container — arrows, Home and End would be dead keys. The rest of its body is `untrack`ed:
positioning reads the trigger, and a moved trigger must not rebuild the observer.

**Latches.** Stores use `createLatch()` (`state/defer.ts`). It is deliberately not reactive, being
read only in imperative entry points and callbacks. `shell.ts` needs none: it calls children that
latch themselves. An exported writer carries the latch like any other, and so does the caret tick,
which the shell owns and destroys after the bubble; its `destroy()` writes nothing.

**Every member a store returns refuses after `destroy()`.** A setter starts with
`if (!latch.guard()) return`, including the ones a `bind:this` drives: `destroy()` clears the node
before the latch closes, and Svelte's own unmount write would hand it back. A method that writes is
`latch.whileOpen(fn)` in the returned object, so an unguarded one shows in the list.
`surface.dom.test.ts` reads that object for the bubble, find, link-form, alt-text and grid stores; a
member with neither has to be named there with its reason.

**`destroy()` is idempotent** where it releases conditionally on being first
(`if (!latch.close()) return;`).

## The global listener bundles

Two bundles of window/document listeners exist, and they are deliberately
separate. `doc-listeners.ts` owns the editor-WIDE bundle — pointer, scroll,
resize and focus handlers, all of them delegating to the state stores — and
`mount-listeners.ts` owns the listeners that belong to the tiptap INSTANCE:
keydown, file drag, page hide, the readonly owner-rememberers and the portal keydown. That set
depends on the mode, so a change of mode aborts it and binds a new one.

**Each bundle has ONE `AbortController`, so the add and the remove are the same
statement.** The hazard a hand-written pair has is not brevity, it is that
nothing stops the two halves from disagreeing, and the concrete place they
disagree is the OPTIONS: removal matches on `capture` only, so a listener added
with `{ passive: true }` has to be removed with no options at all, while the
capture-phase ones have to repeat `{ capture: true }` in both halves. With a
signal the options are written once.

**The `capture` flag is orthogonal to the abort wiring.** It is still passed
where the listener needs the capture PHASE, and it does not merge with the
signal.

**Following the page is `followAnchor`** (`state/follow-anchor.ts`): scroll, resize and the visual
viewport, once a frame. The bundle, the code language menu, the Markdown offer and, for the size
alone, `createViewportWatch` all use it, and it releases its own listeners and frame.

The keydown bindings themselves — the ContextMenu key, Ctrl+K, Alt+Shift+T,
Escape and Ctrl+F, and the modifier policy they share — are described in
[editor-keyboard.md](editor-keyboard.md).

## The form boundary

**The module's own `<form>`s can be NESTED inside a host's form, so a submit must not leave them.**
`FormShell` and `TableGrid`'s size form are real forms so that `Enter` submits natively. A host that
wraps the editor in a form then gets a nested one, and `submit` bubbles:

- the HTML is invalid, and a server-rendered parser would drop the inner form;
- SvelteKit's `use:enhance` on the host form throws, because the submitter is not its member;
- a host `onsubmit` runs, saving the page on a press that belonged to a dialog.

So each calls `e.stopPropagation()` beside `e.preventDefault()`.
`components/form-boundary.dom.test.ts` fences it on mounted components, with a control case on a
plain nested form.

For the same reason the find bar's replace inputs stay unmounted while the fold is closed: a
mounted input would be submitted with the host form.

## The code-block language menu is not a panel-slot surface

The code block's language picker is a floating surface the panel slot does not
own. `CodeLanguageMenu.svelte` is mounted by the node view in `code-block-view.svelte.ts`,
portalled to the editor's `.tiptap-wrap` (or the shadow root, or
`document.body`), and it carries its own keyboard contract rather than the
panel's: Escape refocuses its trigger and Tab dismisses WITHOUT refocusing,
because the trigger is a button inside the ProseMirror document.

It stays on its trigger through `state/follow-anchor.ts`, which re-places a surface once a frame
while the page scrolls or resizes.

It therefore registers no panel hooks, never appears in `panel.openMenu`, and is
never closed by the panel's close path. The rest of the code-block subsystem —
the shared `language` render-gate, the node view, the grammar load and the
language catalog — has its own home:
[editor-code-blocks.md](editor-code-blocks.md).

## `$state` vs `$state.raw`

Reach for `raw` when a value is only ever REPLACED wholesale and never mutated
field-wise. The complete list, because the rule is only useful if it is exhaustive:

- `bubble.current` (`state/bubble.svelte.ts` — a fresh proxy per replacement, and
  `bubble.reposition` rewrites it on every capture-phase window scroll)
- `tip` (`state/tooltip.svelte.ts`), `failedFiles` and `progress`
  (`state/upload.svelte.ts`), `live` (`state/copy-flash.svelte.ts`)
- `tableGrid.hover` (`state/table-grid.svelte.ts`)
- in `state/table-band.svelte.ts`: `handles`, `openHandle`, `openRect`, `preview`,
  `handlesTableEl`, `openTableEl`
- in `TableGrid.svelte`: `roving` (the live-region message beside it is a plain
  `$state` string — it is a primitive, so `raw` has nothing to gain)
- the `instance` / `editorFns` handoffs in `Editor.svelte`

**The reason is invalidation granularity, not proxy `get` traps.** `raw` writes one
signal for the whole value, where `$state` builds a per-field source map and
deep-compares on write — and for a plain object literal (which Svelte _does_
deep-proxy) every field read also costs a trap on whatever path touches it. It is
NOT because the value has prototype accessors: Svelte 5 does not proxy class
instances at all, so a `DOMRect` or a DOM node was never wrapped in the first place.
Reach for `raw` on DOM nodes and class instances for reason 1 even though they would
not have been proxied, and on plain literals for both reasons.

**In practice the DOM-node fields are `$state`, not `raw`** — `openTriggerEl` /
`openPanelEl` (`panel.svelte.ts`), `bubble.el` (`bubble.svelte.ts`),
`tableGrid.gridEl`, `find.input`, and the `bind:this` nodes in `TooltipOverlay` /
`TableHandles`' `bubbleEl`. Svelte never proxied them, so there is no behaviour
difference and no cost either way; the list above is the list of fields where the
choice DOES matter, which is the sense in which it is complete.

`toolbar.tb` is `$state.raw` too. The panel's two-way bindable flags keep `$state`, since `bind:`
needs it; see [Write protection](editor-shell.md#write-protection).

### Module scope is a scope, and this library hosts N editors

`shortcuts.ts` and `state/toolbar.svelte.ts` keep TWO halves of the platform-readiness flag, and the
split is the whole rule:

- the **browser-wide** half is at module scope and is a PLAIN boolean
  (`platformKnown`), deliberately not `$state` — whether `navigator` is readable is a
  fact about the BROWSER, not about an editor;
- the **per-instance** half lives inside `createToolbarState` and is a `$state`
  (`platformReady`) — "has THIS store's toolbar mounted" is a fact about an EDITOR.

**A module-scope `$state` in a library is ONE instance shared by every editor**: mounting one would
invalidate another's toolbar, or flip its labels mid-hydration. `markPlatformKnown()` sets the
browser-wide flag and resets the memoized platform sniff; the store's `markPlatformReady()` calls
it and sets the instance's reactive edge, behind its latch. `destroy()` releases only the instance
half. `state/toolbar.test.ts` fences it.
