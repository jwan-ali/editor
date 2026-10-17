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
	actionAllowedInReadonly,
	contextActionFailedMessage,
	lookupOrWarn,
	missingContextTypeWarning,
	warnOnce,
	type MenuTargetType
} from './editor-menus';
import type { ContextMenuActionCtx } from './editor-menus';

import { focusedChain } from './menu-dom';
import { reportDegradation } from './state/defer';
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
 * Settle an action result — THE ladder from "the action returned" to "did it
 * work", for every surface that dispatches one.
 *
 * `false` is a DECLINE (the action ran and said no: unsafe-Open, a declined
 * copy) and needs nothing said about it. A REJECTION is a fault, so it is
 * logged through the same {@link contextActionFailedMessage} the synchronous
 * throw uses, and folded to `false` so the four callers cannot each invent
 * their own answer.
 *
 * It exists because the ladder had four hand-copies in three dialects, and the
 * drift was not hypothetical: two logged, one awaited raw, and one swallowed
 * the rejection in a bare `catch { return; }` that also returned *past* its
 * teardown — so a rejecting host-registered async action left a floating
 * surface mounted with focus on `<body>` and no breadcrumb. The one that
 * awaited raw was worse still: it had no rejection handler anywhere, so the
 * same host action produced an UNHANDLED REJECTION. A rule applied in four
 * places is four chances to apply it three times.
 *
 * `onOk` runs on the resolved path only — a rejection must not close a panel
 * or clear a form, because the action did not report success. It receives the
 * normalized boolean and returns what the caller should hand back, which is how
 * `runMenuAction` threads its `finish` through without re-spelling the
 * `.then` pair.
 *
 * Never rejects. That is the property callers depend on, and it is why the
 * surfaces can `await` it without a `try`.
 *
 * **What it does NOT promise: that it SETTLES.** It waits on whatever it is
 * handed, and a host-registered thenable whose `then` invokes neither callback
 * leaves the returned promise pending forever. Recorded rather than repaired,
 * because the repair is a timeout and a timeout misreports a merely SLOW host
 * action as a fault — strictly worse than the gap it closes. The consequence is
 * inert: nothing escapes unhandled, a bubble simply never reaches its announce
 * and a handle bubble never reaches its teardown. `actions.test.ts` asserts the
 * boundary so "never rejects" is not over-read into "never waits".
 *
 * **And it never throws, which the four callers also depend on** — three of them
 * float it from an `onclick` with no handler anywhere, and a host-registered
 * action is third-party code by definition. There are TWO unguarded
 * third-party invocations to defend, and both are guarded here:
 *
 *  1. The `isPromiseResult` read below inspects a value the module does not own:
 *     it dereferences `value.then`, and a thenable with a THROWING `then` getter
 *     escapes a bare read. `runContextAction` already wraps the identical read
 *     for exactly this reason (see its note), so the same value was hardened on
 *     one path and left open on the three that call this seam directly. An
 *     uninspectable value is a DECLINE here, and says so.
 *  2. `onOk`, which runs inside `finish`. `finish` is itself wrapped, so a throw
 *     from the continuation cannot escape: it used to reject the promise this
 *     function RETURNS, and two callers float that promise, so a throwing
 *     continuation became an unhandled rejection — the precise failure (1) was
 *     hardened to remove — while on the synchronous path it threw straight out of
 *     an `onclick`. `onOk` is also on the `internals` seam, so a host continuation
 *     is an expected input. It is wrapped for the same reason and reported through
 *     the same string, folded to `false` for the same reason: this function's
 *     contract is that it cannot fault its caller, and every caller is an event
 *     handler with no status row to route to.
 *
 * **The `.then` pair below therefore needs no trailing `.catch`, and one was
 * removed.** There used to be one, justified here as "not redundant with the
 * rejection arm" — which is backwards, because `finish` wraps `onOk` and so
 * cannot throw. It was unreachable, and had it ever fired (only if
 * `reportDegradation` itself threw) it would have logged the SAME fault a second
 * time with the same string: a duplicate-report path inside the module's one
 * reporting seam. This docstring is the fence: a reader who believes the comment
 * has to put it back.
 *
 * **Every report goes through `reportDegradation` (`state/defer.ts`), which is
 * DEV-only.** All five call sites below wrote `console.error` directly, so a host
 * action that threw logged in PRODUCTION — and the store that delegates here on
 * purpose (`state/context-menu.svelte.ts#runMenuAction`, to keep both dispatch
 * surfaces in one dialect) has the same fault DEV-only on its own synchronous
 * path. So one fault was loud in dev and silent in production on one path, and
 * loud in both on the other.
 *
 * `defer.ts` names the cost itself: a host handler that throws used to emit one
 * unguarded `console.error` per keystroke in production, "which is not
 * diagnostics but noise that trains every reader to ignore the console". It also
 * says `settleActionResult` was the reason a fourth logging dialect existed, so
 * routing through the seam is the fix its own docstring asks for rather than a
 * new preference.
 */
export function settleActionResult(
	id: string,
	result: void | boolean | PromiseLike<unknown>,
	onOk?: (ok: boolean) => boolean
): boolean | Promise<boolean> {
	const finish = (raw: unknown): boolean => {
		const ok = raw !== false;
		if (!onOk) return ok;
		try {
			return onOk(ok);
		} catch (error) {
			reportDegradation(contextActionFailedMessage(id), error);
			return false;
		}
	};
	let pending: boolean;
	try {
		pending = isPromiseResult(result);
	} catch (error) {
		// See (1) above: an uninspectable value cannot be settled, so it cannot
		// be reported as done — but it is a fault about the ACTION, not about the
		// caller.
		reportDegradation(contextActionFailedMessage(id), error);
		return false;
	}
	if (pending) {
		// Two arms, not three. `finish` wraps `onOk`, so the fulfilled handler
		// cannot throw and a trailing `.catch` would be unreachable — see the
		// docstring, which is the fence that keeps it from being "restored".
		return Promise.resolve(result).then(finish, (error: unknown) => {
			reportDegradation(contextActionFailedMessage(id), error);
			return false;
		});
	}
	return finish(result);
}

/**
 * Dispatch a context-menu registry action by id. Returns the action's result
 * (`false` for unknown ids / missing editors / unsafe-URL rejects; `true`
 * for void dispatches; the Promise for async copy actions). Callers ignoring
 * the result keep fire-and-forget behavior.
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
	// `lookupOrWarn`, the ONE "resolve an id, and if it is unknown warn once"
	// ladder. This one was previously spelled here, in
	// `editor-menus.ts#resolveMenuActions`, and in
	// `table-handle-actions.svelte.ts`. The two halves that MUST agree are the
	// ledger key (`unknown-action:${id}` — one typo has to be reported once, not
	// once per site) and the miss value; the keys agreed by hand and the miss
	// values did not (`false` here, no push there, `null` in the handle resolver).
	//
	// A registry typo must not silently render a dead button: the miss is
	// dev-warned through the shared ledger, while production keeps rendering.
	const action = lookupOrWarn(id);
	if (!action) return false;
	if (!action.run) return false;
	const live = liveEditor(editor);
	if (!live) return false;
	if (live.isEditable === false && !actionAllowedInReadonly(action)) return false;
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
		// `warnOnce`, not a bare `console.warn`, and the reasoning is the sibling
		// warn's twenty lines up: this file's own rule is that a warning on a site
		// reached more than once gets a ledger, because a host whose action omits
		// `ctx.type` dispatches it on EVERY click — the same fault, hundreds of
		// identical lines, with the first occurrence buried. Keyed by id so two
		// offending actions each still report once.
		warnOnce(`missing-ctx-type:${id}`, missingContextTypeWarning(id));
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
		// `settleActionResult`, the shared ladder: the REJECTION arm is a fault,
		// not a decline, so it is logged — the synchronous throw below is, and a
		// host-registered async action (an upload, a copy) that rejects is exactly
		// the case a silent `false` hides. One string covers both surfaces and
		// both timings, and the four call sites cannot disagree about
		// which half logs.
		return settleActionResult(id, result);
	} catch (error) {
		reportDegradation(contextActionFailedMessage(id), error);
		return false;
	}
}

/** Shared body of the two mark appliers below. They were byte-identical apart
 * from the tiptap command, so the readonly guard and the `isSafeCssColor`
 * validation existed twice and a change to one could miss the other.
 *
 * **`hex === ''` is `null`, not a colour.** The `hex ? set : unset` below
 * already treats an empty string as "unset" — but the VALIDATION above reached it
 * first and refused it, because `isSafeCssColor('')` is `false` on its length
 * guard. So the two halves disagreed about the same value: `applyMark` returned
 * `false` (an error, "your colour was rejected") for what the next line reads as
 * a perfectly good "remove the colour". `applyTextColor` and `applyHighlight` are
 * on the `internals` seam, where `null` is the documented unset value and a host
 * building the value from a form field can easily produce `''`. Normalising here
 * is one line and makes the two halves answer the same question. */
function applyMark(
	editor: Editor | null | undefined,
	hex: string | null,
	set: (chain: ReturnType<Editor['chain']>, hex: string) => boolean,
	unset: (chain: ReturnType<Editor['chain']>) => boolean
): boolean {
	const color = hex === '' ? null : hex;
	if (editor?.isEditable === false || (color !== null && !isSafeCssColor(color))) return false;
	return (
		withEditor(editor, (e) => {
			const chain = focusedChain(e);
			return color ? set(chain, color) : unset(chain);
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
