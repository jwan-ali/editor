// Tiptap-free utilities — import from `$lib/editor/pure` when you need a HELPER
// without pulling any component code: filenames, the markdown download,
// clipboard, and the URL gate/open helpers.
//
// This is the ONLY supported non-editor entry point: `index.ts` re-exports the
// same names but imports `Editor.svelte` and the panels, so it is wrong for an
// SSR `load`, a download button or a `Content-Disposition` header. Deep-imports
// of a sibling file are unsupported. See docs/details/editor-public-surface.md.

export { safeFilenameBase, docxContentDisposition, MAX_FILENAME_BYTES } from "./filename.js";
export { downloadMarkdownFile, markdownFilename, REVOKE_OBJECT_URL_MS } from "./export-markdown.js";
// Clipboard helper (async API + shadow-root-safe execCommand fallback); browser-only.
export { copyText, COPY_FLASH_MS } from "./clipboard.js";
// Same helpers as the barrel, without its `Editor.svelte` side effects.
export { normalizeUrl, isSafeHref, isRenderableHref, openInNewTab } from "./link-url.js";
export { SAFE_PROTOCOLS, FILE_PROTOCOL } from "./constants.js";
