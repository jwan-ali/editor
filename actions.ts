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
import { isSafeCssColor } from './constants';
import { liveEditor } from './panel-focus';
import {
	contextActionFailedMessage,
	lookupContextAction,
	missingContextTypeWarning,
	unknownContextActionWarning,
	type MenuTargetType
} from './editor-menus';
import type { ContextMenuActionCtx } from './editor-menus';

/** Dispatch + read seam as a bound prop: void callbacks report `true`/`false`,
 * value callbacks propagate their value (`false` when no editor was ready).
 * One type for the five components that take it as a prop, and for
 * `createEditorActions().withEditor` below. */
export type WithEditor = <T>(fn: (editor: Editor) => T) => T | boolean;

/** Run `fn` against the editor when one exists; silent no-op before mount.
 * Void callbacks report dispatch (`true`/`false`); value callbacks propagate the
 * value (`false` when no editor was ready). Reads can go through one prop
 * instead of threading `getEditor` alongside.
 *
 * ONE signature, deliberately — two overloads do not work here. A `(fn) => void`
 * form returning `boolean` and a generic `(fn) => T` form returning
 * `T | boolean` cannot coexist, because TypeScript picks the FIRST applicable
 * signature and a value-returning callback is assignable to a `void`-returning
 * parameter type: the void overload swallows every call and the value form is
 * unreachable. The "value callbacks propagate the value" contract would then
 * hold only for the BOUND 1-arg form (`WithEditor`, below), while a host
 * rewiring through the exported 2-arg form — `withEditor(ed, e => e.getHTML())`
 * — is handed a `boolean` that was actually a string. */
export function withEditor<T>(
	editor: Editor | null | undefined,
	fn: (editor: Editor) => T
): T | boolean {
	const live = liveEditor(editor);
	if (!live) return false;
	const result = fn(live);
	return result === undefined ? true : result;
}

/** Anchor + flags for {@link runContextAction}. `el`/`href`/`src` come from
 * `Partial<Omit<ContextMenuActionCtx,'editor'>>`; `type` is re-declared here
 * because a programmatic caller can dispatch with a `type` and no anchor. */
export type RunContextActionCtx = Partial<Omit<ContextMenuActionCtx, 'editor'>> & {
	type?: MenuTargetType;
};

/** Narrow an action's return value to a promise (async copy actions). */
export function isPromiseResult(value: unknown): value is PromiseLike<unknown> {
	if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return false;
	return typeof (value as PromiseLike<unknown>).then === 'function';
}

/**
 * Dispatch a context-menu registry action by id. Returns the action's result
 * (`false` for unknown ids / missing editors / unsafe-URL rejects; `true`
 * for void dispatches; the Promise for async copy actions). Callers ignoring
 * the result keep the old fire-and-forget behavior.
 * `ctx` supplies the menu anchor (el/href/src) when one exists. Caret-driven
 * dispatches (table handle header toggles, delete-table) pass none — callers
 * should be explicit about `type: 'table'` when no anchor is involved.
 *
 * Readonly guard: mutating actions no-op on a non-editable editor. Actions
 * flagged `readonlySafe` (the built-in `open`/`copy`/`copyText`, plus any
 * custom non-mutating host action carrying the flag) still dispatch so
 * readonly bubbles keep working; programmatic callers must not use this to
 * mutate a readonly doc.
 */
export function runContextAction(
	editor: Editor | null | undefined,
	id: string,
	ctx: RunContextActionCtx = {}
): boolean | Promise<boolean> {
	const action = lookupContextAction(id);
	if (!action) {
		// A registry typo must not silently render a dead button: dev-warn so
		// the missing action is found, while production keeps rendering.
		//
		// `unknownContextActionWarning`, the SHARED string. A literal spelled
		// here would have the dispatch surface and the menu resolver report the
		// same mistake in two dialects — and a `stringContaining` assertion in
		// `actions.test.ts` would defend the divergence. The test pins the id.
		if (import.meta.env.DEV) console.warn(unknownContextActionWarning(id));
		return false;
	}
	if (!action.run) return false;
	const live = liveEditor(editor);
	if (!live) return false;
	if (live.isEditable === false && !action.readonlySafe) return false;
	// Anchor-bearing dispatches must name their target type — dev-warn so new
	// anchors don't hide behind the fallback below. Production still
	// dispatches with an anchor-derived fallback (href → link, src → image,
	// else table) so a click never silently no-ops. The state path
	// (`context-menu.runMenuAction`) always passes the exact `menu.type` and
	// strips geometry itself; this fallback exists for programmatic callers
	// (handle bubbles, tests) that dispatch without a menu — never a silent
	// no-op, never a guessed route in the state path.
	//
	// The test is the SAME set the fallback reads, not a near neighbour of it.
	// It asked `typeof ctx.el !== 'undefined'` while the fallback two lines below
	// is keyed on `href` / `src` — so a link- or image-bearing dispatch that
	// passed neither warned nothing and silently resolved to `'link'` / `'image'`
	// anyway, which is exactly the "new anchor hiding behind the fallback" the
	// warning exists to prevent. `RunContextActionCtx.type` is declared optional
	// precisely so JS/programmatic callers can omit it, so the unguarded shape is
	// the one this seam invites.
	const carriesAnchor =
		typeof ctx.el !== 'undefined' ||
		typeof ctx.href !== 'undefined' ||
		typeof ctx.src !== 'undefined';
	if (!ctx.type && carriesAnchor) {
		if (import.meta.env.DEV) console.warn(missingContextTypeWarning(id));
	}
	// Strip a runtime `ctx.editor` (the type omits it, but JS callers can
	// still pass one): the explicit `editor` arg always wins. `type` is spread
	// last so an explicit-but-undefined ctx.type cannot clobber the fallback.
	const { editor: _ignored, type, ...rest } = ctx as RunContextActionCtx & { editor?: unknown };
	// The `isPromiseResult` read is INSIDE the try: it dereferences `value.then`
	// on whatever `action.run` returned, and a thenable with a throwing `then`
	// getter would otherwise escape — as would the action's own throw, which
	// the two `catch` arms below already handle. Every other path in here is a
	// guard, so this one read is the only place a third party's value is
	// inspected. (Actions ARE throwable by design: both arms log via
	// `contextActionFailedMessage` and fold to `false`.)
	try {
		const result = action.run({
			editor: live,
			...rest,
			type: type ?? (rest.href ? 'link' : rest.src ? 'image' : 'table')
		});
		// Propagate the action's outcome (unsafe-Open returns false; copy
		// returns a Promise): void means dispatched. Matches context-menu
		// state's `runMenuAction` contract so both dispatch paths agree.
		//
		// The REJECTION arm is a fault, not a decline, so it is logged — the
		// synchronous throw on the line below is, and a host-registered async
		// action (an upload, a copy) that rejects is exactly the case a silent
		// `false` hides. Both arms share `contextActionFailedMessage` with
		// `runMenuAction`, so one string covers both surfaces and both timings.
		if (isPromiseResult(result))
			return Promise.resolve(result).then(
				(ok) => ok !== false,
				(error: unknown) => {
					console.error(contextActionFailedMessage(id), error);
					return false;
				}
			);
		return result !== false;
	} catch (error) {
		console.error(contextActionFailedMessage(id), error);
		return false;
	}
}

/** Shared body of the two mark appliers below. They were byte-identical apart
 * from the tiptap command, so the readonly guard and the `isSafeCssColor`
 * validation existed twice and a change to one could miss the other. */
function applyMark(
	editor: Editor | null | undefined,
	hex: string | null,
	set: (chain: ReturnType<Editor['chain']>, hex: string) => boolean,
	unset: (chain: ReturnType<Editor['chain']>) => boolean
): boolean {
	if (editor?.isEditable === false || (hex !== null && !isSafeCssColor(hex))) return false;
	return (
		withEditor(editor, (e) => {
			const chain = e.chain().focus();
			return hex ? set(chain, hex) : unset(chain);
		}) !== false
	);
}

/** Apply a text color (null = unset) to the caret's selection. No-op on readonly. */
export function applyTextColor(editor: Editor | null | undefined, hex: string | null): boolean {
	return applyMark(
		editor,
		hex,
		(chain, value) => chain.setColor(value).run(),
		(chain) => chain.unsetColor().run()
	);
}

/** Toggle a highlight (null = unset) on the caret's selection. No-op on readonly. */
export function applyHighlight(editor: Editor | null | undefined, hex: string | null): boolean {
	return applyMark(
		editor,
		hex,
		(chain, value) => chain.toggleHighlight({ color: value }).run(),
		(chain) => chain.unsetHighlight().run()
	);
}

/**
 * Bind the helpers above to a lazily-created editor (the instance only exists
 * after the tiptap chunk loads, so every caller needs a getter).
 */
export function createEditorActions(getEditor: () => Editor | null) {
	return {
		withEditor: (<T>(fn: (editor: Editor) => T) =>
			withEditor(getEditor(), fn)) satisfies WithEditor,
		runContextAction: (id: string, ctx?: RunContextActionCtx) =>
			runContextAction(getEditor(), id, ctx),
		applyTextColor: (hex: string | null) => applyTextColor(getEditor(), hex),
		applyHighlight: (hex: string | null) => applyHighlight(getEditor(), hex)
	};
}

export type EditorActions = ReturnType<typeof createEditorActions>;
