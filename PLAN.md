# Plan: `@ja/editor`

A standalone Svelte 5 rich-text editor package in this folder, built like `@ja/ui`, using it
as its component library, and seeded from `weblars/src/lib/editor`.

Status (2026-12-22): **done apart from the open items below; nothing is committed.** Written
2026-12-21 against weblars `167ae777` (clean tree).

## Where it stands

`pnpm check` has 0 errors (with `noUncheckedIndexedAccess` on), `pnpm test` passes 1,969 tests,
`pnpm package` passes `publint` and `vp fmt --check` is clean.

| Phase                       | Outcome                                                                            |
| --------------------------- | ---------------------------------------------------------------------------------- |
| 1-3 Scaffold, move, package | Done. History kept with `git subtree split`.                                       |
| 4 Kit tokens                | Done.                                                                              |
| 5 Kit integration           | Checked. Escape is open, see below.                                                |
| 6 Kit components            | Buttons, inputs and the loading skeleton are the kit's. The rest stays, see below. |
| Tooling                     | happy-dom for `*.dom.test.ts`, `vp fmt`, strict indexing.                          |

### Kept as the editor's own

- **Toolbar dropdowns:** the kit's `Menu` and `Popover` own their trigger and open state and move
  focus on open, which would lose the text selection.
- **Tooltips:** the editor shares one overlay. It is styled with the kit's tooltip tokens.
- **Surfaces that follow the selection:** as planned under phase 6.

### Test caveats

- Six suites still run under jsdom because they fail under happy-dom: `TableHandles`,
  `table-handles`, `menu-dom`, `hover`, `mount-editor` and `doc-listeners`.
- happy-dom is further from a browser than jsdom, so a passing "this is absent" assertion is
  weaker evidence there.

### Escape in a kit `Dialog` or `Drawer`

Fixed with `claimEscape`, added to `ja-ui` on 2026-12-22 (unreleased there). Each press closes one
thing, and an idle press closes the host. Checked in Chromium. See
`docs/details/editor-keyboard.md`.

## Starting point

|          |                                                                                       |
| -------- | ------------------------------------------------------------------------------------- |
| Source   | `weblars/src/lib/editor`, tiptap 3.30.1                                               |
| Size     | ~34k lines TS/Svelte, ~4k CSS, ~46k tests                                             |
| Tests    | 85 files, 1,964 tests, all passing in weblars (~280 s)                                |
| Docs     | `docs/editor.md` + 21 `docs/details/editor-*.md`                                      |
| Coupling | No `$lib`/`$app`/`$env` in shipped code; one test imports three `$lib/server` helpers |

## Principle

**Move first, change second.** Get the editor building and passing unchanged in its new home,
then adopt the kit in small steps. A failure then points at either the move or the restyle.

## Shape

```
editor/
  src/lib/editor/     the editor, same path as in weblars (tests read it by that path)
  src/lib/index.ts    package entry
  src/routes/         showcase / playground (not published)
  docs/               editor docs, moved with the code
```

Same toolchain as `ja-ui`: SvelteKit, vite-plus, pnpm, `svelte-package` + `publint`.
`@ja/ui` is linked with a `pnpm-workspace.yaml` override (`link:../ja-ui`), as in `ja-frontend`.
It is a peer dependency, so an app has one copy.

Public entries, derived from what weblars imports today:

| Export                       | Contents                                                                         |
| ---------------------------- | -------------------------------------------------------------------------------- |
| `@ja/editor`                 | `Editor`, `EditorFns`, `HostProps`, `EditorLabels`, menus, constants             |
| `@ja/editor/pure`            | tiptap-free helpers                                                              |
| `@ja/editor/content`         | import/export extension sets, stored-content checks (server-safe, new)           |
| `@ja/editor/server/markdown` | Markdown to JSON                                                                 |
| `@ja/editor/server/word`     | `.docx` import and export (`jszip`, `mammoth`, `html-to-docx` as optional peers) |

`internals` stays unexported until a consumer needs it.

## Phases

Each ends with `pnpm check` (0 errors), `pnpm test` and `pnpm package` passing.

### 1. Scaffold

`git init`, package/vite/ts config adapted from `ja-ui`, `CLAUDE.md`, empty showcase.

### 2. Move, unchanged

- Bring the code over with its history (`git subtree split` in a throwaway clone of weblars).
- Copy the editor docs.
- Give the Word-import test local copies of `sniffImage`, `htmlToMarkdown`, `decodeEntities`.
- Keep jsdom for these tests. `ja-ui` uses happy-dom; do not change both things at once.
- Leave `noUncheckedIndexedAccess` off (weblars does not use it); turn it on later, separately.
- Add a playground page with an in-memory `uploadImage`.

Done when the 1,964 tests pass (any that had to change are listed with the reason) and the
editor works in a real browser. Main risk: weblars is on Vite 8 / Vitest 4, `ja-ui` on
vite-plus / Vitest 5.

### 3. Make it a package

- Export map above; tests and fixtures excluded from `dist`.
- Remove `DEFAULT_WEBLARS_UPLOAD_URL`.
- Dark mode: add the kit's `[data-theme="dark"]` trigger.
- Let the portability test allow `@ja/ui`.

### 4. Adopt the kit's tokens

- Keep the `--ed-*` names as the editor's override layer; point their values at kit tokens
  (`--ed-popover-bg: var(--bg-popover)` and so on). The duplicate dark blocks can then go.
- Derive `--ed-z-*` from `--z-*`. Today the slash popup is at 50 and the kit's modal at 1050,
  so inside a kit `Dialog` the popup would open behind it.
- Update the two tests that read literal values from `tokens.css` (contrast, fallbacks).

This gives most of the visual consistency without touching behaviour.

### 5. Kit integration check

Put the editor inside `Dialog` and `Drawer`, then check Escape, Tab, z-order and focus return.
The kit closes a dialog on any Escape that reaches `document`, so an editor popup that only
calls `preventDefault` (the slash popup is the likely case) may close the whole dialog.
Untested. A fix may need a small public Escape-layer hook in `ja-ui`.

### 6. Swap in kit components, one surface per commit

| Order | Editor surface                      | Kit component                     | Risk                                              |
| ----- | ----------------------------------- | --------------------------------- | ------------------------------------------------- |
| 1     | Loading skeleton, upload status row | `Skeleton`, `Spinner`, `Progress` | low                                               |
| 2     | Link and image forms                | `Field`, `Input`, `Button`        | low to medium: nested-form and Escape rules       |
| 3     | Find/replace bar                    | `Input`, `Button`, `ToggleGroup`  | medium                                            |
| 4     | Toolbar buttons and icons           | `Button`, `ICON`                  | medium: roving focus, must not lose the selection |
| 5     | Tooltips                            | `Tooltip`                         | medium: editor uses one shared overlay            |
| 6     | Toolbar dropdowns                   | `Menu`, `Popover`                 | high: `Popover` takes focus on open               |

**Stay custom:** selection/link/image bubbles, table handles and size grid, slash popup,
placement and roving logic. They follow the text selection; the kit has nothing equivalent.
If a swap needs a kit feature, add it to `ja-ui` rather than working around it. If a swap
costs behaviour, keep the editor's version.

Each swap will break some of the editor's source-reading tests (class names, markup). Update
them deliberately in the same commit; do not delete them wholesale.

## Decisions (2026-12-21)

- weblars does not consume this package for now and is not changed. There is no phase 7.
- Everything here matches `ja-ui`: tooling, conventions, tokens, components. That means all six
  swap steps of phase 6, `ja-ui`'s test setup, formatting and strictness once the move is green,
  and no weblars-specific leftovers (`.dark` trigger, `DEFAULT_WEBLARS_UPLOAD_URL`).
- Word import/export stays, behind `server/word` with optional peers.
- Package name `@ja/editor`.
