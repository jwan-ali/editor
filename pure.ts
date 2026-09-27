// Tiptap-free utilities — import from `$lib/editor/pure` when you need
// filenames / markdown-download helpers without pulling any of the editor's
// component code.
//
// The main barrel (`index.ts`) re-exports these too and is now itself free of
// tiptap at load time (see its header), but it still imports `Editor.svelte`
// and the panel components, so it is the wrong entry point for a size-sensitive
// or non-editor consumer — an SSR `load`, a download button, a
// `Content-Disposition` header. Those should import here instead: this module
// imports only `./filename`, `./export-markdown` and `./clipboard`, with no
// Svelte, no components and no DOM at import time (the browser-only functions
// no-op on the server).
//
// This is the ONLY supported non-editor entry point. Deep-importing
// `$lib/editor/filename` or `$lib/editor/export-markdown` directly is
// unsupported and may break without notice.

export { safeFilenameBase, docxContentDisposition, MAX_FILENAME_BYTES } from './filename';
export { downloadMarkdownFile, markdownFilename, REVOKE_OBJECT_URL_MS } from './export-markdown';
// Clipboard helper (async Clipboard API + shadow-root-safe execCommand
// fallback). Browser-only, no-op on the server — same as the download helper.
export { copyText, COPY_FLASH_MS } from './clipboard';
