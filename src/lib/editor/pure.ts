// The helpers that load no tiptap and no component: filenames, the markdown download, the clipboard,
// the URL gate and its opener. The package entry imports `Editor.svelte`, so a server `load` or a
// download button uses this one. See docs/details/editor-public-surface.md.

export { safeFilenameBase, docxContentDisposition, MAX_FILENAME_BYTES } from "./filename.js";
export { downloadMarkdownFile, markdownFilename, REVOKE_OBJECT_URL_MS } from "./export-markdown.js";
export { copyText, COPY_FLASH_MS } from "./clipboard.js";
export { normalizeUrl, isSafeHref, isRenderableHref } from "./link-url.js";
export { openInNewTab } from "./link-commands.js";
export { SAFE_PROTOCOLS, FILE_PROTOCOL } from "./constants.js";
