// Editor action helpers — the single dispatch surface every editor control
// goes through instead of each component re-implementing "is there an editor
// yet?" and the context-menu registry lookup.
//
// Two vocabularies existed before: Toolbar/panels called
// `withEditor(fn)` (caret-scoped commands), while the selection bubble and
// the table handle bubble called `runContextAction(id)` (registry dispatch).
// Both live here now, factory-bound to the lazily-created editor instance, so
// Editor.svelte hands out ONE object and tests can drive it with a stub.

import type { Editor } from '@tiptap/core';
import { contextMenuRegistry, type MenuTargetType } from './editor-menus';
import type { ContextMenuActionCtx } from './editor-menus';

/** Run `fn` against the editor when one exists; silent no-op before mount. */
export function withEditor(editor: Editor | null | undefined, fn: (editor: Editor) => void): void {
	if (editor) fn(editor);
}

export type RunContextActionCtx = Partial<Omit<ContextMenuActionCtx, 'editor'>> & {
	type?: MenuTargetType;
};

/**
 * Dispatch a context-menu registry action by id.
 * `ctx` supplies the menu anchor (el/href/src) when one exists; caret-driven
 * dispatches (table handle header toggles, delete-table) pass none and the
 * registry `run` guards on the missing anchor.
 */
export function runContextAction(
	editor: Editor | null | undefined,
	id: string,
	ctx: RunContextActionCtx = {}
): void {
	const action = contextMenuRegistry[id];
	if (!action?.run || !editor) return;
	action.run({ editor, type: (ctx.type ?? 'table') as MenuTargetType, ...ctx });
}

/** Apply a text color (null = unset) to the caret's selection. */
export function applyTextColor(editor: Editor | null | undefined, hex: string | null): void {
	withEditor(editor, (e) => {
		const chain = e.chain().focus();
		if (hex) chain.setColor(hex).run();
		else chain.unsetColor().run();
	});
}

/** Toggle a highlight (null = unset) on the caret's selection. */
export function applyHighlight(editor: Editor | null | undefined, hex: string | null): void {
	withEditor(editor, (e) => {
		const chain = e.chain().focus();
		if (hex) chain.toggleHighlight({ color: hex }).run();
		else chain.unsetHighlight().run();
	});
}

/**
 * Bind the helpers above to a lazily-created editor (the instance only exists
 * after the tiptap chunk loads, so every caller needs a getter).
 */
export function createEditorActions(getEditor: () => Editor | null) {
	return {
		withEditor: (fn: (editor: Editor) => void) => withEditor(getEditor(), fn),
		runContextAction: (id: string, ctx?: RunContextActionCtx) =>
			runContextAction(getEditor(), id, ctx),
		applyTextColor: (hex: string | null) => applyTextColor(getEditor(), hex),
		applyHighlight: (hex: string | null) => applyHighlight(getEditor(), hex)
	};
}

export type EditorActions = ReturnType<typeof createEditorActions>;
