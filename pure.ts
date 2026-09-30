// Tiptap-free utilities — import from `$lib/editor/pure` when you need
// filenames / markdown-download helpers without pulling any of the editor's
// component code.
//
// The main barrel (`index.ts`) re-exports these too and is now itself free of
// tiptap at load time (see its header), but it still imports `Editor.svelte`
// and the panel components, so it is the wrong entry point for a size-sensitive
// or non-editor consumer — an SSR `load`, a download button, a
// `Content-Disposition` header. Those should import here instead: this module
// imports only `./filename`, `./export-markdown` and `./clipboard`, none of
// which touches Svelte, a component, or the DOM at import time (the
// browser-only functions no-op on the server).
//
// `./clipboard` also takes ONE value from `./menu-dom` — the `isDetached`
// predicate, so the "is this node still in the document" question has one home
// instead of a second inline spelling. `menu-dom` is itself free of runtime
// imports (its only import is `import type`, erased at build), and ESM
// tree-shaking means this path pulls that one function rather than the module,
// so the dependency costs nothing at load. The import list above used to be a
// closed set of three and said so; it is now those three plus that one, and the
// sentence is what changed rather than the claim.
//
// This is the ONLY supported non-editor entry point. Deep-importing
// `$lib/editor/filename` or `$lib/editor/export-markdown` directly is
// unsupported and may break without notice.

export { safeFilenameBase, docxContentDisposition, MAX_FILENAME_BYTES } from './filename';
export { downloadMarkdownFile, markdownFilename, REVOKE_OBJECT_URL_MS } from './export-markdown';
// Clipboard helper (async Clipboard API + shadow-root-safe execCommand
// fallback). Browser-only, no-op on the server — same as the download helper.
export { copyText, COPY_FLASH_MS } from './clipboard';
