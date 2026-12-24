// The main entry of `@ja/editor`: the component, its types, the menu config and the helpers
// for links, copying, downloads and uploads. A name here is one that can break an app, so
// messages, timings and tables stay internal. `surface.dom.test.ts` holds the list.
//
// `./pure` has the helpers without the component, and `./content` the extension sets.
// `internals.ts` is not exported from the package.
//
// **This barrel pulls no tiptap package at load time.** A bundler-graph regression here is
// silent (nothing throws, the code still works), so `surface.dom.test.ts` fences it.
//
// See docs/details/editor-public-surface.md.

export { default } from "./Editor.svelte";
export { default as Editor } from "./Editor.svelte";
export type { EditorHandle, EditorProps, EditorLabels, SlashCommandAction } from "./types";

// The failures the editor contains, page-wide.
export { onEditorError } from "./state/defer";

// Menus and a host's own buttons.
export { editorMenus } from "./editor-menus";
export type {
  EditorMenusConfig,
  ContextMenuAction,
  ContextMenuActionCtx,
  MenuTargetType,
} from "./editor-menus";

// Links. `link-url` stays light: every `@tiptap` import in it is `import type`.
export { normalizeUrl, openInNewTab, isSafeHref, isRenderableHref, applyLink } from "./link-url";
export { SAFE_PROTOCOLS, FILE_PROTOCOL } from "./constants";

// Copy and download.
export { copyText } from "./clipboard";
export { safeFilenameBase, MAX_FILENAME_BYTES } from "./filename";
export { downloadMarkdownFile, markdownFilename } from "./export-markdown";

// Images.
export { pickImageFile, uploadImageFile, uploadAndInsertImage } from "./upload";
export type {
  UploadResult,
  UploadProgress,
  UploadImageOptions,
  UploadAndInsertOptions,
} from "./upload";
export { MAX_IMAGE_BYTES } from "./constants";

// The styles come with `Editor.svelte`; importing them here would inject them twice.
