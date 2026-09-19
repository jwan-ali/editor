// Shared editor types — split from Editor.svelte so hosts that only need the
// types don't have to import from the component file. Editor.svelte re-exports
// them; its `let { … } = $props()` is typed as HostProps (kept structurally in
// sync — the doc comment below says so) to avoid a circular runtime import.

import type { EditorMenusConfig } from './editor-menus';
import type { UploadResult } from './upload';

/** Editor API handed to the host via `onReady`. Calls after teardown are silent no-ops. */
export type EditorFns = {
	getJSON: () => string;
	getMarkdown: () => string;
	setJSON: (json: string) => void;
};

/** Props of `Editor.svelte`. Kept structurally in sync with its `$props()` destructure. */
export type HostProps = {
	/**
	 * Read once at mount: the document is set during wiring and later changes
	 * are ignored — drive post-mount updates via `EditorFns.setJSON`.
	 */
	initialValue?: string;
	/**
	 * Read once at mount: the editor instance is created editable or not, and
	 * the Escape/Ctrl+F keydown is bound to document (readonly) vs container
	 * (edit) at that moment. Flipping the prop afterwards does nothing —
	 * remount with `{#key readonly}` if the mode can change.
	 */
	readonly?: boolean;
	onReady?: (fns: EditorFns) => void;
	/** Fires on every doc-change transaction (not selection-only — wired to
	 * tiptap's `onUpdate`): the markdown serialization itself runs per call,
	 * so keep the handler cheap (flip a dirty flag; defer heavier work). */
	onUpdate?: (markdown: string) => void;
	onFindOpen?: (open: boolean) => void;
	/** Invalid stored JSON (initialValue or setJSON): the editor renders an
	 * empty document and hands the message here; omit to fall back to a
	 * console.warn breadcrumb. */
	onContentError?: (message: string) => void;
	/** Override image upload (receives uploadUrl via closure if you need it). */
	uploadImage?: (file: File) => Promise<UploadResult>;
	/** Upload endpoint for the default uploader (ignored when `uploadImage` is provided). */
	uploadUrl?: string;
	/** Context-menu config, read live (defaults to global `editorMenus` for
	 * backwards compat). Swapping the object post-mount takes effect without
	 * remounting. */
	menus?: EditorMenusConfig;
	/** App chrome height for readonly find-bar clamp (default 0 — the portable default; WebLARS passes 56 for its h-14 header). */
	headerHeight?: number;
};
