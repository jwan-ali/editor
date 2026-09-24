// Tiptap-free utilities — import from `$lib/editor/pure` when you need
// filenames/markdown-download helpers without pulling the tiptap graph.
//
// The main barrel (`index.ts`) re-exports these too, but importing the barrel
// pulls `@tiptap/extension-link` (via SafeLink) — tree-shaking drops the
// unused component code, yet a size-sensitive or non-editor consumer (SSR
// `load`, download button) should import here instead. This module imports
// only `./filename` / `./export-markdown`: no tiptap, no Svelte, no DOM at
// import time (browser-only functions no-op on the server).

export { safeFilenameBase, MAX_FILENAME_BASE, MAX_FILENAME_BYTES } from './filename';
export { downloadMarkdownFile, markdownFilename, REVOKE_OBJECT_URL_MS } from './export-markdown';
