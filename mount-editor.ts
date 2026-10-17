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

import type { Editor, EditorOptions, JSONContent } from '@tiptap/core';
import type { EditorMenusConfig } from './editor-menus';
import { setSlashErrorHandler, setSlashUploadHandler } from './slash-handlers';
import { isPaletteMenu } from './state/panel.svelte';
import type { EditorFns } from './types';
import type { UploadProgress, UploadResult } from './upload';
import type { PanelState } from './state/panel.svelte';
import type { ContextMenuState } from './state/context-menu.svelte';
import type { ToolbarState } from './state/toolbar.svelte';
import type { FindState } from './state/find.svelte';
import { createRafCoalescer } from './state/raf-coalesce';
import { callHostCallback, fireAndForget, reportDegradation } from './state/defer';
import { clampTableSpans, emptyDoc } from './safe-content';
import { CONTENTEDITABLE_SELECTOR, isComposing, TEXT_FIELD_SELECTOR } from './roving';
import { liveEditor } from './panel-focus';
import {
	asElement,
	closestEditorWrap,
	composedElementFromEvent,
	resolveBubbleTarget,
	type BubbleTarget
} from './menu-dom';
import { sectionOpensOnPress } from './editor-menus';

let lastReadonlyEditor: Editor | null = null;
let editorOwnerUid = 0;

/** Everything the tiptap wiring needs from Editor.svelte. */
type EditorInstanceDeps = {
	initialValue: string;
	ariaLabel?: string;
	ariaLabelledby?: string;
	/** Read once here: this decides `editable`, the keydown target and the edit-only event wiring (see HostProps#readonly). */
	readonly: boolean;
	/** Live read (same getter idiom as the shell/hover states): the readonly
	 * click fallback honors a swapped config without remounting. */
	getMenus: () => EditorMenusConfig;
	containerEl: HTMLDivElement | undefined;
	/** Readonly anchors the find bar at the wrapper (it has no toolbar trigger). */
	wrapEl: HTMLDivElement | undefined;
	panel: PanelState;
	/** The selection/link/image bubble store (named `bubble` to avoid colliding
	 * with the dispatch-target `ctx` vocabulary in actions.ts). */
	bubble: ContextMenuState;
	toolbar: ToolbarState;
	find: FindState;
	onImageFiles: (files: File[]) => void;
	/** Host upload path (WebLARS passes uploadUrl or uploadImage via Editor; portable default warns).
	 * Receives the slash upload-session signal; custom hosts may ignore it. */
	uploadImage?: (
		file: File,
		signal?: AbortSignal,
		/** Real upload progress, when the host has a channel to give. Forwarded
		 * verbatim; omitting it means the status row shows an indeterminate bar. */
		onProgress?: (p: UploadProgress) => void
	) => Promise<UploadResult>;
	/** False once the component has unmounted; aborts the async-load race. */
	isAlive: () => boolean;
	/** Live read of the host's update handler (same getter idiom as the
	 * shell/hover states): presence is evaluated per transaction, so adding
	 * a handler from `undefined` post-mount takes effect without remounting,
	 * while an absent handler still skips the per-transaction markdown
	 * serialization entirely. */
	getOnUpdate?: () => ((markdown: string) => void) | undefined;
	getOnContentError?: () => ((message: string) => void) | undefined;
	onReady?: (fns: EditorFns) => void;
	showImageStatus: (message: string) => void;
};

/** The created editor plus everything teardown needs for it. */
export type EditorInstance = {
	editor: Editor;
	/** Unbinds keydown, clears the slash error handler, destroys the editor. */
	teardown: () => void;
};

/** Image files in a paste/drop payload. Every image in the payload is queued
 * for sequential insert (one lock for the whole batch, so files in the same
 * paste don't trip the single-flight guard against each other). A concurrent
 * upload from another surface still reports via UPLOAD_IN_FLIGHT_MESSAGE.
 * Empty `file.type` is accepted (same contract as the picker in upload.ts:
 * some OS/browser combos report no MIME for legitimate images — the server
 * sniffs; the client check is UX-only). */
function imageFiles(list: FileList | null | undefined): File[] {
	return [...(list ?? [])].filter((f) => !f.type || f.type.toLowerCase().startsWith('image/'));
}

/** Mixed clipboard (images + text/html): uploading the images must not eat
 * the text. Returns true when the payload also carries text, so callers can
 * queue the upload yet let the default paste/drop insert the text. */
function hasTextPayload(data: DataTransfer | null | undefined): boolean {
	try {
		if (!data) return false;
		const plain = data.getData?.('text/plain') ?? '';
		if (plain && plain.trim()) return true;
		const html = data.getData?.('text/html') ?? '';
		if (!html || !html.trim()) return false;
		if (typeof DOMParser !== 'undefined') {
			const body = new DOMParser().parseFromString(html, 'text/html').body;
			// ONE read on the root. `textContent` is TRANSITIVE — the aggregate of
			// the whole subtree — so a per-node descent could only ever re-derive
			// the answer the first read already had, and a depth cap defends the
			// wrong axis: the cheap way to make this payload expensive is BREADTH
			// (N shallow reps, N reads), not depth. `mount-editor.test.ts` pins the
			// read count at 1.
			return Boolean(body.textContent?.trim());
		}
		return /\S/.test(html.replace(/<img\b[^>]*>/gi, '').replace(/<[^>]+>/g, ''));
	} catch (error) {
		// NAMED cause, and the answer is deliberately "no text" rather than "has
		// text". The reads above are `DataTransfer.getData` and `DOMParser` on a
		// payload the user just pasted — both are recoverable-by-design here (a
		// browser that refuses to hand over `text/html`, an older webview with no
		// `DOMParser`), and the regex branch already exists precisely so the answer
		// does not depend on the parser being present.
		//
		// It still earns a DEV breadcrumb, because the wrong answer is SILENT DATA
		// LOSS in one direction: `takeImagePayload` returns `!hasTextPayload(data)`,
		// so a throw reported as "no text" makes a mixed image+text paste look like
		// images-only and the TEXT is swallowed rather than inserted. That is the
		// exact failure this function's docstring exists to prevent, and it would be
		// indistinguishable from a genuine images-only paste with nothing logged.
		if (import.meta.env.DEV) {
			console.warn('Editor: could not read the pasted payload as HTML.', error);
		}
		return false;
	}
}

/** Hand a paste/drop payload's images to the host, once, and answer tiptap's
 * "did I handle this" question.
 *
 * The clipboard contract for BOTH `handlePaste` and `handleDrop`, which are
 * otherwise ten-line twins differing only in which `DataTransfer` property
 * they read and whether a within-document move short-circuits. They were two
 * hand-copies of the mixed-payload rule — queue the upload, but return `false`
 * so the text still inserts — and a fix to one side would have been silent data
 * loss in one direction only: a screenshot pasted with text would swallow the
 * text while a drag of the same payload would not, with no error, no log, and
 * a shared assertion that passes either way.
 *
 * Returns true when this call consumed the event (images only), false when the
 * default paste/drop should run — no images, or a mixed payload. */
function takeImagePayload(
	data: DataTransfer | null | undefined,
	deps: EditorInstanceDeps
): boolean {
	const images = imageFiles(data?.files);
	if (!images[0]) return false;
	// The WHOLE batch, at once: one upload lock for the batch is the point.
	deps.onImageFiles(images);
	return !hasTextPayload(data);
}

/** Surface a corrupt-content message to the host callback, else a breadcrumb. */
function reportContentError(message: string, onError?: (message: string) => void): void {
	callHostCallback('content-error handler', () => {
		if (onError) onError(message);
		else console.warn(`Editor: ${message}`);
	});
}

/** The ONE host-facing sentence for "the stored document is not a ProseMirror
 * doc" — hosts render it VERBATIM (see `HostProps.onContentError`), so it is a
 * user-facing string and not a diagnostic, which makes it the module's most
 * drift-prone literal: two hand-copies of it sat ~200 lines apart here (one on
 * the `setContent` path, one on the `new Editor()` path), and a host keying a
 * "this page is broken" UI off the text would have split into two branches on
 * nothing but which of the two tiptap code paths happened to reject the
 * content. One builder, so the two call sites cannot word it differently.
 *
 * The SUBJECT is the stored document on both paths, deliberately, and the
 * function takes no argument: the content being rejected at `new Editor()` time
 * is exactly the same stored content the `setContent` path validates, so naming
 * the phase in the string would hand hosts two texts for one fault. The phase
 * reaches the CONSOLE instead, where "applying stored content" and
 * "constructing the editor" are worth telling apart. */
function schemaValidationMessage(): string {
	return 'Stored content failed schema validation — rendering an empty document.';
}

function currentUpdateHandler(deps: EditorInstanceDeps): ((markdown: string) => void) | undefined {
	return deps.getOnUpdate?.();
}

function currentContentErrorHandler(
	deps: EditorInstanceDeps
): ((message: string) => void) | undefined {
	return deps.getOnContentError?.();
}

function isContentValidationError(error: unknown): boolean {
	return (
		error instanceof Error &&
		(error.message === '[tiptap error]: Invalid JSON content' ||
			error.message === '[tiptap error]: Invalid HTML content')
	);
}

/** `{}` is not a valid ProseMirror doc; fall back to an empty one.
 * Empty/whitespace-only input is an intentional clear (the symmetric inverse
 * of `getJSON() === ''`), not corruption — it resolves silently without
 * surfacing through `onContentError`. */
function parseJsonContent(json: string, onError?: (message: string) => void): JSONContent {
	if (!json || !json.trim()) return emptyDoc();
	let parsed: unknown;
	try {
		parsed = JSON.parse(json);
	} catch {
		// The user just sees an empty document. Surfaces through the host's
		// callback when provided; otherwise a breadcrumb for whoever has to
		// work out why the page rendered blank.
		reportContentError('Stored content is not valid JSON — rendering an empty document.', onError);
		return emptyDoc();
	}
	// JSON ok but schema wrong (e.g. persisted `{}` or truncated content).
	// Treat as corrupt too — same fallback, same host surfacing.
	if (!parsed || typeof parsed !== 'object' || (parsed as { type?: unknown }).type !== 'doc') {
		reportContentError(
			'Stored content is not a valid document — rendering an empty document.',
			onError
		);
		return emptyDoc();
	}
	// The `MAX_TABLE_SPAN` clamp, and this is where it has to live.
	//
	// `hasSafeContentAttributes` REJECTS an out-of-range cell span at the store
	// gate, so nothing new can be written — but `@tiptap/extension-table`'s
	// `TableView.updateColumns` runs `for (let j = 0; j < colspan; j++)` reading
	// `node.attrs.colspan` DIRECTLY, so it is reached on the very first paint,
	// before any transaction, and no `renderHTML` sits on that path. A
	// ProseMirror plugin cannot help either: `appendTransaction` fires only on a
	// TRANSACTION, and the constructor's content is not one.
	//
	// So this is the ingest point for both paths — the `new Editor()` content and
	// `setJSON` both land here — and it is the only place a clamp can land
	// before the first render. Clamping rather than rejecting on purpose: an
	// absurd span on one cell costs that cell its span, and rejecting would throw
	// away every other paragraph of the page. The walk above is the rejection; this
	// is the repair.
	clampTableSpans(parsed);
	return parsed as JSONContent;
}

function safeSetContent(editor: Editor, json: string, onError?: (message: string) => void): void {
	const content = parseJsonContent(json, onError);
	try {
		editor.commands.setContent(content, { emitUpdate: false, errorOnInvalidContent: true });
		return;
	} catch (err) {
		if (!isContentValidationError(err)) {
			// Through the seam, because nothing else reports this one: the promise
			// this runs inside has already resolved, so `Editor.svelte`'s `.catch`
			// will never see it. A bare `console.error` here was one of the
			// production-loud dialects the DEV-gated seam exists to remove.
			reportDegradation('failed to apply valid stored content.', err);
			return;
		}
		// The host renders this string verbatim, so it must be a stable,
		// user-facing sentence — `isContentValidationError` already
		// classified the error, and tiptap's own message ("[tiptap error]:
		// Invalid JSON content") is an internal detail that belongs in the
		// console, not in an admin's DOM.
		console.error('Editor: stored content failed schema validation.', err);
		reportContentError(schemaValidationMessage(), onError);
		try {
			editor.commands.setContent(emptyDoc(), { emitUpdate: false, errorOnInvalidContent: true });
		} catch (fallbackError) {
			reportDegradation('failed to render the empty fallback document.', fallbackError);
		}
		return;
	}
}

/**
 * The link/image bubble a PRESS should open, or null when there is none.
 *
 * One resolver for the three press paths (`pointerup` on touch, `handleClick`,
 * and the ContextMenu key) plus the selection fallback. It reads the COMPOSED
 * target, not `event.target`: inside a shadow root the raw target is
 * retargeted to the shadow HOST, so `closest(...)` never matched and the whole
 * tiptap click path is inert in that topology. `hover.ts` is on
 * `composedElementFromEvent` for exactly this, so reading raw `event.target`
 * in these three is a divergence visible inside one file.
 *
 * `scoped` says whether to require the target to sit inside this editor's
 * container. It must be set for a listener bound to `document`/`window` (the
 * ContextMenu key in readonly), whose target can be anywhere on the page; it
 * is redundant for the two tiptap `editorProps` handlers, which only ever fire
 * for events inside the view — checking containment on one of them
 * and not the other buys nothing, and neither needs it.
 *
 * `requirePressSection` is the config gate, and it is deliberately OFF for the
 * keyboard path: a section a host restricted to `hover`/`click` is still
 * reachable via the ContextMenu key, and a bubble reachable only by hovering
 * would leave a keyboard user with no route to it at all. A `'selection'`
 * section resolves to no target here (there is no `a`/`img` under the press),
 * so the table/selection fallbacks downstream still run.
 */
function pressBubbleTarget(
	event: Event,
	deps: EditorInstanceDeps,
	opts: { scoped: boolean; requirePressSection: boolean },
	/** The config the caller ALREADY read, when it read one.
	 *
	 * Optional because two of the three press paths have no config in hand; the
	 * ContextMenu key does, because it has to check `menus.enabled` itself before
	 * it is willing to swallow the browser's own menu with `preventDefault()`.
	 *
	 * It exists because that caller used to let this function re-read the getter,
	 * so the key passed the `enabled` gate on one config and was then gated against
	 * another. "Both reads are synchronous today so a swap cannot interleave" was
	 * the justification, and it is the wrong shape: the hazard is not a race but
	 * a DISAGREEMENT, and the natural Svelte implementation of a computed config —
	 * `getMenus: () => menus` over a `$derived` — is exactly the case where they
	 * would disagree. A seam its own callers re-read is not a seam.
	 */
	menusConfig?: EditorMenusConfig
): BubbleTarget | null {
	// `enabled` belongs here rather than at each caller: all three press paths
	// want it, and the touch path lost its own copy when the resolution was
	// extracted — a disabled config would still have opened a bubble on tap.
	// ONE read when the caller has none, and the two decisions both read THAT.
	const menus = menusConfig ?? deps.getMenus();
	if (!menus.enabled) return null;
	const target = resolveBubbleTarget(
		composedElementFromEvent(event),
		opts.scoped ? deps.containerEl : null
	);
	if (!target) return null;
	if (opts.requirePressSection && !sectionOpensOnPress(menus[target.type])) return null;
	return target;
}

/** A tiptap `editorProps` press: already scoped to the view by tiptap, so only
 * the pointer config decides whether it opens. */
const PRESS_IN_VIEW = { scoped: false, requirePressSection: true } as const;

/** The ContextMenu key: bound to `document`, so its target can be anywhere on
 * the page, and the pointer config must not close off the keyboard route. */
const PRESS_ANYWHERE = { scoped: true, requirePressSection: false } as const;

/** The paste/drop/click contract and the content wiring, extracted from
 * `wireEditorInstance` so the constructor call reads as one line and the
 * editorProps behavior is visible (and testable via editorStub.opts) on its
 * own. Only the fields the module sets are typed; the rest keep tiptap's
 * defaults. */
function buildEditorOptions(
	deps: EditorInstanceDeps,
	extensions: EditorOptions['extensions']
): Partial<EditorOptions> {
	const { initialValue, readonly, containerEl } = deps;
	const editorAttributes: Record<string, string> = {
		'aria-multiline': 'true',
		// `||` for the label, not `??`. Per the accessible-name computation an
		// EMPTY `aria-label` contributes nothing AND suppresses the name the
		// content would otherwise supply, so a host that passes `ariaLabel=""`
		// (legal per `types.ts` — it is an optional string) got a surface with no
		// accessible name at all. The `ariaLabelledby` arm already collapsed
		// "absent" to the literal; the two halves now agree, so the empty string
		// takes the same route.
		'aria-label': deps.ariaLabelledby || !deps.ariaLabel ? 'Rich text editor' : deps.ariaLabel
	};
	if (deps.ariaLabelledby) editorAttributes['aria-labelledby'] = deps.ariaLabelledby;
	if (readonly) editorAttributes['aria-readonly'] = 'true';
	const bubble = deps.bubble;
	// A touch tap synthesizes a `click` immediately after `pointerup`, and
	// `preventDefault()` on `pointerup` cannot suppress it — link activation
	// is driven by the click. `handleClick` bails on `detail !== 0` in edit
	// mode and a tap has `detail === 1`, so without this one-shot guard the
	// tap would open the bubble AND follow the link, discarding unsaved
	// edits (the exact outcome `openOnClick: 'whenNotEditable'` prevents).
	// Set on the pointerup that opens the bubble, consumed by the click.
	//
	// **The slot is cleared by a NEW GESTURE, never by a timer.** An earlier
	// shape reset it from a `queueMicrotask` in the `pointerup` listener, on
	// the reasoning that a microtask is "soon enough". It is not: HTML
	// performs a microtask checkpoint whenever the JS stack empties after a
	// listener callback returns, and the compatibility `click` is a SEPARATE
	// dispatch, so the reset always ran BEFORE `handleClick` and the guard was
	// dead in every browser — the tap followed the link, which is the exact
	// outcome the comment above claims to prevent. A `pointerdown` is the one
	// signal that is (a) guaranteed to precede the click it invalidates and
	// (b) independent of whether the browser puts the two dispatches in one
	// task or two, which is not specified.
	let touchBubbleEl: HTMLElement | null = null;
	return {
		element: containerEl,
		extensions,
		contentType: 'json',
		content:
			initialValue && initialValue.trim()
				? parseJsonContent(initialValue, currentContentErrorHandler(deps))
				: '',
		editable: !readonly,
		coreExtensionOptions: { tabindex: { value: readonly ? '0' : undefined } },
		enableContentCheck: true,
		editorProps: {
			attributes: editorAttributes,
			handleDOMEvents: {
				pointerdown: () => {
					// A new gesture invalidates the previous tap's one-shot guard
					// (see the `touchBubbleEl` declaration). This is also the ONLY
					// thing that clears a guard whose click never arrived, so it
					// doubles as the teardown for the pointercancel / element-removed
					// cases a timer would otherwise have covered.
					touchBubbleEl = null;
					return false;
				},
				pointerup: (_view: unknown, event: Event) => {
					if (readonly || (event as PointerEvent).pointerType !== 'touch') return false;
					const target = pressBubbleTarget(event, deps, PRESS_IN_VIEW);
					if (!target) return false;
					// Best-effort only — the click guard below is what actually
					// stops the navigation.
					event.preventDefault();
					touchBubbleEl = target.el;
					bubble.openContextMenu(target.type, target.el);
					return true;
				}
			},
			handlePaste: (_view: unknown, event: ClipboardEvent) => {
				if (readonly) return false;
				return takeImagePayload(event.clipboardData, deps);
			},
			handleDrop: (_view: unknown, event: DragEvent, _slice: unknown, moved: boolean) => {
				// `moved`: tiptap reports a drag WITHIN the document as a drop
				// too, and re-uploading the moved slice's files would be wrong.
				if (readonly || moved) return false;
				return takeImagePayload(event.dataTransfer, deps);
			},
			handleClick: (_view: unknown, _pos: unknown, event: MouseEvent) => {
				// The click that follows a touch tap which already opened the
				// bubble: swallow it so the link is not also followed. Scoped
				// to the guarded element so a real click elsewhere in the same
				// frame still dispatches normally. Resolved through the same
				// `resolveBubbleTarget` as the press paths, so the guard matches
				// the element the tap actually claimed.
				if (touchBubbleEl) {
					const guarded = touchBubbleEl;
					touchBubbleEl = null;
					if (pressBubbleTarget(event, deps, PRESS_IN_VIEW)?.el === guarded) {
						event.preventDefault();
						return true;
					}
				}
				if (!readonly && event.detail !== 0) return false;
				const target = pressBubbleTarget(event, deps, PRESS_IN_VIEW);
				if (!target) return false;
				event.preventDefault();
				bubble.openContextMenu(target.type, target.el);
				return true;
			}
		},
		onUpdate: ({ editor: ed }: { editor: Editor }) => {
			const fn = currentUpdateHandler(deps);
			if (!fn) return;
			callHostCallback('onUpdate handler', () => fn(ed.getMarkdown()));
		}
	};
}

export async function wireEditorInstance(deps: EditorInstanceDeps): Promise<EditorInstance | null> {
	// Local alias `bubble` avoids colliding with the dispatch-target `ctx`
	// vocabulary in actions.ts.
	const { readonly, containerEl, wrapEl, panel, toolbar, find } = deps;
	const bubble = deps.bubble;

	// Fail fast: no container means no editor — skip the ~200KB chunk load.
	if (!deps.isAlive() || !containerEl) return null;

	const [{ Editor }, { createClientExtensions }] = await Promise.all([
		import('@tiptap/core'),
		import('./extensions')
	]);

	if (!deps.isAlive() || !containerEl) return null;

	// `initialValue` goes in so `mayHaveCodeBlock` can decide whether the grammar
	// chunk is needed at all — 124 KB gzip that a document with no code block in
	// it should never download. See `extensions.ts`.
	const extensions = await createClientExtensions({
		withSlash: !readonly,
		initialContent: deps.initialValue
	});
	if (!deps.isAlive()) return null;

	const editorOptions = buildEditorOptions(deps, extensions);
	let editor: Editor;
	try {
		editor = new Editor(editorOptions);
	} catch (error) {
		if (!isContentValidationError(error)) {
			// NO log here, and its removal is the point. `wireEditorInstance`
			// rethrows, `Editor.svelte`'s `.catch` catches it and reports
			// "failed to load the editor bundle" — so one constructor failure used
			// to print TWO differently-worded lines at HTTP-console level, with no
			// de-duplication. `state/defer.ts` names the shape it forbids ("a
			// SECOND report of a thing that was reported") and gives the reason: a
			// failed mount renders the `role="alert"` Retry row, so the console
			// already has one.
			throw error;
		}
		// Same reasoning as the constructor-time `setContent` failure below:
		// the diagnostic goes to the console, the host gets the stable
		// user-facing sentence.
		console.error('Editor: initial content failed schema validation.', error);
		reportContentError(schemaValidationMessage(), currentContentErrorHandler(deps));
		// The retry is guarded because a second failure is a DIFFERENT fault from
		// the first, and the caller's single report for this function ("failed to
		// load the editor bundle") would otherwise be the only description of it —
		// the same "one fault, one sentence" rule the constructor arm above follows.
		//
		// What the guard does NOT do is release anything, and it should not be
		// read as doing so: the first constructor may already have appended its
		// ProseMirror view to the container before it threw, and there is no handle
		// to it here — the assignment never completed. That leftover is a property
		// of the throw, not of the retry, and it is equally present when the retry
		// succeeds.
		try {
			editor = new Editor({ ...editorOptions, content: emptyDoc() });
		} catch (retryError) {
			// Two reports, and both are wanted here: this throw REJECTS
			// `wireEditorInstance`, so the caller logs it, and this is the more
			// specific description of a fault that caller's generic sentence cannot
			// carry. They are different faults, not one fault seen twice — the
			// constructor arm above is the case that was one fault seen twice.
			reportDegradation('failed to render the empty fallback document.', retryError);
			throw retryError;
		}
	}
	const editorOwnerId = `ed-editor-${++editorOwnerUid}`;
	const viewDom = editor.view.dom as HTMLElement | undefined;
	let ownerStamped = false;
	try {
		if (viewDom && typeof viewDom.setAttribute === 'function') {
			viewDom.setAttribute('data-ed-editor-owner', editorOwnerId);
			ownerStamped = true;
		}
	} catch (error) {
		// Best-effort — a host with a frozen or proxied `view.dom` loses the
		// stamp, not the editor. Which is why the READ below fails CLOSED:
		// `ownerStamped` is what makes "the attribute is absent" mean "not mine"
		// rather than "anyone's". See the portal bridge.
		if (import.meta.env.DEV) {
			console.warn('Editor: could not stamp the editor owner attribute.', error);
		}
	}

	// Readonly task checkboxes: tiptap renders native inputs that stay
	// keyboard-focusable when non-editable (Space toggles-then-reverts — a
	// confusing flash with no state change). Disable them instead: out of
	// tab order, announced dimmed, no flash. Content can arrive later via
	// programmatic setJSON, so a childList observer covers replacements;
	// edit mode never installs it. containerEl is defined here (the
	// !containerEl early-return above guards it).
	let taskObserver: MutationObserver | null = null;
	if (readonly && typeof MutationObserver !== 'undefined' && containerEl) {
		const mountRoot: HTMLDivElement = containerEl;
		const disableTaskBoxes = () => {
			try {
				for (const box of mountRoot.querySelectorAll(
					'ul[data-type="taskList"] input[type="checkbox"]'
				)) {
					(box as HTMLInputElement).disabled = true;
				}
			} catch {
				// Detached root — nothing to disable.
			}
		};
		disableTaskBoxes();
		taskObserver = new MutationObserver(disableTaskBoxes);
		taskObserver.observe(mountRoot, { childList: true, subtree: true });
	}

	// The component can unmount in the gap between construction and wiring:
	// a dead host must not keep a live editor (or fire onReady into it).
	if (!deps.isAlive()) {
		// The readonly observer was installed before this guard — release it
		// on the same path, or it outlives the abandoned editor.
		taskObserver?.disconnect();
		taskObserver = null;
		try {
			editor.destroy();
		} catch {
			// Best-effort teardown of an unmounted instance.
		}
		return null;
	}

	// Route slash-palette upload through the host path (so /api/kb/images is
	// not baked into slash) and its failures to this editor's own status UI.
	if (deps.uploadImage) setSlashUploadHandler(editor, deps.uploadImage);
	setSlashErrorHandler(editor, (msg) => deps.showImageStatus(msg));

	// One shared rAF for bubble + toolbar refreshes: selectionUpdate always
	// arrives on a transaction in tiptap, so separate deferreds would schedule
	// two frames (two coordsAtPos + mark-probe passes) per keystroke. Uses the
	// module's `createRafCoalescer` like every other per-frame site; hand-rolling
	// the same pending-flag + cancel pair here is what it exists to prevent. The
	// states' own
	// `*Deferred` helpers stay for rewiring (see internals); the mount path
	// coalesces here so both reads land in the same frame.
	const refreshCoalescer = createRafCoalescer();
	function scheduleUiRefresh() {
		refreshCoalescer.schedule(() => {
			// FIRST, so a consumer that depends on it re-reads against the frame the
			// rest of this block is about to produce — see `caret-tick.svelte.ts`.
			bubble.bumpCaretTick();
			bubble.refreshContextMenu();
			if (!readonly) toolbar.refreshToolbar();
		});
	}
	editor.on('transaction', scheduleUiRefresh);
	editor.on('selectionUpdate', () => {
		// Clears the `outside` reason ONLY. A drag inside the editor is
		// released by `pointerup`, and a `selectionUpdate` mid-drag must not cancel
		// it — which a plain boolean setter could not have expressed.
		bubble.clearSelectionBlock('outside');
		scheduleUiRefresh();
	});
	if (!readonly) {
		// blur keeps the immediate read — it can fire without a transaction.
		editor.on('transaction', find.syncFindState);
		editor.on('blur', () => {
			// Opening a bubble palette is exempt: its trigger's press is
			// preventDefault'd by the bubble, so focus should never leave.
			if (
				isPaletteMenu(panel.openMenu) ||
				bubble.contextLinkOpen ||
				bubble.contextImageAltOpen ||
				bubble.shouldKeepOpenOnBlur
			)
				return;
			// bubble.close() (not a raw null): subordinates die with the bubble.
			bubble.close();
			bubble.blockSelectionMenu('outside');
		});
		toolbar.refreshToolbar();
	}

	function openFindBar() {
		// The toolbar trigger anchors edit mode; wrapEl covers readonly (no
		// trigger) and the degenerate null — an unanchored panel would render
		// at the viewport default instead of near the editor.
		find.open(readonly ? wrapEl : (panel.getFindTrigger() ?? wrapEl));
	}

	/**
	 * The bubble target under the caret, or `null` when there is none to read.
	 *
	 * Named cause, DEV-only breadcrumb: `domAtPos` throws on a detached or
	 * destroyed VIEW, and `resolveBubbleTarget` reads `containerEl` off a DOM that
	 * may have gone with it. Both are recoverable-by-design — the caller falls
	 * through to `bubble.refreshContextMenu()`, which is the correct answer for a
	 * text bubble.
	 *
	 * It still earns a log, because the caller has ALREADY eaten the native menu by
	 * the time this returns null (`e.preventDefault()` on the ContextMenu key runs
	 * page-wide before the target is resolved). So the recovery is not free: the
	 * user gets no browser menu at all, and the only trace is a null return in a
	 * function whose other null answer — "the caret is on ordinary text" — is
	 * entirely normal. Without a breadcrumb those two are indistinguishable.
	 */
	function contextTargetAtSelection(ed: Editor): BubbleTarget | null {
		try {
			const node = ed.view.domAtPos(ed.state.selection.from).node;
			// `asElement`, not `instanceof Element` — see `menu-dom.ts`'s note on
			// realms. In a cross-document editor the test was false for an
			// ordinary image node, so the fallback resolved the context target to
			// the PARAGRAPH and the ContextMenu key over an image opened nothing.
			const element = asElement(node) ?? node.parentElement;
			return resolveBubbleTarget(element, containerEl);
		} catch (error) {
			if (import.meta.env.DEV) {
				console.warn('Editor: could not resolve a context target at the caret.', error);
			}
			return null;
		}
	}

	/**
	 * Whether the press landed in a text field. The three modifier-combo
	 * branches below (Ctrl+K, Alt+Shift+T, Ctrl+F) plus the ContextMenu key
	 * and the portal keydown bridge all need this half of the typing guard.
	 * It tests the composed target, not `e.target` — this listener is
	 * bound to the wrapper in edit mode but to `document` in readonly, and for
	 * the latter the target is retargeted to the shadow HOST inside a shadow
	 * root, so `e.target.closest(...)` never matches.
	 *
	 * ONE local, and all five sites below call it rather than re-deriving the
	 * two lines. A seam its own callers duplicate is not a seam.
	 *
	 * It takes the RESOLVED TARGET rather than the event, which is the half that
	 * was duplicated: three of the five call sites already had the composed
	 * element in hand (the Ctrl+F arm needs it for the foreign-contenteditable
	 * check two lines later, the ContextMenu arm for `pressBubbleTarget`), and
	 * each was re-walking `composedElementFromEvent` — a `composedPath()` walk —
	 * to ask this question a second time. Two of the five still pass the event's
	 * target directly, since they have nothing else to hand it.
	 */
	function inTextField(target: Element | null | undefined): boolean {
		return Boolean(target?.closest?.(TEXT_FIELD_SELECTOR));
	}

	/**
	 * "Is this the Cmd/Ctrl chord for `key`, with no other modifier down?"
	 *
	 * One function for the modifier half of all three bindings, because the POLICY
	 * is worth stating once in a form that reads at a glance: a binding with
	 * `shiftKey` or `altKey` is a DIFFERENT shortcut and must be registered as one
	 * (Ctrl+Shift+F and Ctrl+Alt+F belong to other commands; `Ctrl+Alt+T` is a
	 * host convention on some systems).
	 *
	 * Both accepted modifiers are correct and neither is canonical: macOS binds
	 * Cmd, everything else Ctrl, and browsers deliver whichever the platform uses.
	 * `key` is compared case-insensitively because the arming layout puts Shift on
	 * the physical key, so an uppercase `e.key` is a Shift+K — already excluded by
	 * the modifier test, but the lowercase form is what makes the comparison
	 * robust to a webview that reports it uppercased.
	 */
	function isModCombo(e: KeyboardEvent, key: string): boolean {
		return (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === key;
	}

	function editorKeydown(e: KeyboardEvent) {
		// An IME owns every keystroke while it is composing, including the ones
		// below that call `preventDefault()`. This listener is on `document` (in
		// readonly) or the wrapper, NOT on the ProseMirror view, so the
		// `inOrNearComposition` early return upstream does not apply — and
		// `inTextField()` is no substitute, because the editor's own
		// `contenteditable` is deliberately exempt from it.
		if (isComposing(e)) return;
		// `e.shiftKey` on the `F10` half, because `Shift+F10` is the
		// Windows/Linux convention for this menu and is what a keyboard user on
		// those platforms actually presses. The bare-`F10` test excluded it only
		// because it never looked at the modifier — not because the binding was
		// deliberately narrow. The dedicated `ContextMenu` key covers macOS and
		// the numeric keypad's contextual-menu key on Windows, which is a
		// different key with a different `key` value.
		const contextKey =
			e.key === 'ContextMenu' || (e.key === 'F10' && (e.shiftKey || e.location === 3));
		if (contextKey) {
			// ONE read, and the decision made against THAT. `getMenus` is a live
			// swappable getter (`types.ts` documents the swap as taking effect
			// without a remount), and `pressBubbleTarget` reads it again for its
			// own `enabled` gate — so this call used to pass the gate on one config
			// and then be gated against another. `pressBubbleTarget`'s docstring
			// names this exact split as the hazard it exists to prevent and fixes
			// it INTERNALLY; the caller kept the second read, which made the stated
			// invariant false as written. Both reads are synchronous today so a
			// prop swap cannot interleave — the fix is that the invariant is then
			// true, not merely unobservable.
			const menus = deps.getMenus();
			if (!menus.enabled) return;
			const target = composedElementFromEvent(e);
			if (inTextField(target)) return;
			// **In readonly this listener is on `document`, so the key can come
			// from anywhere on the page**, and the two guards above only cover
			// text fields and a FOREIGN contenteditable. A press on a plain
			// button, a header link or any page chrome passed both, and then
			// `pressBubbleTarget`'s container scoping correctly returned null —
			// so the `?? contextTargetAtSelection(editor)` fallback read the
			// editor's ABANDONED caret and opened its bubble in the middle of
			// the document, while `preventDefault()` below ate the native
			// context menu page-wide for a press that had nothing to do with
			// this editor. Chrome is only chrome when it is not ours; in edit
			// mode the listener is the wrapper, so everything that reaches here
			// IS ours and this is the inert no-op it looks like.
			if (readonly && target && !containerEl?.contains(target)) return;
			const editable = target?.closest?.(CONTENTEDITABLE_SELECTOR);
			if (editable && !containerEl?.contains(editable)) return;
			// No press-section gate here — see `pressBubbleTarget`: the keyboard
			// route to a bubble must not be closed off by the pointer config.
			const contextTarget =
				pressBubbleTarget(e, deps, PRESS_ANYWHERE, menus) ?? contextTargetAtSelection(editor);
			e.preventDefault();
			if (contextTarget) bubble.openContextMenu(contextTarget.type, contextTarget.el);
			else if (typeof editor.isActive === 'function' && editor.isActive('table'))
				bubble.openTableMenu();
			else bubble.refreshContextMenu();
			// Fire-and-forget: the focus lands after a `tick`, so a rejection here
			// can only come from a torn-down tick or a host callback inside
			// `focusContextMenu`. The bubble's own guards already bail in those
			// cases, and there is no status row to put a focus failure into — the
			// cost of logging would be a console line on every teardown race.
			// (The bubble-open paths here are already `preventDefault`ed, so the
			// fallback state is the caret, which the keydown came from.)
			fireAndForget(bubble.focusContextMenu());
			return;
		}
		if (!readonly && isModCombo(e, 'k')) {
			if (inTextField(composedElementFromEvent(e))) return;
			e.preventDefault();
			panel.openMenuForced('link', panel.getTrigger('link'));
			return;
		}
		if (!readonly && e.altKey && e.shiftKey && e.key.toLowerCase() === 't') {
			// Same guard as Ctrl+K above. In edit mode this listener is bound to
			// the wrapper, which CONTAINS the find bar and the link form, so
			// without it `Alt+Shift+T` typed into the find input opened the table
			// bubble mid-query. (The editor's own document is intentionally NOT
			// exempt here — unlike Ctrl+F, this branch has no document-side
			// handling to defer to, and typing in the document is not a reason to
			// swallow a shortcut that a host page may also bind.)
			if (inTextField(composedElementFromEvent(e))) return;
			if (bubble.openTableMenu()) {
				e.preventDefault();
				// Same fire-and-forget contract as the ContextMenu-key branch
				// above, and for the same reason: a focus failure has no status
				// row, and the bubble's guards already handle the torn-down case.
				fireAndForget(bubble.focusContextMenu());
				return;
			}
		}
		if (e.key === 'Escape') {
			// Owned by floating surfaces first (roving handleEscape calls
			// preventDefault): a panel/bubble Escape already closed + refocused,
			// so the document handler must not double-close or fight focus.
			if (e.defaultPrevented) return;
			// Scoped in readonly, because THIS listener is on `document` there
			// (the `keydownTarget` arm below) and so the key can arrive from anywhere
			// on the page. The ContextMenu branch guards with the same
			// `!containerEl?.contains(target)` test, and Ctrl+F with its own
			// two-arbitration block; Escape had neither, so a knowledge-base page's
			// own `<dialog>`, filter input or header link had its Escape silently
			// tear down this editor's find bar, link bubble and panel slot. In EDIT
			// mode the listener is the wrapper, so everything that reaches here IS
			// ours and this is the inert no-op it looks like.
			if (readonly) {
				const t = composedElementFromEvent(e);
				if (t && !containerEl?.contains(t)) return;
			}
			// bubble.close() (not a raw null): palettes and the shared link form
			// are subordinates that must die with the bubble.
			bubble.close();
			panel.closeMenu();
		}
		// Plain Ctrl/Cmd+F only: Ctrl+Shift+F / Ctrl+Alt+F belong to other
		// commands (IDE-style project search, locale input) and must keep
		// their native behavior.
		if (isModCombo(e, 'f')) {
			// Never hijack browser find from another input: form fields and
			// foreign contenteditables keep their native find. The editor's
			// own document is exempt — it is contenteditable too, and matching
			// it here made Ctrl+F unreachable with the caret in the text
			// (edit mode binds on the wrapper that contains the editor). That
			// exemption is why the second check below exists rather than a call
			// to `isTypingTarget`; the selector lists themselves are shared with
			// it (see roving.ts) so the FLAVORS cannot drift.
			const t = composedElementFromEvent(e);
			if (inTextField(t)) return;
			const foreignEditable = t?.closest?.(CONTENTEDITABLE_SELECTOR) as HTMLElement | null;
			if (foreignEditable && !containerEl?.contains(foreignEditable)) return;
			// Readonly binds on `document` (shortcuts must work wherever focus
			// sits), so two readonly editors on one page would both answer a
			// single Ctrl+F. A press inside another editor's wrap belongs to
			// that instance — ignore it here (body/chrome focus still opens
			// this editor's bar; the other instance ignores us symmetrically).
			//
			// NO `try` around this, which the module's rule about swallowed catches
			// earns twice over. `closestEditorWrap` has its own internal catch and
			// cannot throw, and its body did the OPPOSITE of the two guarded lines
			// above it: those only claim ownership for a chrome press
			// (`!otherWrap`), while the catch claimed it unconditionally, so the one
			// input that could not happen was
			// also the one that would have let two editors both own the key.
			if (readonly) {
				const otherWrap = closestEditorWrap(t);
				if (otherWrap && wrapEl && otherWrap !== wrapEl) return;
				if (!otherWrap && lastReadonlyEditor && lastReadonlyEditor !== editor) return;
				if (!otherWrap) lastReadonlyEditor = editor;
			}
			e.preventDefault();
			openFindBar();
		}
	}
	// Readonly shortcuts must work wherever focus sits → document; while
	// editing, the wrapper covers the toolbar + panels + document (the
	// container alone misses toolbar/panel focus). Union-typed target loses
	// the mapped `keydown` overload, hence the EventListener casts.
	// containerEl is defined here: the !containerEl early-return above guards it.
	const keydownTarget: Document | HTMLDivElement = readonly
		? document
		: ((wrapEl ?? containerEl) as HTMLDivElement);
	// ONE `AbortController` for the four global listeners below, aborted by
	// `teardown`. The hand-mirrored version was the one place in the module where
	// the two halves had to repeat an option verbatim: `pointerdown`/`focusin` on
	// `document` and the portal `keydown` are all capture-phase, so `true` had to
	// appear in the add AND in the remove for each — and `rememberReadonlyOwner` is
	// a `let` that is only assigned inside an `if (readonly)`, so the removal block
	// had to re-narrow it to null before touching the document. A signal makes the
	// two halves the same statement and drops the narrowing to a `if (readonly)`
	// that only owns the `lastReadonlyEditor` bookkeeping, which is real state and
	// still needs it.
	const listeners = new AbortController();
	keydownTarget.addEventListener('keydown', editorKeydown as EventListener, {
		signal: listeners.signal
	});
	// `const` inside the `if`, not a `let` outside it: the signal owns the
	// removal, so the teardown does not re-narrow this to null, and an outer
	// `let` with its initializer has nothing to do.
	if (readonly) {
		const rememberReadonlyOwner = (event: Event) => {
			if (closestEditorWrap(composedElementFromEvent(event)) === wrapEl) {
				lastReadonlyEditor = editor;
			}
		};
		document.addEventListener('pointerdown', rememberReadonlyOwner, {
			capture: true,
			signal: listeners.signal
		});
		document.addEventListener('focusin', rememberReadonlyOwner, {
			capture: true,
			signal: listeners.signal
		});
	}
	// Body-portalled surfaces (the code-block language menu renders at
	// document.body, outside the wrapper) never see the wrapper listener.
	// The slash popup keeps DOM focus in the editor so it is already covered;
	// this bridge covers the language menu only: Ctrl+F there re-opens the
	// editor find instead of falling through to browser find. Escape stays
	// owned by the menu itself (its shared floating-menu contract refocuses
	// the trigger); edit mode is the only mode with the menu, so readonly
	// (document-bound above) needs no bridge. Removed on teardown below.
	// `const` inside the `if`, for the same reason as `rememberReadonlyOwner`
	// above: the signal owns the removal.
	//
	// `ownerStamped` is part of the guard because whether the stamp LANDED
	// decides whether this bridge can work at all: an editor that could not stamp
	// would install a document listener whose every invocation is a guaranteed
	// no-op, since the read below fails closed. Best-effort at the write,
	// fail-closed at the read.
	if (!readonly && ownerStamped) {
		const portalKeydown = (e: KeyboardEvent) => {
			if (!isModCombo(e, 'f')) return;
			const t = composedElementFromEvent(e);
			const menu = t?.closest?.('.code-lang-menu') as HTMLElement | null;
			if (!menu) return;
			const owner = menu.getAttribute('data-ed-editor-owner');
			// FAIL CLOSED, and the asymmetry with the write above is the whole
			// point. The stamp is best-effort (`ownerStamped`), so "the attribute is
			// absent" is a reachable state with two very different meanings: this
			// editor never stamped (the attribute is missing because nothing wrote
			// it) or SOME OTHER editor stamped and the value did not survive. Under
			// the old `if (owner && owner !== editorOwnerId) return`, an absent
			// attribute let EVERY mounted editor's bridge claim Ctrl+F from that
			// menu — so two editors on one page both opened a find bar, which is a
			// cross-instance misfire rather than the lost `preventDefault` a
			// fail-open fallback would have cost.
			//
			// The cost of failing closed here is the mirror image and much cheaper: an
			// editor that could not stamp simply does not bridge Ctrl+F out of a
			// portalled menu. The user gets the browser's own find, and nothing
			// happens twice.
			if (owner !== editorOwnerId) return;
			if (inTextField(t)) return;
			e.preventDefault();
			e.stopPropagation();
			openFindBar();
		};
		document.addEventListener('keydown', portalKeydown as EventListener, {
			capture: true,
			signal: listeners.signal
		});
	}

	let current: Editor | null = editor;
	let tornDown = false;
	// `liveEditor(current)` is the last operand: the instance can be non-null
	// after teardown, so the liveness check is load-bearing.
	const alive = () => deps.isAlive() && liveEditor(current) !== null;
	const teardown = () => {
		if (tornDown) return;
		tornDown = true;
		refreshCoalescer.destroy();
		taskObserver?.disconnect();
		taskObserver = null;
		setSlashUploadHandler(editor, null);
		setSlashErrorHandler(editor, null);
		// Releases the keydown pair, both capture-phase `rememberReadonlyOwner`
		// listeners and the portal keydown, in one statement. `abort()` is
		// synchronous and idempotent, and it cannot miss a listener the way a
		// hand-written removal can.
		listeners.abort();
		if (readonly && lastReadonlyEditor === editor) lastReadonlyEditor = null;
		current = null;
		// Guarded, like the abandoned-instance teardown above: the same call on
		// the same kind of object, and a throw here would abort the rest of the
		// host's teardown (`Editor.svelte` fans out to the whole state graph from
		// here). One policy, both sites.
		try {
			editor.destroy();
		} catch {
			// Best-effort teardown of an instance the host already tore down.
		}
	};
	try {
		deps.onReady?.({
			getJSON: () => {
				const cur = current;
				if (!alive() || !cur) return '';
				return cur.isEmpty ? '' : JSON.stringify(cur.getJSON());
			},
			getMarkdown: () => {
				const cur = current;
				return alive() && cur ? cur.getMarkdown() : '';
			},
			setJSON: (json) => {
				const cur = current;
				if (alive() && cur) safeSetContent(cur, json, currentContentErrorHandler(deps));
			}
		});
	} catch (error) {
		teardown();
		throw error;
	}

	return { editor, teardown };
}
