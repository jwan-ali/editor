# Editor (`src/lib/editor`)

A tiptap-based rich-text editor, published as `@ja/editor` and built on the `@ja/ui` kit. Three
contracts come before anything else:

1. **Portability.** No `$lib` / `$app` / `$env` imports, no host CSS dependency, and a public barrel
   that does not pull the tiptap graph.
2. **One answer per question.** "Can I talk to the editor?", "does this rule apply?" and "where does
   this live?" each have a single named home. A second spelling of an answer is a defect.
3. **A rule with no observable consequence is not claimed.** A rule about how code is _written_ has a
   fence on its shape, and a fence never seen to fail is not yet evidence.

Why it is built this way, and what was left out, is in [design.md](design.md).

Start with the [layering table](#layering) to find where a file belongs, the
[rules](#rules-this-module-holds-itself-to) for the shared argument, and the
[deep dives](#deep-dives) for per-subsystem contracts.

## The portability contract

**No `$lib`, `$app` or `$env` imports.** The Word import's replaceable steps (`sniffImage`,
`htmlToMarkdown`, `decodeEntities`) have defaults in `server/word/`, and a host passes its own
through `docxToPageContent`'s `helpers` argument (`DocxConversionHelpers`).

The client tree imports only `@ja/ui`, `esm-env`, `@tiptap/*`, `svelte`, `@lucide/svelte`,
`lowlight` and `highlight.js` (grammars by dynamic import). `server/` is Node-only and adds
`node:*`, `jszip`, `mammoth`, `docx` and `turndown`. `testing/` holds test-only helpers: no barrel
reaches it and it is not published.

**No lint rule enforces the import ban.** In this package `$lib` would resolve to the repo's own
`src/lib`. What is fenced is relative paths: `surface.dom.test.ts` resolves every relative specifier
in the module and fails on one that leaves `src/lib/editor`.

**The public barrel is tiptap-free at load time**, fenced by a walk of the static import graph from
`index.ts`; see [details/editor-public-surface.md](details/editor-public-surface.md). Otherwise every
editor page would load the tiptap chunk before its own chrome could paint.

**The kit draws the controls.** Buttons and text fields are `@ja/ui` `<Button>`, `<Input>` and
`<Skeleton>`; the editor's `ed-*` classes on them are layout hooks, and its button reset and input
focus ring skip `.ui-btn` / `.ui-input`. The colour, radius, spacing and layer values behind
`--ed-*` point at kit tokens, so the host imports `@ja/ui/tokens.css`. Surfaces that follow the text
selection (bubbles, panels, table handles, slash popup, tooltip chip) stay the editor's own, because
the kit's `Menu`, `Popover` and `Tooltip` own their trigger and open state.

**No host utility CSS.** Every utility-shaped class (`ed-gap`, `ed-sr-only`, `ed-spin`) is the
module's own, and `components/a11y.dom.test.ts` fails on a class in the markup that no
unconditional module rule defines. Dark mode follows the kit: `data-theme="dark"` on `<html>`, on an
ancestor or on one instance. See [details/editor-styling.md](details/editor-styling.md).

**No baked-in upload endpoint.** Unless the host passes `uploadUrl` or `uploadImage`, the editor
offers no Image control and refuses pasted or dropped images.

## Rules this module holds itself to

Worked arguments for auditing the module are in
[details/editor-audit-lessons.md](details/editor-audit-lessons.md), cited below by number; how to
write fences is in [details/editor-fences.md](details/editor-fences.md).

### Claims

- **A docstring is a CLAIM. If it disagrees with the code, the code is the bug.** A claim that no
  test checks can be wrong unnoticed, including a claim that a fence exists.
- **A claim about a runtime mechanism needs a behaviour to read.** "This cannot drift" holds only for
  a shared definition.
- **A sample is not a bound**: a wall-clock test of a superlinear path is a claim about a curve (§15).
- **A fixture that normalises a distinction tests only what the implementations share** (§16). Ask
  what the production dependency does with a value, not what a stub returns.
- **The axis a surface consumes is the axis it declares**, and no single-file fence sees both
  ([details/editor-keyboard.md](details/editor-keyboard.md)).
- **A fence on a mechanism's SHAPE is not a fence on its EFFECT** (§26).
- **An allowlist is a checklist.** For each audited attribute name the SINK it reaches, and re-gate
  every sink; a gate no `renderHTML` can reach goes on the ingest path (§24, §28, §29).
- **Test the ordering the browser imposes**: a microtask checkpoint runs between two event
  dispatches (§5).

### Duplication

- **A rule stated once and implemented twice drifts**, and a duplicated definition is a shared one
  not yet written.
- **Before unifying a spelling, check the sites agree on a VALUE**: two rect shapes are not one.
- **A `$derived` over state a module does not own stays with the owner.** Extract the logic, not the
  derivation.
- **Pick the verb, not just the helper** (`createRafCoalescer`'s `cancel` against `destroy`).

### Fences and shared predicates

- **A fence's reader and its scope are claims** (§30, §31). Read the construct in every form it
  takes, with a reader that cannot silently match nothing.
- **Enumerated cases miss repeated ones** (§30), and a hand-written list checks only the list: derive
  the set from the thing fenced (§21), and never derive an allowance from a set that overlaps the
  violation.
- **A rule with no observable consequence needs a fence on its shape, or no claim.**
- **A shared predicate that rejects a key constrains every caller's ordering.**
- **A boundary is what the events do, not only the markup**: the editor's own `<form>`s sit inside a
  host's form, so their `submit` must be stopped
  ([details/editor-shell-lifecycle.md](details/editor-shell-lifecycle.md#the-form-boundary)).

### Teardown

- **A LATCH refuses entry points; an EPOCH invalidates a continuation.** They are not substitutes
  (§27).
- **Ask who is waiting on the work, not who called it**: a repaint owed by an async load belongs to
  the load (§25).

### Repairs and degradation

- **Two repairs can look alike, and the simpler one can be wrong**: gating a live region like its
  container's `role` satisfies one a11y rule and breaks the always-mounted one.
- **Every swallowed `catch` names its benign cause.** A failure that is recoverable by design stays
  silent; one that degrades silently for good is logged. `state/defer.ts#reportDegradation` is
  DEV-only, because a hot path fails once per keystroke; a fault whose cause no surface can show
  (chunk load, transfer, a refused stored document) logs once in production
  ([details/editor-shell-lifecycle.md](details/editor-shell-lifecycle.md#the-one-logging-policy)).
- **A finding is refused when the fix would be worse than the defect**, and the accounting goes in
  the docstring.

### Comments

- **A comment states why, and the current rule only.** Not what the code does, and not history.
- **An argument longer than a paragraph is a doc**, and the code keeps a pointer: the same
  explanation in two places drifts.
- **A comment's claim is a claim**, and a fence that reads comments can end up asserting prose.
- **The prose budget is fenced.** `prose-budget.test.ts` holds a ceiling (`BUDGET`: a comment-line
  count and share) over `.ts` and `.svelte`, tests excluded. The ceiling is the measurement: a
  change that removes prose lowers it, and it never rises on its own.

## Layering

| Layer                | Files                                                                                                                                                                                                                                                                                                                                                                           | Role                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Shell                | `Editor.svelte`, `types.ts`, `state/shell.ts`, `state/editor-mount.svelte.ts`, `state/form-value.ts`, `state/more-below.svelte.ts`, `state/mount-props.ts`, `components/LoadStatus.svelte`                                                                                                                                                                                      | DOM bindings, mount lifecycle, template. The shell state factory builds the whole state graph (panel, toolbar, find, bubble, caret tick, tooltip and table grid) and the shared `actions` dispatch surface. The `.ed-scrollmore` hint's measure is `createMoreBelow`.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Wiring               | `mount-editor.ts`, `mount-handle.ts`, `mount-listeners.ts`, the other `mount-*.ts`, `doc-listeners.ts`, `extensions.ts`, `text-styling.ts`                                                                                                                                                                                                                                      | The tiptap instance + global-listener bundles and the client/import/export extension sets, split out of the shell. `mount-editor.ts` owns the deferred dynamic imports; `mount-keyboard`, `mount-pointer`, `mount-paste` and `mount-task-boxes` hold what it wires.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| State                | `state/*.svelte.ts`                                                                                                                                                                                                                                                                                                                                                             | Framework state (runes), testable without a DOM or a Svelte scheduler. See [details/editor-shell.md](details/editor-shell.md). The shared LINK FORM is its own store, `state/link-form.svelte.ts` — the bubble drives its lifecycle and reads it for one thing, and the form's own state (the drafts, the mirror, the epoch) lives there. Its sibling, the image bubble's ALT-TEXT form, is `state/image-alt-form.svelte.ts` for the same reason; it has no draft-target question, because its opener already parked the selection on the image. What the bubble SHOWS (surface, rows, position, copy flash) is `state/bubble-view.svelte.ts`, and `ContextBubble.svelte` only renders it. |
| Viewport tracking    | `state/follow-anchor.ts`, `state/viewport-watch.svelte.ts`, `state/bubble-size.svelte.ts`, `state/follow-size.ts`                                                                                                                                                                                                                                                               | `followAnchor` is the one listener for scroll, resize and the visual viewport, once a frame. `createViewportWatch` is the viewport's size as state, on top of it. `createBubbleSize` is what both kinds of bubble need to stay on screen: the measured size and the horizontal clamp. The vertical rule differs per bubble and stays there.                                                                                                                                                                                                                                                                                                                                                |
| Panel dispatch       | `components/PanelSwitch.svelte`, `panel-focus.ts`                                                                                                                                                                                                                                                                                                                               | The single-slot `MenuId` → panel map (a missing entry is a compile error, not a panel that never opens), plus the editor-access and focus seams.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Components           | `components/*.svelte`                                                                                                                                                                                                                                                                                                                                                           | Views; receive state objects + callbacks as props, own no choreography. `PanelShell` owns focus-on-open behind `focusSelector` + `focusKey`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Shared chrome        | `components/PanelShell.svelte`, `BubbleShell.svelte`, `TableBubble.svelte`, `LiveRegion.svelte`, `StatusAnnouncer.svelte`, `PanelTrigger.svelte`, `TipWrap.svelte`, `IconToggle.svelte`, `TextField.svelte`, `FormShell.svelte`, `BubbleButton.svelte`, `LinkPreviewCard.svelte`, `ImageStatusRow.svelte`                                                                       | The parts both floating surfaces or both form surfaces wrote out themselves. Each carries one policy that must not be re-derived.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Actions              | `actions.ts`, `formats.ts`, `menu-config.ts`, `menu-actions.ts`, `menu-resolve.ts`, `bubble-actions.ts`, `table-handle-actions.ts`                                                                                                                                                                                                                                              | Unified dispatch: `withEditor`, the registry, and `runSettled` — the ONE ladder from "the action was called" to "did it work", shared by the registry and the table band's dispatch, DEV-gated through `reportDegradation`. The `*-actions` modules hold browser-free action resolution.                                                                                                                                                                                                                                                                                                                                                                                                   |
| Menu DOM             | `dom.ts`, `editor-dom.ts`, `selection-commands.ts`, `same-fields.ts`, `fade-on-close.ts`, `panel-focus.ts`, `node-active.ts`, `placement.ts`, `roving.ts`, `tab-exit.ts`, `toolbar-tab-stop.ts`                                                                                                                                                                                 | The ambient-DOM seams (`composedActiveElement`, `eventInsideContainer`, `isDetached`, `clickTransientAnchor`), the floating geometry, and the keyboard wrap/roving maths.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Stored-content audit | `safe-content.ts`, `link-url.ts`, `safe-link.ts`, `safe-nodes.ts`, `paste-guard.ts`, `stored-document.ts`, `load-check.ts`                                                                                                                                                                                                                                                      | The link/image/color/align allowlists, the depth-capped attribute walk, and URL normalization + the href gates. Shared by the importer, an app's save validator and the renderers. See [details/editor-safe-content.md](details/editor-safe-content.md). `stored-document.ts` is what the editor loads, or refuses and holds, by the rules in `load-check.ts`, which `checkStoredContent` shares.                                                                                                                                                                                                                                                                                          |
| Upload and clipboard | `upload.ts`, `upload-picker.ts`, `upload-insert.ts`, `image-alt.ts`, `insert-anchor.ts`, `reseat-caret.ts`, `paste-cleanup.ts`, `clipboard.ts`, `state/upload.svelte.ts`, `state/copy-flash.svelte.ts`                                                                                                                                                                          | The portable upload path (XHR progress, picker lifecycle), where an image lands, the copy helper, and the two stores that own their timers. `uploadRefusalFor` is the ONE MIME/size ceiling, above the transport split.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Tables               | `cell-grid.ts`, `table-handles.ts`, `table-commands.ts`, `table-repair.ts`, `components/TableHandles.svelte`, `components/TableCellHandle.svelte`, `components/TableGrid.svelte`, `state/table-grid.svelte.ts`, `state/table-surface.svelte.ts`, `state/table-band.svelte.ts`, `state/table-cell-handle.svelte.ts`, `state/table-bubble.svelte.ts`, `state/band-drag.svelte.ts` | Logical-column geometry, the row/column handle band, the on-demand merge/split cell handle, the size picker grid, the repair of irregular tables. See [details/editor-tables.md](details/editor-tables.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Code blocks          | `code-block-language.ts`, `markdown-code.ts`, `code-block-highlight.ts`, `code-block-view.svelte.ts`, `components/CodeLanguageMenu.svelte`, `code-grammars.ts`, `code-block-decorations.ts`, `code-languages.ts`                                                                                                                                                                | The shared `language` render-gate, the node view, the language menu, the incremental highlighter, and the grouped language catalog. See [details/editor-code-blocks.md](details/editor-code-blocks.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Markdown text        | `markdown-text.ts`, `markdown-escapes.ts`, `markdown-paste.ts`, `schema-repair.ts`                                                                                                                                                                                                                                                                                              | Escapes and `<br>` so `getMarkdown()` output reads back as the same document. See [details/editor-markdown.md](details/editor-markdown.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Slash commands       | `slash-command.svelte.ts`, `headings.ts`, `components/SlashCommandList.svelte`                                                                                                                                                                                                                                                                                                  | The `/` popup: catalog, diacritic-insensitive filter, and the body-portalled list. See [details/editor-slash-commands.md](details/editor-slash-commands.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Seams                | `find-regex.ts`                                                                                                                                                                                                                                                                                                                                                                 | The place where the STATE layer needs something the TIPTAP layer owns, and cannot import it: a `@tiptap/*` value import would put the tiptap graph in the eager host barrel, and a deep import is the path `index.ts` calls unsupported. The tiptap layer fills the seam from the deferred graph it already loads; the state layer reads it through the seam. `find-regex.ts` is the find bar's regex gate — the extension's own compiler, because the engine that compiles a regex-mode term is RE2JS and not the platform's `RegExp`.                                                                                                                                                    |
| Styles               | `tokens.css`, `editor-chrome.css`, `editor-prose.css`, `editor-floating.css` (the last three via the `editor.css` barrel)                                                                                                                                                                                                                                                       | Tokens first, then chrome → prose → floating. The bare-class-wins-by-order rules in each module assume that order. The floating module is ONE CASCADE in five files — `editor-floating.css` is the barrel, and its five parts are imported in order, which a CSS-native `@import` inlines, so the emitted order is the order written. See [details/editor-styling.md](details/editor-styling.md).                                                                                                                                                                                                                                                                                          |
| Server               | `server/to-json.ts`, `server/word/*`                                                                                                                                                                                                                                                                                                                                            | Markdown/JSON normalization for imports, and the `.docx` import/export pair. No barrel by intent. See [details/editor-docx.md](details/editor-docx.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

`Editor.svelte` keeps two reactive contracts on top of the mount contract: `uploadUrl` /
`uploadImage` are reactive (every surface, the slash palette included, uploads through the
component's `doUpload`, so a changed prop takes effect without remounting), and
`Editor.svelte` reads its props from one `const props: EditorProps = $props()`.

Every store the shell owns — `panel`, `toolbar`, `find`, `bubble`, `caretTick`, `tooltip`,
`tableGrid`, and the band's live-message channel — has a `destroy()`, and the shell calls all of them from one fan-out so Editor
teardown is a single call. Upload state is the exception: it is
owned by the component (which creates it with the live `doUpload` closure) and destroyed
there, so swapping `uploadUrl` never recreates shell state. `bubble.destroy()` ends with `close()`, so teardown cannot leave
the bubble, its anchor DOM node, or the form flags live on a store whose handlers stay
reachable.

## Deep dives

| File                                                                                 | Covers                                                                                        |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| [details/editor-shell.md](details/editor-shell.md)                                   | The panel slot and its hooks, subordination, write protection, the palette vocabulary.        |
| [details/editor-shell-lifecycle.md](details/editor-shell-lifecycle.md)               | Teardown, `$state` against `$state.raw`, module scope, the form boundary, the logging policy. |
| [details/editor-public-surface.md](details/editor-public-surface.md)                 | The import surfaces, the barrel, props, wording, actions and `withEditor`.                    |
| [details/editor-host-contracts.md](details/editor-host-contracts.md)                 | Focus, mode changes, `onchange` and `setValue`, errors.                                       |
| [details/editor-focus.md](details/editor-focus.md)                                   | The editor-access seam and the focus policies.                                                |
| [details/editor-dom-seams.md](details/editor-dom-seams.md)                           | Shadow roots, the visual viewport, transient nodes.                                           |
| [details/editor-performance.md](details/editor-performance.md)                       | The per-keystroke and per-frame reads.                                                        |
| [details/editor-bubbles.md](details/editor-bubbles.md)                               | Bubble targets, the selection block, the link forms.                                          |
| [details/editor-bubbles-hover.md](details/editor-bubbles-hover.md)                   | The hover tracker and tooltips.                                                               |
| [details/editor-bubbles-actions.md](details/editor-bubbles-actions.md)               | `link.href`, the action predicates, copy flash, caret tick.                                   |
| [details/editor-context-menus.md](details/editor-context-menus.md)                   | The menu config, the action registry, dispatch.                                               |
| [details/editor-context-menus-triggers.md](details/editor-context-menus-triggers.md) | Trigger mechanics and the renderer.                                                           |
| [details/editor-slash-commands.md](details/editor-slash-commands.md)                 | The `/` popup: catalog, filter, keyboard, list.                                               |
| [details/editor-find-replace.md](details/editor-find-replace.md)                     | The find store, refusals, teardown latch, counters.                                           |
| [details/editor-keyboard.md](details/editor-keyboard.md)                             | Roving, Tab and Escape.                                                                       |
| [details/editor-keyboard-shortcuts.md](details/editor-keyboard-shortcuts.md)         | Shared key predicates, the typing guard, advertised shortcuts.                                |
| [details/editor-accessibility.md](details/editor-accessibility.md)                   | Roles and wiring.                                                                             |
| [details/editor-announcements.md](details/editor-announcements.md)                   | Live regions.                                                                                 |
| [details/editor-names-and-tips.md](details/editor-names-and-tips.md)                 | Accessible names, tooltips and `TipWrap`.                                                     |
| [details/editor-tables.md](details/editor-tables.md)                                 | The table band and geometry.                                                                  |
| [details/editor-tables-handles.md](details/editor-tables-handles.md)                 | The row, column and cell handles.                                                             |
| [details/editor-tables-moving.md](details/editor-tables-moving.md)                   | Moving rows and columns.                                                                      |
| [details/editor-tables-size-grid.md](details/editor-tables-size-grid.md)             | The table size picker.                                                                        |
| [details/editor-placement.md](details/editor-placement.md)                           | The shared placement maths and the viewport.                                                  |
| [details/editor-content-height.md](details/editor-content-height.md)                 | The sticky toolbar, the scroll clamp, the "More below" hint.                                  |
| [details/editor-styling.md](details/editor-styling.md)                               | The cascade, scoping, box sizing, tokens.                                                     |
| [details/editor-styling-values.md](details/editor-styling-values.md)                 | Viewport clamps, colour, `var()` fallbacks.                                                   |
| [details/editor-styling-chrome.md](details/editor-styling-chrome.md)                 | Per-stylesheet scopes, popover names, print, focus ring.                                      |
| [details/editor-styling-motion.md](details/editor-styling-motion.md)                 | Forced colors, reduced motion, media-query fences.                                            |
| [details/editor-urls-and-content.md](details/editor-urls-and-content.md)             | `normalizeUrl` and the href gates.                                                            |
| [details/editor-safe-content.md](details/editor-safe-content.md)                     | The attribute audit and render-time re-gates.                                                 |
| [details/editor-stored-documents.md](details/editor-stored-documents.md)             | Table spans, refused documents, pasted slices.                                                |
| [details/editor-content-walkers.md](details/editor-content-walkers.md)               | Shape checks and the depth cap.                                                               |
| [details/editor-markdown.md](details/editor-markdown.md)                             | What survives a Markdown round trip.                                                          |
| [details/editor-docx.md](details/editor-docx.md)                                     | `server/to-json.ts` and the `.docx` pair.                                                     |
| [details/editor-code-blocks.md](details/editor-code-blocks.md)                       | The `language` gate, node view, grammars.                                                     |
| [details/editor-upload.md](details/editor-upload.md)                                 | The upload attempt and the picker.                                                            |
| [details/editor-upload-status.md](details/editor-upload-status.md)                   | The status row.                                                                               |
| [details/editor-upload-transport.md](details/editor-upload-transport.md)             | The transport.                                                                                |
| [details/editor-clipboard.md](details/editor-clipboard.md)                           | Copy and download.                                                                            |
| [details/editor-testing.md](details/editor-testing.md)                               | Test conventions and coverage.                                                                |
| [details/editor-fences.md](details/editor-fences.md)                                 | Tests that read source and CSS.                                                               |
| [details/editor-audit-lessons.md](details/editor-audit-lessons.md)                   | Numbered lessons on testing and auditing.                                                     |
