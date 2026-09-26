// Tiptap-free utilities — import from `$lib/editor/pure` when you need
// filenames / markdown-download helpers without pulling the tiptap graph.
//
// The main barrel (`index.ts`) re-exports some of these too, but importing the
// barrel also pulls `@tiptap/extension-link` (via SafeLink) and
// `@tiptap/core` (via the extension factories) — tree-shaking drops the unused
// component code, yet a size-sensitive or non-editor consumer (an SSR `load`, a
// download button, a `Content-Disposition` header) should import here instead.
// This module imports only `./filename`, `./export-markdown` and `./clipboard`:
// no tiptap, no Svelte, no DOM at import time (the browser-only functions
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
