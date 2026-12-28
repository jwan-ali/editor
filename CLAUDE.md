# CLAUDE.md

Routing manifest for the `@ja/editor` repo: a tiptap rich-text editor published as a Svelte 5
package, built on the `@ja/ui` kit (`../ja-ui`), with a playground.

## How to work with me

- When I ask a question or point out a problem, answer it and explain. Do not implement changes until I ask for the change.
- Before making changes, present _what_ you intend to do and wait for my approval.
- Push back on suboptimal requests. If what I'm asking for isn't the best approach, explain why it isn't and present the better option(s) to choose from with a clear reason and recommendation.

## Layout

```
src/lib/index.ts         package entry (re-exports the editor barrel)
src/lib/editor/          the editor: components/, state/, server/, styles, tests beside the code
src/lib/editor/testing/  test-only helpers (not published)
src/routes/              playground (not published)
typecheck/               an app's view of dist/, type-checked by `pnpm package`
docs/editor.md           start here; deep dives in docs/details/
```

## Commands

```bash
pnpm dev        # playground, port 5002
pnpm check      # svelte-kit sync && svelte-check: AUTHORITATIVE, 0 errors
pnpm test       # vitest: "server" + "dom" (happy-dom) projects
pnpm package    # svelte-package -> dist/ + publint + consumer type check
pnpm exec vp fmt .   # oxfmt defaults, as in ja-ui; .svelte files are not covered
```

`@ja/ui` is linked with a `pnpm-workspace.yaml` override (`link:../ja-ui`) and read from its
`dist/`: run `pnpm package` in `../ja-ui` after changing the kit.

## Documentation map

| Topic          | File                                                                 | Summary                                             |
| -------------- | -------------------------------------------------------------------- | --------------------------------------------------- |
| Consumer guide | [README.md](./README.md)                                             | Install, use, entry points, theming                 |
| Editor         | [docs/editor.md](./docs/editor.md)                                   | Contracts, layering, rules, links to the deep dives |
| Design         | [docs/design.md](./docs/design.md)                                   | What was decided, why, and what is left out for now |
| Markdown       | [docs/details/editor-markdown.md](./docs/details/editor-markdown.md) | What survives a round trip, escapes, server import  |
| Changelog      | [CHANGELOG.md](./CHANGELOG.md)                                       | What an app must know before upgrading              |

## Non-negotiables

- **The editor imports nothing from `$lib/*`, `$app/*` or `$env/*`.** Seams are props.
- **Controls come from `@ja/ui`** where the kit has one; values come from its tokens. Surfaces
  that follow the text selection stay the editor's own.
- **The public API is `package.json#exports`.** Changing it is a breaking change.
- **Breaking changes are allowed.** Don't avoid them or add compatibility shims. This covers
  exports, props and callbacks, `--ed-*` properties and peer dependency ranges. Report each one in
  your response and list it in CHANGELOG.md under "Breaking" with the replacement. The consuming
  app adjusts when updating.
- **Stored documents are the exception.** If a change would make the editor refuse or alter a JSON
  document it could load before, say so before implementing it and let me decide.
- **No hand-picked `z-index`:** the `--ed-z-*` ladder derives from the kit's `--z-*`.
- Many tests read source and CSS. Change one deliberately, and never delete it just to pass.

## MANDATORY MAINTENANCE RULE

> If any code change affects a pattern, rule, or architecture described in the docs, you MUST update the corresponding doc immediately. If a doc is added or moved, `CLAUDE.md` must be updated to reflect the new routing. When you make such an update, explicitly state which doc(s) you updated (or explain why none needed updating) in your response.

Also: record every export change in CHANGELOG.md; refrain from committing changes.
