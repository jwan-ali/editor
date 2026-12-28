# Editor slash commands

The `/` popup: `slash-command.svelte.ts` (the tiptap extension, the catalog, the
filter and the keyboard contract) and `components/SlashCommandList.svelte` (the list the
popup mounts). There is no other deep dive for this surface, so the rules below
are stated once here and the source comments point at this file.

The extension is a `@tiptap/suggestion` utility. The popup itself is a Svelte
component mounted imperatively with `mount()`, so the extension file is a
`.svelte.ts` on purpose — a plain `.ts` file does not get the runes transform.

## The trigger, and where it may appear

```ts
Suggestion<SlashCommandItem>({
  editor: this.editor,
  pluginKey: slashCommandKey,
  char: "/",
  startOfLine: true,
  allowSpaces: true,
  // …
});
```

- **`char: '/'`** is the trigger character, and it is a property of the
  extension rather than of the editor's keymap.
- **`startOfLine: true`** scopes the trigger to the START of a LINE. The
  plugin matches the trigger with a multiline `^/` against the text node before
  the cursor, so a `/` typed mid-sentence is ordinary text and opens nothing,
  while the same keystroke at the start of a line does. The scoping is a
  property of the DOCUMENT the user is typing in, not of the keymap.
- **`allowSpaces: true`** lets the QUERY contain spaces: the match runs to the
  end of the line (or to the next whitespace-then-slash), so `bullet list`
  filters the same way `bullet` does. It is also why the filter's whitespace
  normalisation (below) is load-bearing rather than cosmetic.

## The catalog, and how a host extends it

`slashCommands` is the shipped catalog: thirteen rows, each with a `title`, a
`description`, optional `keywords`, an optional lucide `icon`, and a `command`
receiving `{ editor, range }`.

**An app adds commands through the `slashCommands` prop,** an array of
`SlashCommandAction` (`id`, `label`, `run`, and optional `description`, `keywords`
and `icon`). `createClientExtensions` hands the extension a getter, so nothing is
shared between editors and a new array shows on the next keystroke.
`hostCommandRows` turns them into catalog rows after the built-in ones:

- **An unusable or repeated entry is dropped with a warning.** A plain-JS host can
  pass anything, and one bad `keywords` would otherwise throw in the filter and
  empty the menu.
- **The rows carry no `id`,** so an app's `ed.image` cannot become the Image row
  (see below).
- **The query is deleted before `run`,** through the block commands' own helper.
  `runSettled` contains a throw or a rejection, and a failure is announced in the
  panel's live region: the menu is gone by then. `run` gets the editor's abort
  `signal` ([editor-context-menus.md](editor-context-menus.md#a-hosts-own-actions)),
  and an aborted run announces nothing.
- **The list is rebuilt only for a new array,** because rows are keyed by identity
  and the filter's cache by the list's. It is held per editor, not per array: two
  editors may share one array, and each row reports its failure to its own editor.
- **The Image row is left out while there is no uploader** (`canUploadImage`, read with the
  commands), and comes back when `uploadImage` or `uploadUrl` is set.
- **A row without an icon keeps the icon's place, and one without a description
  renders no description span** and no `aria-describedby`.

**A host composing its own extension set replaces the whole list through
`addOptions`' `commands`,** and the shipped catalog is only the default. Two facts
make that extension point awkward enough to be worth stating:

- **`internals.ts` re-exports `slashCommands`,** so a host can also push onto
  the exported array itself. Nothing type-checks either input: `addOptions`
  takes any list.
- **The catalog is an EXTENSION point, so the resolver has to be defensive.**
  `filterCommands` de-duplicates repeated OBJECTS and the Image row is matched
  by a string `id` rather than by identity or title — see the two sections
  below.

**The `id` field is a STRING, and that is the whole point.** The popup state is
a `$state` object, so `state.items[i]` is a Proxy wrapping the catalog entry and
is never `===` the raw object the host handed in. `isImageUploadingRow`
therefore matches on `id === 'ed.image'`, a primitive read off the proxied item,
which the proxy leaves untouched.

**That is a fact about a proxy against its TARGET, and it says nothing about the
`{#each}` key.** Svelte caches one proxy per target, so two reads of the same
entry are `===` to each other — which is why keying rows `(item)` is stable
across keystrokes and was never the defect. Only one catalog entry carries an
`id`, so a key of `item.id ?? item.title` would put two host commands with the
same label on ONE key and throw `each_key_duplicate`, unmounting the popup.

Matching on TITLE instead would break a host command that happens to be called
"Image": the catalog is an extension point, so two rows could share a title and
the second one would go dead during an unrelated upload. The `id` the host opts
into fixes that without reintroducing the collision.

## The filter

`filterCommands(items, query)` is called on every keystroke of the query, so
its cost is on the palette's hot path.

**Queries normalise before they match.** `normalizeFilterQuery` lowercases,
collapses whitespace runs, and strips diacritics (`normalize('NFD')` then a
combining-mark range). So `cafe` matches `Café`, and a pasted query with
several spaces between words still filters. `normalize('NFD')` can throw on
exotic lone surrogates in older webviews, so the raw lowercased query is the
fallback rather than a broken palette.

**Matches are RANKED best-first, and the ranking is three tiers:**

| Score | Match                                           |
| ----- | ----------------------------------------------- |
| 3     | the normalised title STARTS WITH the query      |
| 2     | the normalised title CONTAINS the query         |
| 1     | the description or a keyword CONTAINS the query |

Equal scores keep catalog order, which the sort's stability (guaranteed since
ES2019) provides. A blank query returns the catalog in its own order.

**There is no result cap.** The catalog is ~13 rows and the popup scrolls;
truncating would hide commands with no scroll affordance.

**The normalisation is cached against the ORIGINAL array identity.** `catalogCache`
is a `WeakMap` keyed on the array, so a discarded catalog is collectable, and
two editors on a page with different catalogs cannot read each other's entry.
The cached value is both the normalised index and the de-duplicated row list,
because both are functions of the original array alone.

**An item the cache has not seen falls back to computing ALL THREE of its
fields,** through `normalizedItem`. A fallback that normalised only the title
would match a fresh entry on its title and not at all on its description or
keywords — and the cache is a `WeakMap` keyed on the ARRAY, so a host that
pushes onto the array after the first keystroke leaves the new entry uncached
for the rest of the popup's life.

**The de-duplication runs at the RESOLVER, not in the template.** A keyed
`{#each}` throws `each_key_duplicate` in production as well as in dev when two
rows carry the same key, and the template keys rows by object identity. So:

- **An exact repeat of one OBJECT is collapsed** — rendering it twice is
  indistinguishable from rendering it once, and it is the shape that throws.
- **Two DISTINCT objects sharing a title are both kept** — they are two
  commands a host chose to offer, and identity keys them apart.

The fix belongs at the resolver rather than next to the assertion that broke:
the resolver is the one place that knows a repeated object is ONE command
rather than two. (See
[editor-audit-lessons.md](editor-audit-lessons.md) §23 for the three other
resolvers that learned the same lesson.)

## The body-portalled list

The popup does not render inside the editor. `slashMountRoot` resolves the
mount point through `menu-dom.ts`'s `editorMount` (shadow-root-safe) with
`lastResortMount` as the SSR fallback, and the popup is mounted into a wrapper
the extension creates:

```ts
const el = document.createElement("div");
el.className = "sc-portal";
el.style.zIndex = SLASH_POPUP_Z_INDEX;
```

**The class is what puts the popup INSIDE the `tokens.css` custom-property
scope.** The z-index is a `var(--ed-z-slash)`, and the token is declared on
`.tiptap-wrap, .sc-portal, .sc-pop, .code-lang-menu` — an unclassed wrapper was
the popup's PARENT of `.sc-pop`, so the `var()` never resolved and every host's
own `--ed-z-slash` was silently ignored. A class beats an inline fallback here
because the z-index stays inline: the wrapper is created before the Svelte
component's scoped CSS is attached to the document.

**Focus moving elsewhere closes the popup.** It sits on `body` above modals, so a dialog
opening over the editor would have it painted on top. The extension's `onBlur` exits the
suggestion when `relatedTarget` names something outside the popup. A blur with no
`relatedTarget` (the window losing focus, a press on nothing) leaves it open.

**The mount is DEFERRED until the item list has settled.** `@tiptap/suggestion`
builds every props object with `items: initialItems ?? []`, and `minQueryLength`
defaults to 0, so the lifecycle for one keystroke is an `onStart` — or an
`onUpdate` on every keystroke after it — with `items: [], loading: true`, and
then, after the plugin's `await items(...)` (which defers even a SYNCHRONOUS
items function by a microtask), `onUpdate(items: real, loading: false)`.

Mounting on the first call painted `.sc-empty` ("No matching commands — press
Esc to dismiss") for a palette with thirteen matches, and fed that same false
sentence to the always-mounted `aria-atomic` region, which then announced the
real count a moment later: two announcements per keystroke, the first one
wrong. The empty frame reaches the DOM rather than being coalesced away,
because Svelte flushes on a real `queueMicrotask` and the suggestion
continuation's microtask is queued after that flush.

**Gating on `loading` is the EXACT question rather than a heuristic:** `!loading`
is true exactly when the item list is settled, including the genuinely-empty
result (a query matching nothing, or an `items` function that threw) — where
`.sc-empty` is the CORRECT thing to paint. A delay or a microtask hop would be
a second answer to a question the plugin already answers. The mount lives in
one function called from both hooks, so "both call sites are gated" is a fact
about the file rather than two guards that can drift. See
[editor-accessibility.md](editor-accessibility.md) §"The always-mounted live
region".

**Once mounted, a loading call writes nothing.** `onUpdate` keeps the settled list until the new
one arrives. Writing the empty one announced "No matching commands" before every result.

**`props` is read at CALL time, so the deferred mount floats against the settled
props.** `createMount` closes over `getReferenceRect`, and every props object the
plugin builds carries a fresh one — so a mount that captured the props object
from the first (empty) call would float against a stale rect.

**The scroll-into-view effect tracks the element, and the element is `$state`.**
The list lives in an `{:else}` branch, so it MOUNTS and UNMOUNTS while the effect
is alive, and a plain `let` binding cannot tell an effect that either happened —
the effect would scroll a detached node on the way out and skip the freshly
mounted one on the way in. It used to read `state.items` as a stand-in for "the
node mounted", which is a guess about render order; the binding is `$state` (the
same shape as `Editor.svelte`'s `bind:this` fields) so the transition is the
element's own signal. The component's prop is therefore named `popup`, not
`state`: a prop called `state` makes `$state` in that file parse as the legacy
store subscription on it, which `svelte-check` rejects.

## The keyboard contract

The popup's `onKeyDown` owns these keys; anything it does not claim falls
through to the editor.

| Key                        | Answer                                                 |
| -------------------------- | ------------------------------------------------------ |
| `Escape`                   | dismisses the popup (`exitSuggestion`)                 |
| `Tab` (unmodified)         | selects the active row                                 |
| `Tab` (Shift, or modified) | dismisses, leaving focus movement to the browser       |
| `Enter` (unmodified)       | selects the active row                                 |
| `Enter` (Shift)            | falls through — a soft line break is not a selection   |
| `ArrowDown` / `ArrowUp`    | moves the selection, skipping an unavailable row       |
| `Home` / `End`             | moves the selection to the first / last selectable row |

**Modified keys belong to the browser or the OS.** `isRovingNavKey` is the
shared modifier exemption from `roving.ts`: `Shift+Arrow` extends a text
selection, `Ctrl+Arrow` moves by word, `Alt+Arrow` by line. The module-wide
rule is that a modified navigation key is not one the module owns, and the
shared predicate is what keeps the slash palette from drifting from the
toolbar's, the table grid's, or a future panel's.

**`Enter` is handled BEFORE the roving gate.** `isRovingNavKey` is `Home` /
`End` / `Arrow*` with no modifier, so an Enter that reached that guard
returned false and the select arm was unreachable — the palette closed and
ProseMirror's `baseKeymap` split the block instead. `@tiptap/suggestion` has no
Enter fallback (it forwards every non-Escape key and does nothing with a
`false`), so nothing else ran the command. Order is the whole fix; the key set
is unchanged.

**Escape is explicit.** The suggestion plugin leaves Escape to the renderer —
without an explicit dismiss the palette stays open while the editor's own
Escape handler closes bubbles and panels.

## The unavailable row

The Image command only calls the handler the host registered (`slash-handlers.ts`); the upload
itself is [editor-upload.md](editor-upload.md)'s.

The Image row is the one row that can be unavailable: while a pick and upload
are in flight, `state.uploading` is true and the row must not be run.

**`isImageUploadingRow` is the single guard,** used by every keyboard path in
the extension and by the list component. Re-deriving it in the list matched
the human-facing catalog LABEL, so relabelling that one command would silently
drop the whole upload lock: the spinner reverts, `aria-disabled` disappears,
and hover lands the selection on a row whose click is a no-op.

**The keyboard SKIPS the unavailable row** rather than landing on it. The
`setSelectedIndex` call is inside `stepSelectable`'s loop, not after it: a loop
that sets unconditionally parks the highlight on whatever index the last
iteration landed on — which, when EVERY row is unavailable, is an uploading
row that `Enter`/`Tab` then refuse.

**`Tab` and `Enter` DISMISS rather than consume when the active row is
unavailable.** `firstSelectable`/`lastSelectable` answer `0`/`length - 1` when
every row is uploading, so `selectedIndex` rests on a row the rule refuses to
run. Consuming the key there is worse than the arrow case: `Tab` is what MOVES
FOCUS, so `preventDefault` with no selection trapped the keyboard in the
palette. Enter has the same shape — `@tiptap/suggestion` forwards it and
ignores a `false`, so returning true without selecting is a silent no-op.

**It is ONE rule, so it is written once.** Both committing keys run the same
`commitSelection` body; the two arms differ only in their key test, which is
real (`Shift+Tab` is the browser's reverse tab-out, `Shift+Enter` a soft line
break). Two byte-identical bodies are two places for the rule to change, and
the source fence in `slash-command.dom.test.ts` now asserts the delegation as well
as the body — an arm that re-spelled it fails there.

**Two upload states coexist on purpose.** `upload-lock`'s `isUploadInFlight` is
the source of truth and spans popup open/close, because the upload outlives the
popup: pick → select → popup closes → upload lands. `state.uploading` is only
the while-open mirror, seeded from the lock in `onStart` so a reopen mid-upload
shows the spinner rather than a live Image row that would hit the single-flight
guard.

## The block commands

Every non-toggling block command shares one shape, in `runBlockCommand`: delete
the `/query` text, and only run the block command if that actually happened.

**The guard is load-bearing.** A stale range means the document moved under the
popup, and running the block command anyway edits whatever text now occupies
those coordinates. `ensureHeading` and `ensureToggle` encapsulate the same
rule for the two other shapes.

**A toggle is not an insert.** `ensureToggle` reads the current state first:
if the node is already active it deletes the query and stops, so re-invoking the
same slash item never REMOVES the block the user just inserted.

**The `try`/`catch` is part of the same unit.** "the command threw because the
doc is stale" and "the query delete failed because the doc is stale" are one
recoverable condition, and the popup is already closing by then, so there is
nowhere to report either.
