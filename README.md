# @ja/editor

A tiptap rich-text editor for Svelte 5, built on the `@ja/ui` kit.

## Use it

```bash
# today: the app's pnpm-workspace.yaml `overrides` maps "@ja/editor" and "@ja/ui" to
#        link:../editor and link:../ja-ui (run `pnpm package` in both first)
```

```svelte
<script lang="ts">
  import "@ja/ui/tokens.css"; // once, in the root layout
  import { Editor } from "@ja/editor";
</script>

<Editor initialValue={json} {uploadImage} ariaLabel="Document" onUpdate={(markdown) => save(markdown)} />
```

Peer dependencies: `svelte` ^5, `@lucide/svelte` ^1, `@ja/ui` (one that exports `claimEscape` and
whose `Progress` takes `ariaLabel`). The editor renders in the
browser. Images need `uploadImage` or `uploadUrl`; no endpoint is built in.

## Entry points

| Import                          | Contents                                                |
| ------------------------------- | ------------------------------------------------------- |
| `@ja/editor`                    | `Editor`, its prop and function types, menus, constants |
| `@ja/editor/pure`               | Helpers that do not load tiptap                         |
| `@ja/editor/content`            | Import/export extension sets and stored-content checks  |
| `@ja/editor/server/markdown`    | Markdown to JSON                                        |
| `@ja/editor/server/word/import` | `.docx` import (needs `jszip`, `mammoth`)               |
| `@ja/editor/server/word/export` | `.docx` export (needs `jszip`, `html-to-docx`)          |

## Theming

The editor follows the kit: `data-theme="dark"` on `<html>`, on an ancestor or on one
instance. Override `--ed-*` custom properties to change the editor alone, or kit tokens to
change both.

## Develop

`pnpm dev` (playground, port 5002), `pnpm check`, `pnpm test`, `pnpm package`. Image upload in the
playground works under `pnpm dev` only.
See [docs/editor.md](./docs/editor.md).
