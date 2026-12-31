# Editor keyboard: shared predicates and advertised shortcuts

The roving, Tab and Escape contract and the key bindings are in [editor-keyboard.md](editor-keyboard.md).

## Navigation keys are defined once

**`isRovingNavKey(e)` is the one "navigation key we own, without a modifier" test**: `isNavKey(e)`
plus the modifier exemption, both exported. The toolbar, the table grid (which cannot use
`handleMenuKeys`, as a spatial grid must not wrap) and the slash palette use them, so that a new
key or a modifier rule reaches all. The `Arrow` prefix is the module-private `isArrowKey`, and
`roving.dom.test.ts` fences `startsWith('Arrow')` to `roving.ts`.

### The keydown handler names what it needs

`createEditorKeydown(ctx)` in `mount-keyboard.ts` takes its dependencies as an `EditorKeydownCtx`
record, and each key has a named handler inside it. The returned listener only decides which one: the
menu key and Escape first, because they also answer from a text field, then **one** text-field check,
then the shortcuts. It is built after the instance exists, because it reads the editor.

## Enter is dispatched ABOVE the roving gate

**Enter is not in `isRovingNavKey`'s set**, so a caller that routes it through that gate has dead
code, and in the slash palette `baseKeymap` would split the block. Enter is dispatched before the
gate ([editor-audit-lessons.md](editor-audit-lessons.md) §5).

`roving.dom.test.ts` fences the ordering and the key set, on the prefix form only: after the gate a
consumer may compare with `Home` or `End`.

**The modifier test is the arm's OWN, and it has to stay that way:** the shared
`isRovingNavKey` cannot express "Enter, but not Shift+Enter", so hoisting the arm above that
gate does not inherit its modifier handling. **Shift+Enter is explicitly NOT a selection** —
it is a soft line break and falls through to the editor. The palette's `modified` flag covers
Ctrl/Meta/Alt but deliberately excludes Shift, because Shift is load-bearing for the Tab
branch, so the Enter branch tests `shiftKey` itself.

The slash palette adds Home/End, Tab selects the active item (like Enter — without this Tab
would fall through to the editor with the palette still open), Shift+Tab dismisses the
suggestion without invoking the editor's tab fallback, and resets the selection to the
first **selectable** row whenever the query changes (the uploading Image row is never
selectable, so index `0` would be a dead stop).

## `bubbleFocusLatch`

`bubbleFocusLatch` is the shared `focusout` handler that clears a "focus is inside me" latch, which
both bubbles' close paths read before taking the caret back.

**`focusout` must be judged by `relatedTarget`.** It fires on the node being LEFT and bubbles, so on
an ancestor's handler `target` is inside the container for every event. `roving.dom.test.ts`
checks every `focusout` binding in the module: a NAMED handler, in a file that reads
`relatedTarget`.

Both bubbles share `handleBubbleKeys`: `handleMenuKeys` plus the typing guard, with `trigger: null`
and a document refocus in place of the trigger a bubble lacks.

## The typing guard

`isTypingTarget` — input/textarea/every contenteditable flavor including `plaintext-only` —
is shared by the panel keydown and `roving.ts`'s `handleBubbleKeys`. The mount keydown
shares the LISTS rather than the predicate, for a reason of its own: it must also exempt
the editor's own document, which it handles inline. So its local `inTextField(e)` tests
`TEXT_FIELD_SELECTOR` (one of the two exported halves) and is called at all FIVE sites that
need it (ContextMenu key, Ctrl+K, Alt+Shift+T, Ctrl+F, the portal bridge). The two arms
that must also exempt foreign contenteditable hosts apply `CONTENTEDITABLE_SELECTOR`
themselves, right where the exemption is needed.

**`roving.dom.test.ts` fences every `closest`/`querySelector`/`matches` call in the module,
outside `roving.ts`, to either omit the editable family or be built by interpolating the
exported lists.** A bare `[contenteditable]` also matches `[contenteditable="false"]`, and throws
nothing.

`roving.dom.test.ts` allows exactly one extra token, `a`, in a selector built from the lists, plus
exact selector strings with a reason (`mount-editor.ts` disabling task checkboxes in readonly). An
allowance derived from the lists' own tokens would pass a hand-written `input, textarea`.

## The advertised shortcuts are a claim about somebody else's code

`shortcuts.ts`'s `SHORTCUTS` record feeds both a button's `kbd` chip and its `aria-keyshortcuts`
from one row, and is exported so the fence reads the rows the buttons render.

**A row may carry `keys` only once the keymap binds it** (`editorKeymap` in `extensions.ts` adds
what tiptap lacks). Most rows are StarterKit defaults this module does not own, so an upgrade or a
host `disable()` could make an announced binding false.

`BLOCK_TYPES` and `ALIGN_OPTIONS` carry no keys; `Alt+1..9` is the browser's tab switch.

`aria-keyshortcuts` is on the toolbar buttons and the table handles, but NOT on the
find steppers, which deliberately omit it: Enter/Shift+Enter only step while focus is in the
find inputs, so advertising them as button shortcuts would imply they work globally.

### The fence

`shortcuts.dom.test.ts` presses every advertised key on a REAL editor and asserts the document
changed in the way the button is labelled. Three properties of that choice are the point:

- **It is behavioural, not a keymap read**: pressing the key checks that it does the right thing.
- **The synthetic event has to carry `keyCode`.** `prosemirror-keymap` matches
  `modifiers(event.key)` and lowercases neither, so a real `Ctrl+Shift+S` (which a browser
  reports as `key: 'S'`, `keyCode: 83`) reaches `Mod-Shift-s` only through the keyCode
  fallback its own source cites. An event without a `keyCode` reports **working shift
  bindings as dead**.
- **Every event is browser-accurate, including the shifted glyph.** `Shift+8` is `key: '*'`,
  `-` is `keyCode: 189` (not char code 45), and a row's own capital letter is the SHIFTED key.
  A synthetic `key` no keyboard produces tests something a user cannot do.

The two rows `mount-keyboard.ts` dispatches from its own keydown listener (`Mod-k`, `Mod-f`)
are in no extension keymap and cannot be pressed here, so they are covered behaviourally in
`mount-editor.dom.test.ts` — and the fence **checks that by name**, deriving each chord from
the row rather than typing it.

The fence closes with an **accounting**: a new shortcut is either pressed here, named in the
`DISPATCHED_ELSEWHERE` list, or the balance assertion fails. Without it the fence would cover
only the rows that existed when it was written.

`Toolbar.dom.test.ts` mounts the toolbar for the one thing it owns that nothing else can: the
shortcut table. It asserts every control's visible `kbd` chip and its `aria-keyshortcuts` are
derived from the same `SHORTCUTS` row, pins the whole keymap, and adds a second case pinning
the _other_ direction — a toolbar binding `mount-keyboard.ts` registers that no row advertises.
Add the row when you add the keymap branch, not after. A binding no button performs has no row:
`Alt+Shift+T` (the menu or row handle of a table the caret is in) and `Mod+Shift+M` (merge or split).

Shortcut labels are platform-aware via `kbShortcut` (the platform is sniffed lazily once and
memoized — `userAgentData.platform` with `navigator.platform` fallback, never baked in at
module load; `resetPlatformMemo` is the re-sniff test seam) and `ariaShortcut(keys)` is its machine-readable twin
(`Meta+b` / `Control+Shift+z` — the display labels are not valid `aria-keyshortcuts` values).
SSR and the first client render use neutral `Ctrl`/`Control` labels; marking the platform
known (`markPlatformKnown()` page-wide, or a store's `markPlatformReady()`) switches to the detected
platform after mount, preventing hydration mismatches.

**Platform readiness is per INSTANCE, with a browser-wide half**: see
[editor-shell-lifecycle.md](editor-shell-lifecycle.md#module-scope-is-a-scope-and-this-library-hosts-n-editors).

**The neutral label has exactly one home: `kbShortcut`.** `surface.dom.test.ts` fences the literal
by scanning the module for it.
