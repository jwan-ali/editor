# Design decisions

What was decided for `@ja/editor`, why, and what would reopen it. None of it is permanent: to
change a decision, edit its entry here in the same change as the code. How the editor works is in
[editor.md](editor.md); this file does not repeat it.

## Decisions

### Controls and tooling come from `@ja/ui`

Buttons, inputs, tokens, test setup and formatting match the kit, so apps get one look and we keep
one way of working.

- **The kit lacks something the editor needs:** add it to `ja-ui`, not a workaround here.
- **A kit component would cost the editor behaviour:** keep the editor's own.

### Dropdowns, tooltips and selection surfaces are the editor's own

The kit's `Menu` and `Popover` own their trigger and open state and move focus when they open,
which loses the text selection. Tooltips share one overlay, styled with the kit's tooltip tokens.
The bubbles, table handles and slash menu follow the selection, which no kit component does.

_Reopen if_ the kit gets a menu that leaves focus alone and can be opened from outside.

### The toolbar is one Tab stop

Arrows move inside it, as the ARIA toolbar pattern has it, so the text is one Tab away instead of
behind every button. A sighted keyboard user who does not try the arrows will not find the other
buttons by Tab.

_Reopen if_ users report that.

### Tab indents and moves between cells; Escape first leaves

A code block keeps Tab for indentation and a table for its cells. Escape, then Tab, moves focus
out, as in CodeMirror. Giving Tab back to the browser would be simpler, but loses both.

The way out is written at the bottom of the editor once a Tab has been kept, not all the time.

_Reopen if_ people who use Tab to indent find the hint in the way.

### `@ja/ui` is a peer dependency

An app then has one copy of the kit and its styles. The cost is that an app may have to update the
kit and the editor together.

### Apps extend the editor through props

`actions`, `slashCommands`, `menus` and `uploadImage` cover what apps have needed. There is no prop
for Tiptap extensions: it would make Tiptap's API part of ours, and content from an unknown
extension could not be checked, imported or exported.

_Reopen if_ an app needs a new kind of content, not just a new command. See
[details/editor-public-surface.md](details/editor-public-surface.md).

### Word import and export stay separate

They have their own entry point, `@ja/editor/server/word/*`, and optional peer dependencies, so an
app that does not use them installs nothing for them.

### Code may break, stored documents may not

An app can adjust its code when it updates, so breaking changes need no compatibility layer, only
an entry in [CHANGELOG.md](../CHANGELOG.md). Saved content cannot adjust itself: a change that
makes the editor refuse or alter a document it could load before is decided case by case, first.

## Not now

Considered and left out until an app needs it:

- **Custom actions in the table row and column popups.** `actions` covers the text, link and image
  menus.
- **Hiding, replacing or reordering the built-in slash commands.** `slashCommands` only adds.
- **Exporting the editor's parts** (its stores, menus and geometry), so an app could build its own
  shell. Every name would become public API.
- **More code block languages.**
