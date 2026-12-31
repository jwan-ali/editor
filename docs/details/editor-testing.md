# Editor testing

Tests run in two Vitest projects, as in `ja-ui`: `server` (node, `*.test.ts`) and `dom`
(happy-dom, `*.dom.test.ts`). A suite whose assertions need jsdom (mostly geometry) says so in its
header with `@vitest-environment jsdom`; these include `TableHandles`, `table-handles`, `dom`,
`hover`, `mount-editor`, `doc-listeners` and `stored-document`. happy-dom answers some questions
differently from a browser, so an assertion that something is ABSENT is worth seeing fail once.

The rules for tests that read source and CSS are in [editor-fences.md](editor-fences.md).

## Conventions

- Every pure helper and state module has a sibling test, including the dispatch surface
  (`actions.dom.test.ts`), the DOM-to-caret helpers (`dom.dom.test.ts`) and the shell wiring
  (`state/shell.dom.test.ts`). State factories take injected getters (`() => editor`), so tests
  build mocks without tiptap.
- The panel, find and context tests wire real state factories together as `createEditorShellState`
  does. **When adding a hook, extend the wired test, not just the unit.**
- Invalid JSON and schema-invalid content are covered by real-editor extension tests.
- Component tests use raw `mount()` / `unmount()`, not `@testing-library/svelte`: the module's
  portability contract is tiptap and svelte, and teardown-order tests want manual control. Call
  `tick()` after `mount()`, since `onMount` flushes on the microtask queue. They need the
  vitest-only `browser` resolve condition (`resolve.conditions` in `vite.config.ts`).

## Techniques the module needs

**A `.svelte.test.ts` when a test drives a PROP change mid-mount** (`MenuPanel`'s slot-swap
refocus): a runes component has no `$set`, so the test needs `$state`, and a plain `.test.ts` gets
no runes transform.

**A module-level `vi.mock` in a dedicated file** for anything that must start from a singleton's
initial state: `code-block-highlight.grammar-failure.dom.test.ts` rejects the `highlight.js`
imports. It needs `resetGrammarMemo`, and since `lowlight` registration is one-way, "registers
nothing" can only be asserted before anything has succeeded.

**A deterministic rAF harness.** `state/find.dom.test.ts` and `state/hover.dom.test.ts` stub the
globals and flush the queue synchronously. A bare `vi.useFakeTimers()` replaces the stub (its
default `toFake` includes rAF, which never fires under `advanceTimersByTime`), so name the faked
globals. The stubbed `cancelAnimationFrame` must really drop the callback, or a teardown leak cannot
be seen.

**Isolation is a seam, not a registry reset.** `vi.resetModules()` leaves two instances of the
module under test with disagreeing memos. To reach a memoised singleton, mock the class it is built
from (as for `server/to-json.ts`'s `MarkdownManager`).

**Do what the browser does between two events.** A test that calls two DOM handlers synchronously
skips the microtask checkpoint between real dispatches, and can pass over code that never runs.

**Assert a rule in its own unit.** `MAX_FILENAME_BYTES` is a byte budget, so the fixture has to hold
characters whose byte and character counts differ.

## Coverage inventory

**Mounted, behaviour-bearing:** `TableHandles` (pointer to handles, handle to bubble, dispatch
routing, outside-press and scroll close, focus kept on a held handle and returned to the document),
`TableCellHandle`, `ContextBubble`, `FindPanel`, `SlashCommandList`, `LinkForm`, `ImageForm`,
`MenuPanel`, `Toolbar`, `BubbleShell`, `IconToggle`, `PanelShell` (through `MenuPanel` and
`PalettePanel`), `TableGrid`, `PalettePanel`, `TooltipOverlay`, `LinkPreviewCard`, `ImageStatusRow`,
`TipWrap`, `LiveRegion`, `BubbleButton`, `PanelTrigger`, `PanelSwitch`, `CodeLanguageMenu`.

**No dedicated test:** `Swatches` (roving and the retired-hex tab stop are covered through
`PalettePanel`), `FormShell`, `TextField`.

`setAriaControls`'s release is unit-tested for removing the token only when the id still matches:
a wrong token is invisible in every other test.

`code-block-highlight.dom.test.ts` covers the node view, and `code-block-decorations.dom.test.ts`
the highlighting plugin (equivalence with a highlight from scratch, the cost of each edit, the
deferred auto-detection).

The pathological-payload cases in `mount-editor.dom.test.ts` carry no timeout override: jsdom's
parser is superlinear in nesting depth, so they use a depth that is large enough to matter and pin
the number of `textContent` reads.
