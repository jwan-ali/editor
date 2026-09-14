// Editor instance wiring — extracted from Editor.svelte's onMount so the
// component shell owns only props/state/teardown and this module owns the
// tiptap lifecycle: the deferred dynamic imports (the ~200KB tiptap graph
// never loads at startup), the Editor constructor, the editor-event wiring
// (choreography delegated to the state stores, no $effects), the
// Escape/Ctrl+F keydown, and the `onReady` handoff.
//
// The splitting line is deliberate: everything that needs component $state
// (upload spinner, status messages) stays in Editor.svelte and is injected as
// callbacks; everything tiptap-shaped lives here. See docs/editor.md.

import type { Editor, JSONContent } from '@tiptap/core';
import type { EditorMenusConfig } from './editor-menus';
import { setSlashErrorHandler, setSlashUploadHandler } from './slash-command.svelte';
import type { EditorFns } from './types';
import type { UploadResult } from './upload';
import type { PanelState } from './state/panel.svelte';
import type { ContextMenuStore } from './state/context-menu.svelte';
import type { ToolbarState } from './state/toolbar.svelte';
import type { FindState } from './state/find.svelte';

/** Everything the tiptap wiring needs from Editor.svelte. */
export type EditorInstanceDeps = {
	initialValue: string;
	/** Read once here: this decides `editable`, the keydown target and the edit-only event wiring (see HostProps#readonly). */
	readonly: boolean;
	menus: EditorMenusConfig;
	containerEl: HTMLDivElement;
	/** Readonly anchors the find bar at the wrapper (it has no toolbar trigger). */
	wrapEl: HTMLDivElement;
	panel: PanelState;
	ctx: ContextMenuStore;
	toolbar: ToolbarState;
	find: FindState;
	onImageFile: (file: File) => void;
	/** Host upload path (WebLARS passes uploadUrl or uploadImage via Editor; portable default warns). */
	uploadImage?: (file: File) => Promise<UploadResult>;
	/** False once the component has unmounted; aborts the async-load race. */
	isAlive: () => boolean;
	onUpdate?: (markdown: string) => void;
	onReady?: (fns: EditorFns) => void;
	showImageStatus: (message: string) => void;
	/** Invalid stored JSON. Omitted → the fallback console.warn breadcrumb. */
	onContentError?: (message: string) => void;
};

/** The created editor plus everything teardown needs for it. */
export type EditorInstance = {
	editor: Editor;
	/** Unbinds keydown, clears the slash error handler, destroys the editor. */
	teardown: () => void;
};

/** `{}` is not a valid ProseMirror doc; fall back to an empty one. */
function parseJsonContent(json: string, onError?: (message: string) => void): JSONContent {
	try {
		return JSON.parse(json) as JSONContent;
	} catch {
		// The user just sees an empty document. Surfaces through the host's
		// callback when provided; otherwise a breadcrumb for whoever has to
		// work out why the page rendered blank.
		const message = 'Stored content is not valid JSON — rendering an empty document.';
		if (onError) onError(message);
		else console.warn(`Editor: ${message}`);
		return { type: 'doc', content: [] };
	}
}

export async function wireEditorInstance(deps: EditorInstanceDeps): Promise<EditorInstance | null> {
	const { initialValue, readonly, menus, containerEl, wrapEl, panel, ctx, toolbar, find } = deps;

	const [{ Editor }, { createClientExtensions }] = await Promise.all([
		import('@tiptap/core'),
		import('./extensions')
	]);

	if (!deps.isAlive() || !containerEl) return null;

	const extensions = await createClientExtensions({ withSlash: !readonly });
	if (!deps.isAlive()) return null;

	const editor = new Editor({
		element: containerEl,
		extensions,
		contentType: 'json',
		content: initialValue ? parseJsonContent(initialValue, deps.onContentError) : '',
		editable: !readonly,
		editorProps: {
			handlePaste: (_view, event) => {
				if (readonly) return false;
				const file = [...(event.clipboardData?.files ?? [])].find((f) =>
					f.type.startsWith('image/')
				);
				if (file) {
					deps.onImageFile(file);
					return true;
				}
				return false;
			},
			handleDrop: (_view, event, _slice, moved) => {
				if (readonly || moved) return false;
				const file = [...(event.dataTransfer?.files ?? [])].find((f) =>
					f.type.startsWith('image/')
				);
				if (file) {
					deps.onImageFile(file);
					return true;
				}
				return false;
			},
			handleClick: (_view, _pos, event) => {
				// Readonly click fallback: a link/image opens its bubble instead
				// of navigating away.
				if (!readonly || !menus.enabled) return false;
				const t = event.target as HTMLElement;
				const link = t.closest('a');
				const img = t.closest('img');
				const el = (link ?? img) as HTMLElement | null;
				if (el) {
					event.preventDefault();
					ctx.openContextMenu(link ? 'link' : 'image', el);
					return true;
				}
				return false;
			}
		},
		onUpdate: ({ editor: ed }) => deps.onUpdate?.(ed.getMarkdown())
	});

	// Route slash-palette upload through the host path (so /api/kb/images is
	// not baked into slash) and its failures to this editor's own status UI.
	if (deps.uploadImage) setSlashUploadHandler(editor, deps.uploadImage);
	setSlashErrorHandler(editor, (msg) => deps.showImageStatus(msg));

	editor.on('transaction', ctx.refreshContextMenu);
	editor.on('selectionUpdate', () => (ctx.suppressSelectionMenu = false));
	editor.on('selectionUpdate', ctx.refreshContextMenu);
	if (!readonly) {
		editor.on('transaction', toolbar.refreshToolbarDeferred);
		editor.on('selectionUpdate', toolbar.refreshToolbar);
		editor.on('transaction', find.syncFindState);
		editor.on('blur', () => {
			if (panel.openMenu === 'ctxColor' || panel.openMenu === 'ctxHighlight' || ctx.contextLinkOpen)
				return;
			// ctx.close() (not a raw null): subordinates die with the bubble.
			ctx.close();
			ctx.suppressSelectionMenu = true;
		});
		toolbar.refreshToolbar();
	}

	function openFindBar() {
		find.open(readonly ? wrapEl : (panel.menuTriggers.find ?? null));
	}

	function editorKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			// ctx.close() (not a raw null): palettes and the shared link form
			// are subordinates that must die with the bubble.
			ctx.close();
			panel.closeMenu();
		}
		if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
			e.preventDefault();
			openFindBar();
		}
	}
	// In readonly the shortcuts must work wherever focus sits → document;
	// while editing, the container suffices. Union-typed target loses the
	// mapped `keydown` overload, hence the EventListener casts.
	const keydownTarget: Document | HTMLDivElement = readonly ? document : containerEl;
	keydownTarget.addEventListener('keydown', editorKeydown as EventListener);

	const ed = editor;
	const alive = () => deps.isAlive() && !ed.isDestroyed;
	// These closures live as long as the host keeps its `editorFns` handle,
	// which can outlast the editor (form unmount, mode swap). A call after
	// teardown must be a silent no-op, not a throw on a destroyed editor.
	deps.onReady?.({
		getJSON: () => (alive() ? (ed.isEmpty ? '' : JSON.stringify(ed.getJSON())) : ''),
		getMarkdown: () => (alive() ? ed.getMarkdown() : ''),
		setJSON: (json) => {
			if (alive())
				ed.commands.setContent(parseJsonContent(json, deps.onContentError), {
					emitUpdate: false
				});
		}
	});

	return {
		editor,
		teardown: () => {
			setSlashUploadHandler(editor, null);
			setSlashErrorHandler(editor, null);
			keydownTarget.removeEventListener('keydown', editorKeydown as EventListener);
			editor.destroy();
		}
	};
}
