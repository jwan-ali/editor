# Editor ambient-DOM seams: shadow roots and transient nodes

## Ambient-DOM seams

The editor can live inside a shadow root, where the ambient `document` misreports both focus and
pointer targets. Focus rules are in [editor-focus.md](editor-focus.md).

### `composedActiveElement` (`dom.ts`)

**Every focus read in the module goes through `composedActiveElement`**, since inside a shadow root
`document.activeElement` is the shadow HOST and every `contains` test fails. That includes the
`execCommand` copy fallback, which restores focus afterwards.

The descent is bounded by `MAX_SHADOW_HOPS` (32), and the bound is a SAFETY net
rather than a policy: each hop strictly descends (`shadowRoot.activeElement` is
inside `el`), so a real document nests a handful of roots deep and 32 is far past
anything legitimate. What the bound buys is protection against a synthetic
`shadowRoot` that reports itself forever.

`handleMenuKeys` reads `e.target` first and `roveFocus` takes its origin as a parameter, so
`roving.ts` needs no document read of its own.

### `eventInsideContainer` (`dom.ts`)

**Every pointer read on a WINDOW listener goes through this**: `e.target` is retargeted at a shadow
boundary, and the failure is silence, not a wrong value.

The seam keeps a cheap `container.contains(e.target)` test and falls back to the
composed read only on a miss, so a same-document move still costs one `contains`. Its
soundness argument is about `trackHoverTarget` alone ("nothing it would have acted on
is lost") — the close path is the half that has to survive it. See
[editor-bubbles.md](editor-bubbles.md).

`scrollMovesContainer(event, container)` is its scroll-side sibling for a capturing `window`
`scroll` listener: it accepts the page (a non-element target, the document or the scrolling
element) and anything inside `container`, and ignores every other scroller. Both table surfaces
use it, so "which scrolls make this geometry stale" has one answer.

`focusStaysWithin(event, container)` is the one answer to "does the focus that leaves stay in here",
from `relatedTarget`: a focusout's own target is always inside. It is `false` for a lost focus, and a
dialog that must not close for one asks for that first. It also accepts the shadow HOST: a delegated
`focusout` is seen from outside the shadow tree too, so a move between a surface's own controls arrives
with the host, and `container.contains(host)` is false. Without that, Tab between two of a dialog's own
fields closed it. The host cannot name the node the focus went to, so the answer is "still in that
tree": the surface stays open, and the next focusout from outside closes it.

**"Outside the container" is not "off the surface" for the overlays.** `TableHandles` renders
beside `.tiptap-editor`, so `container.contains(handleButton)` is false for every handle. The
handles' pointer gate therefore excludes their own chrome first (`overOverlayChrome`), or a pointer
travelling to a handle would unmount it. `components/TableHandles.dom.test.ts` mounts the two as
siblings.

### The visual viewport

Mobile engines **replace** `window.visualViewport` when the on-screen keyboard opens or the URL bar
collapses, so a teardown that reads it again removes from a different object and leaks its handlers.
`followAnchor` (`state/follow-anchor.ts`) is the one place that listens to it, and adds with an
`AbortSignal`, which stays with the object it was given to. `dom.dom.test.ts` fences the one place.

`placement.ts` reads the property too, on purpose: `getViewport()` takes a FRESH reading on every
call and attaches nothing.

### `clickTransientAnchor`

`clickTransientAnchor(anchor, container)` owns "build an `<a>`, mount it, click it, take it out".
The anchor must be attached for the click (older WebKit ignores it otherwise) and removed in a
`finally`, or a throwing `click()` would leave a live `<a target="_blank">` behind. With a null
container it uses `lastResortMount`, and reports `false` only when there is no body.

Transient mounts otherwise share one rule: `editorMount(editor)` for editor-owned
nodes, `mountFromElement(el)` for element-owned ones (LinkForm's open-link anchor,
which owns no editor accessor by design) — both prefer `.tiptap-wrap`, then the shadow
root, then the body.

### The transient-mount ladder

`lastResortMount` (`editor-dom.ts`) owns the fallback. **The document body is the last resort, and
its ABSENCE (before parsing, or in SSR) is a give-up**: it returns `null`, meaning "cannot mount".

**The `DocumentFragment` arm is load-bearing for the shadow-root case.** Inside a
shadow root `document.body` is the WRONG answer — the node would render outside
the tree the host owns — so `mountFromElement` returns the `ShadowRoot` and
`lastResortMount` passes it through untouched rather than prefer body.

The `catch` in `mountFromElement` (a detached element) and in `editorMount` (a detached view) name
their cause, and neither falls through to a hand-written `?? document.body`.

### `observeSize`

`observeSize` returns one function, the release of the `ResizeObserver` it made, so an observer
cannot outlive its binding. The release is idempotent.

Two smaller facts are load-bearing. `observe` returns a no-op when
`ResizeObserver` is ABSENT rather than throwing, so a caller in an environment
without one (jsdom, an old webview) needs no guard of its own. And the callback
receives the element, so an identity re-check reads as
`if (openPanelEl === observed) …` rather than closing over a variable the observer
and the binding could disagree about.

**It watches ONE element's box, so it cannot watch content**: typing into a clamped scroller
resizes nothing. The "More below" hint is fed by three edges instead: the caret tick, a
`childList`-only `MutationObserver` for nodes that appear without a transaction, and the size
observer for the box. The measurement is a `$derived`.

### The caret-placement seam

The link/image actions act on the HOVERED element, not the caret — the caret is
wherever the user last clicked, so the caret is placed on the element first. Two
helpers do that, and they share their pieces:

- `posOfElement` is the ONE `posAtDOM` call, so the try/catch lives once. Any
  throw maps to `null`: ProseMirror surfaces a detached anchor as a `RangeError`,
  but other error types from a stale anchor must degrade to the same silent
  no-op rather than crash the click.
- `positionInDoc` is the ONE bounds check. `undefined` is `true` and that is the
  point, not an oversight: the size cannot be read from a test double or an
  editor mid-teardown, and every caller has always treated that as "no check"
  rather than "refuse".
- `docSize` is the ONE read of the document's end position, including the
  `as { content?: { size?: number } }` hole that a minimal editor double needs.

`selectElement` and `selectImageElement` are the twin pair, and they differ in one
step: the image variant has to find the image node itself, because a leaf node
reports its position one step after its start (hence the `+1` retry). Both carry
the same `warn` flag, which is what makes a detached anchor findable — the call
site that consumes the answer (`bubble.svelte.ts`) returns `false` with no
breadcrumb of its own, so without the flag a detached image anchor would be a dead
click with nothing anywhere. `warn: false` is for the callers where a detached
anchor is a NORMAL outcome (`table-commands`' `focusCellAt`, where the band was
just deleted).
