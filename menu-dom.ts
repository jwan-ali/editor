// DOM→caret helpers for the context-menu registry actions — extracted from
// editor-menus.ts so the config/registry file stays data-only (same split as
// table-handles.ts: logic beside its Svelte renderer).
//
// The link/image actions act on the hovered element, not the caret — the
// caret is wherever the user last clicked, so place it on the element first.
// posAtDOM(el, 0) lands at the element's start; for a link that is the mark
// boundary, which `marksAt` includes, so extending the mark range covers it.

import type { Editor } from '@tiptap/core';

/** Anchor → document position, or null when detached. Shared by both helpers
 * so the posAtDOM try/catch lives once. Any throw maps to null: ProseMirror
 * surfaces detached-anchor failures as RangeError today, but other error
 * types from a stale anchor must degrade to the same silent no-op (the call
 * sites already DEV-warn) rather than crash the click. */
function posOfElement(editor: Editor, el: HTMLElement): number | null {
	try {
		return editor.view.posAtDOM(el, 0);
	} catch {
		return null;
	}
}

/** The `.tiptap-wrap` that owns `el`, or null when `el` is on page chrome
 * outside every editor. Deliberately NOT `mountFromElement`: that one answers
 * "where do I mount a transient node" and falls back to `document.body`,
 * whereas this one answers "which editor instance does this press belong to"
 * and must report null for a body/chrome press so the owning instance can
 * claim it. One home so the readonly Ctrl+F owner check and the
 * pointerdown/focusin owner latch cannot drift — each spelling
 * `closest('.tiptap-wrap')` out is how they did drift. */
export function closestEditorWrap(el: Element | null | undefined): HTMLElement | null {
	try {
		return el?.closest<HTMLElement>('.tiptap-wrap') ?? null;
	} catch (error) {
		if (import.meta.env.DEV) console.warn('Editor: wrap lookup failed.', error);
		return null;
	}
}

/** Shadow-root-safe mount for transient nodes owned by a plain element
 * (LinkForm's open-link anchor, which owns no editor accessor by design):
 * the editor's `.tiptap-wrap` when present, else the shadow root, else body.
 * Single home so element-owned mounts share the rule with `editorMount`
 * below instead of hand-mirroring it. Null on the server. */
export function mountFromElement(
	el: Element | null | undefined
): HTMLElement | DocumentFragment | null {
	if (!el || typeof document === 'undefined') return null;
	try {
		const wrap = el.closest<HTMLElement>('.tiptap-wrap');
		if (wrap) return wrap;
		const rootNode = el.getRootNode?.() as ShadowRoot | Document | null;
		if (rootNode instanceof ShadowRoot) return rootNode;
	} catch {
		// Detached element — fall through to the last-resort ladder.
	}
	// `lastResortMount`, NOT a bare `document.body`: this function returned the
	// body directly while `editorMount`'s own `catch` two dozen lines below did
	// the same thing, and `lastResortMount`'s docstring enumerates exactly these
	// sites as the reason it exists. Both were written out by hand and both were
	// missing the ladder's one rule — that the ABSENCE of a body is a give-up
	// (`null`), not a fallback — so both returned a `HTMLElement` the type says
	// cannot be null while the SSR branch above can. Value-identical today;
	// this is the drift the seam was written for.
	return lastResortMount(null);
}

/**
 * The last-resort mount, and the one rule about what happens when there is none.
 *
 * Every transient node in the module — the clipboard's fallback textarea, the
 * file picker's `<input>`, the open-in-new-tab anchor, the slash popup, the
 * code-language menu — needs somewhere to live that is not the element it is
 * attached to, and all of them answer "and if even that fails?" by writing
 * `?? document.body` and then re-checking the result — five sites, in two
 * spellings, which is the same rule written out twice.
 *
 * The rule is: **the document body is the last resort, and its ABSENCE is a
 * give-up, not a fallback.** `document.body` is `null` before the parser reaches
 * it and `undefined` when there is no document at all (SSR), so `?? document.body`
 * does not by itself produce a usable node — every such caller has to test the
 * result afterwards and bail, and the two bail idioms are `false` and
 * `Promise.resolve(null)`: the same answer to "I could not mount this" in two
 * vocabularies.
 *
 * One function owns the whole ladder, so a caller passes what it has and gets
 * `null` — meaning "cannot mount" — or a real target. The `DocumentFragment` arm
 * is load-bearing for the shadow-root case: inside a shadow root `document.body`
 * is the WRONG answer (the node would render outside the tree the host owns), so
 * `mountFromElement` returns the `ShadowRoot` and this must pass it through
 * untouched rather than prefer body.
 */
export function lastResortMount(
	preferred: HTMLElement | DocumentFragment | null | undefined
): HTMLElement | DocumentFragment | null {
	if (preferred) return preferred;
	if (typeof document === 'undefined') return null;
	// Explicitly typed rather than inferred: `document.body` is typed
	// `HTMLElement`, and this function's null case has to be reachable from the
	// `document === undefined` branch above, which the compiler cannot see.
	return document.body ?? null;
}

/** Shadow-root-safe mount for transient nodes (clipboard textarea, picker
 * input, new-tab anchor): the editor's `.tiptap-wrap` when present, else the
 * shadow root, else body. Single home so `editor-menus.ts` and
 * `slash-command.svelte.ts` cannot drift. Null on the server. */
export function editorMount(editor: Editor): HTMLElement | DocumentFragment | null {
	if (typeof document === 'undefined') return null;
	try {
		const viewDom = editor.view.dom;
		return mountFromElement(viewDom);
	} catch {
		// Detached view — fall through to the last-resort ladder. See
		// `mountFromElement` for why this is `lastResortMount(null)` and not a
		// bare `document.body`.
		return lastResortMount(null);
	}
}

/**
 * Mount `anchor` in `container`, click it, and ALWAYS take it back out.
 *
 * ONE home for the "transient anchor" pattern, which two helpers had each
 * written out: the context menu's Open action and the markdown download. The
 * anchor is attached rather than detached because older Safari/WebKit ignores
 * clicks on nodes outside the document, so the two halves cannot be separated.
 *
 * **The removal goes in `finally`, and that is the point of the seam.** A
 * `click()` that throws before the release line leaves a live
 * `<a target="_blank">` — or a live `download` anchor — mounted in the caller's
 * container with nothing to clean it up. Actions are documented as
 * throwable (`runContextAction` catches and logs them), so this is reachable
 * rather than theoretical.
 *
 * A null/undefined `container` DEFAULTS TO `document.body`, which is what both
 * callers' own docstrings say; pass the container explicitly from inside a
 * shadow root, or the anchor lands in the light document instead of the root
 * that asked for it. `false` is returned only when there is no body at all —
 * the head-phase SSR case, where there is nowhere to mount to.
 *
 * That default is `lastResortMount`'s to decide, not this function's. It used to
 * re-spell it as `container ?? (typeof document === 'undefined' ? null :
 * document.body)`, which is the hand-written `?? document.body` that
 * `lastResortMount`'s own docstring enumerates as the thing it replaced —
 * `mountFromElement` was migrated off that spelling and this one was left, so the
 * module had two answers to "where does a transient anchor go when there is no
 * container" and a third edit to either could change one and not the other.
 *
 * Returns whether the click was dispatched.
 */
export function clickTransientAnchor(
	anchor: HTMLAnchorElement,
	container: HTMLElement | DocumentFragment | null | undefined
): boolean {
	const target = lastResortMount(container);
	if (!target) return false;
	target.appendChild(anchor);
	try {
		anchor.click();
		return true;
	} finally {
		anchor.remove();
	}
}

/**
 * `value` as an `Element`, or `null` — ACROSS REALMS.
 *
 * `instanceof` compares against a specific realm's constructor, so for a node
 * owned by another document (an `<iframe>`, or a second `window` in a test) it
 * is `false` even though the node is a perfectly ordinary element. This module
 * supports that topology: `table-handles.ts` names a cross-realm table cell as a
 * supported case, and `mount-editor.ts`/`composedElementFromEvent` exist to
 * cross shadow boundaries — so a realm is a supported kind of boundary, not a
 * theoretical one.
 *
 * Three sites answer a cross-realm node with a silently-wrong VALUE rather than
 * an exception, which is what makes it worth one helper:
 *
 *  - `eventInsideContainer` returned **false for a move genuinely inside the
 *    container**, so the window-level pointer gate stopped tracking an editor
 *    living in another document;
 *  - `bubbleFocusLatch` **always cleared** on `focusout`, because
 *    `relatedTarget instanceof Node` was false for a foreign node;
 *  - `composedElementFromEvent` walked the path and found nothing, then fell
 *    through to `null`.
 *
 * `instanceof` is kept as the FIRST test: it is the cheap one, and it is what
 * narrows the type for the checker. The duck-type is the fallback, and it tests
 * for a capability rather than a constructor — `nodeType === 1` is ELEMENT_NODE
 * per the DOM spec, and it holds in every realm because it is a number on the
 * node, not an identity comparison.
 */
export function asElement(value: unknown): Element | null {
	if (typeof Element !== 'undefined' && value instanceof Element) return value;
	if (isDomNode(value) && (value as Node).nodeType === 1) return value as Element;
	return null;
}

/** {@link asElement} for any node type — see its note on realms. */
export function asNode(value: unknown): Node | null {
	if (typeof Node !== 'undefined' && value instanceof Node) return value;
	return isDomNode(value) ? (value as Node) : null;
}

/**
 * A realm-independent "is this a DOM node" test.
 *
 * Deliberately NOT a constructor check, and deliberately narrow: `nodeType` is
 * the one property every DOM implementation exposes on `Node`, it is a NUMBER
 * (so it survives a cross-realm boundary, where `instanceof` does not), and
 * checking for it cannot be satisfied by a plain object that merely looks like
 * an element in some other way.
 */
function isDomNode(value: unknown): value is Node {
	return (
		typeof value === 'object' &&
		value !== null &&
		typeof (value as Node).nodeType === 'number' &&
		typeof (value as Node).nodeName === 'string'
	);
}

export function composedElementFromEvent(event: Event): Element | null {
	const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
	for (const item of path) {
		const el = asElement(item);
		if (el) return el;
	}
	const target = asElement(event.target);
	if (target) return target;
	return asNode(event.target)?.parentElement ?? null;
}

/**
 * Is this event's target inside `container`? The cheap gate for a pointer
 * listener bound to `window` (or `<svelte:window>`), which sees every move on
 * the page and must not pay `composedPath()` plus a `closest` walk to reject one.
 *
 * **`e.target` alone is not enough, and that is the whole reason this exists.**
 * A composed `pointermove` from inside a shadow root is RETARGETED to the shadow
 * HOST by the time a `window` listener sees it — `target` resolves against the
 * tree the listener is attached to — so `container.contains(e.target)` is false
 * for every in-editor move when the editor itself lives in that root, which is a
 * topology this module supports. It cannot be wrong in the other direction: a
 * node in a different tree is genuinely not inside `container`.
 *
 * The argument is not the same at a listener INSIDE the tree, so this is not
 * "always use the composed path": there `e.target` is the real node and
 * `contains` answers correctly. It is "on a window-bound listener, accept
 * `e.target` and fall back" — one `contains` for the common same-document move,
 * and an allocation only when the cheap test says no.
 */
export function eventInsideContainer(container: Element, event: Event): boolean {
	// `asNode`, not `instanceof Node`: the guard that tells the checker the target
	// is a node is the same test that is false for a node from another
	// document, so it answers FALSE for a move genuinely inside the
	// container — a silently-wrong value, not an exception. "A DOM event's target
	// is always a Node or null" is true and silent about realm.
	const raw = asNode(event.target);
	if (raw && container.contains(raw)) return true;
	// Cannot be wrong in the other direction either: a false accept needs
	// `composedElementFromEvent` to resolve to something the container holds, which
	// means the event did originate inside it.
	return container.contains(composedElementFromEvent(event));
}

/** A resolved link/image press target, with the section that owns it. The
 * shape `ContextMenuState#openContextMenu` takes, so no call site rebuilds it. */
export type BubbleTarget = { type: 'link' | 'image'; el: HTMLElement };

/**
 * Which link/image does this target resolve to, and does it belong to
 * `container`?
 *
 * ONE home because four call sites each answered it themselves, two ways, and
 * the two ways disagree. The `a`-then-`img` order is the answer three of them
 * already gave (`hover.ts`, `handleClick`, and the touch guard): for a link
 * mark spanning an image — `<a href><img></a>`, which `extendMarkRange` can
 * produce and `applyLink` on an image selection will — the press activates the
 * LINK, so the link bubble is the one that belongs to it. The sites that used
 * a combined `closest('a, img')` got the NEARER match instead, so the same
 * linked image opened the **image** bubble on touch and via the ContextMenu
 * key, and the **link** bubble on a mouse click.
 *
 * `container` scopes the answer: a press on page chrome resolves to that
 * chrome's own links, which this editor must not open a bubble for. Pass null
 * to skip the scoping.
 */
export function resolveBubbleTarget(
	target: Element | null | undefined,
	container?: Element | null
): BubbleTarget | null {
	if (!target) return null;
	let link: Element | null;
	let img: Element | null;
	try {
		link = target.closest('a');
		img = target.closest('img');
	} catch {
		return null;
	}
	const el = (link ?? img) as HTMLElement | null;
	if (!el) return null;
	if (container && !container.contains(el)) return null;
	return { type: link ? 'link' : 'image', el };
}

/**
 * The deepest focused element, descending through open shadow roots.
 *
 * `document.activeElement` is only ever the shadow HOST once focus crosses into
 * a shadow tree, so every `contains(activeElement)` test in that topology is
 * false. That breaks two things this module owns: `focusPanelOnOpen` (a
 * keyboard-opened panel never receives focus, so arrows/Home/End are dead) and
 * `deferDocumentRefocus` (it always early-returns, so the caret is never
 * reclaimed). Roving is NOT a third casualty — `handleMenuKeys` reads
 * `e.target` first and only falls back here, and `roveFocus` takes its origin
 * as a PARAMETER, so neither needs a document read of its own — do not add one
 * here on the theory that this file already has one.
 *
 * The seam exists for the same reason `composedElementFromEvent` above does:
 * the module's portability contract is shadow-root-aware throughout, and these
 * six call sites were the ones that read the ambient document. The loops are
 * bounded by nesting depth, and each hop has to be guarded — a closed root
 * stops reporting.
 *
 * The bound is a SAFETY net, not a policy: a real document nests a handful of
 * shadow roots deep, and each hop strictly descends (`shadowRoot.activeElement`
 * is inside `el`), so 32 is far past anything legitimate while still bounding
 * the loop against a synthetic `shadowRoot` that reports itself forever.
 */
const MAX_SHADOW_HOPS = 32;

export function composedActiveElement(): Element | null {
	if (typeof document === 'undefined') return null;
	let el: Element | null = document.activeElement;
	// `shadowRoot` is null for a closed root and for every light-DOM element,
	// so this terminates on the first hop in the common case.
	for (let hops = 0; el?.shadowRoot?.activeElement && hops < MAX_SHADOW_HOPS; hops++) {
		el = el.shadowRoot.activeElement;
	}
	return el;
}

/** Shadow-root-safe `elementFromPoint`. `container` narrows the root the
 * lookup runs against (a link in a shadow root must be hit-tested through that
 * root, not the outer document); omit or pass null to use the ambient document.
 * `null` is also the answer when there is no layout at all (SSR/jsdom) — every
 * caller must have a null-tolerant branch, which both current ones do. */
export function elementFromPointFor(
	container: Element | null | undefined,
	clientX: number,
	clientY: number
): Element | null {
	if (typeof document === 'undefined') return null;
	try {
		return hitTestRoot(container)?.elementFromPoint(clientX, clientY) ?? null;
	} catch {
		return null;
	}
}

/**
 * Whether a hit test is AVAILABLE at all, resolved exactly the way
 * `elementFromPointFor` resolves one.
 *
 * A caller needs this to tell "no hit test exists" (jsdom, SSR — fall back to a
 * rect scan) apart from "the hit test ran and missed" (the honest answer is
 * "no cell"). `table-handles.pointerToCell` is the caller, and answering the
 * question any other way is the trap this exists to close: a bare
 * `typeof document.elementFromPoint === 'function'` is the one root
 * `elementFromPointFor` does NOT prefer, so a host that polyfills
 * `ShadowRoot.prototype.elementFromPoint` alone gets a working hit test from
 * `elementFromPointFor` and still pays a forced layout plus rows×cells rect
 * reads, per `pointermove`, to return the same answer.
 *
 * Kept as a separate export rather than a sentinel from `elementFromPointFor`,
 * because "null because nothing was there" and "null because nothing could look"
 * are different answers and the caller acts on them differently.
 */
export function canHitTestFromPoint(container: Element | null | undefined): boolean {
	if (typeof document === 'undefined') return false;
	try {
		return hitTestRoot(container) !== null;
	} catch {
		return false;
	}
}

/** The root `elementFromPointFor` would query: the container's own tree when it
 * has the method, else the ambient document. `null` when neither does. */
function hitTestRoot(
	container: Element | null | undefined
): (Document & { elementFromPoint?: typeof document.elementFromPoint }) | null {
	// Called as a METHOD by the caller, never `.bind(root)`. Both
	// `elementFromPoint` implementations need their receiver (`document` throws
	// "Illegal invocation" without it), and a method call supplies it — while
	// `.bind` allocated two closures per hit test, on a per-`pointermove` path
	// reached from `hover.ts` (`hitTest`, called from its two `hitTest` call
	// sites) and `table-handles.ts` (1).
	const root = container?.getRootNode?.() as Document | ShadowRoot | null | undefined;
	const host = root as
		(Document & { elementFromPoint?: typeof document.elementFromPoint }) | null | undefined;
	if (host && typeof host.elementFromPoint === 'function') return host;
	if (typeof document.elementFromPoint === 'function') return document;
	return null;
}

/** Whether `el` is no longer in the document. One home for the check,
because the two spellings differ on the case that matters: a missing
`isConnected` (a test double, a partial host polyfill). Treat it as
"attached" — the safe default, since every caller uses this to *skip* work. */
export function isDetached(el: { isConnected?: boolean } | null | undefined): boolean {
	return typeof el?.isConnected === 'boolean' && !el.isConnected;
}

/**
 * Watch `el`'s size, and hand back the release. The one ResizeObserver idiom.
 *
 * Three sites answer this — `typeof ResizeObserver === 'undefined'`
 * guard, construct, `observe(el)`, `disconnect()` on teardown — and the identity
 * re-check ("is this still the element I own?") has to travel with them, because a
 * `ResizeObserver` fires on a detached node too and an
 * `$effect` cleanup can run after a re-init has already bound a new observer.
 * **Guard and release are the pair:** the observer outliving the binding it was
 * made for measures a node nothing reads, and in `ContextBubble`'s case cancels a
 * coalescer that belongs to the newer effect run.
 *
 * So the guard and the release are INEXPRESSIBLE to get wrong separately — a
 * caller passes the element and gets one function back, and there is no way to
 * construct an observer here and tear it down somewhere else. That is the same
 * argument as `listenOnVisualViewport` below, which closed the same leak for
 * listeners: the capture is only load-bearing if the release is bound to it.
 *
 * **`observe` returns a no-op when `ResizeObserver` is absent** rather than
 * throwing, so a caller in an environment without one (jsdom, an old webview)
 * needs no guard of its own. `extraTargets` covers the content-observing case —
 * `Editor.svelte` watches the scroll container AND its first child, because a
 * box whose content grows without the box changing is the case a container-only
 * observer misses entirely.
 *
 * The callback receives the element, so an identity re-check reads as
 * `if (openPanelEl === observed) …` rather than closing over a variable the
 * observer and the binding could disagree about.
 *
 * GENERIC over the element type, and that is load-bearing rather than decorative:
 * both callers need the concrete subtype inside the callback — `positionPanel`
 * and `scheduleMeasure` take `HTMLDivElement`, and a callback typed `(el: Element)`
 * would make every one of them cast at the call site, which is precisely the
 * re-declaration `observeSize` exists to remove. Passing the element in also means
 * the callback cannot be handed a different node than the one observed.
 */
export function observeSize<T extends Element>(
	el: T | null | undefined,
	callback: (observed: T) => void,
	extraTargets: readonly Element[] = []
): () => void {
	if (!el || typeof ResizeObserver === 'undefined') return () => {};
	const ro = new ResizeObserver(() => callback(el));
	ro.observe(el);
	for (const target of extraTargets) ro.observe(target);
	// Idempotent: an `$effect` cleanup can run after the teardown already
	// disconnected (the `ro = null` arm in `Editor.svelte`'s version existed for
	// exactly that), and `disconnect` on an already-disconnected observer is a
	// no-op in every engine — but the latch makes the double-release harmless by
	// construction rather than by specification.
	let released = false;
	return () => {
		if (released) return;
		released = true;
		ro.disconnect();
	};
}

/**
 * `focusedChain(editor)` — the module's ONE spelling of it, and the seam that
 * makes the focus policy greppable.
 *
 * tiptap's `focus` command defaults to `scrollIntoView: true`, so a bare
 * `chain().focus()` scrolls the caret back into view. That is right for a command
 * the user just asked for and wrong for a reclaim: `focusEditor` is the single
 * site that passes `false`, on the policy this module states at length — that
 * returning the caret is not the same request as showing the user where it is.
 *
 * **A policy stated once and spelled out at every call site is not a policy:**
 * exactly one of them said `false`, and no reader can tell which was the
 * intentional scroll and which are the default nobody thought about.
 * `focusedChain(editor, false)` is the reclaim
 * and `focusedChain(editor)` is the command, so the difference is an argument at
 * the call site rather than a comment somebody has to go and find.
 *
 * Deliberately NO count beside this, for the reason `editor-menus.ts` states about
 * its own lookup list: a number has to be re-derived every time a site moves, and
 * the one written here went stale the moment a call site was refactored — which is
 * the fence's own subject, so a stale number beside the fence was doubly wrong.
 *
 * Returns tiptap's chain, so the rest of the command sequence composes as it
 * always did; the focus command's options are the only thing no longer
 * implicit. `import type` only, so this costs the `pure.ts` path nothing.
 */
export function focusedChain(editor: Editor, scrollIntoView = true): ReturnType<Editor['chain']> {
	return editor.chain().focus(undefined, { scrollIntoView });
}

/**
 * `focusedChainIfFocused(editor)` — the module's THIRD focus policy, beside the
 * two above, and the reason the fence for them had to be widened rather than
 * satisfied.
 *
 * `focusedChain(editor)` and `focusedChain(editor, false)` differ about whether to
 * SCROLL. This one differs about whether to take focus AT ALL: an upload that
 * finishes after the user has clicked away must not yank the caret back into the
 * document they left. So the chain is focused only when the editor still holds
 * focus, and returned unfocused otherwise.
 *
 * **A third policy written inline is invisible to a fence that greps for the
 * first two:** `editor.isFocused !== false ? chain.focus() : chain`, hand-written
 * against a local `chain`, reads as nothing to `focusedChain`, so the fence below
 * reports zero offenders while three sites sit outside its seam. Modelling it as
 * a NAMED policy is the only repair: exempting the site would leave the fence
 * honest and the module not.
 *
 * The `!== false` is deliberate and is `upload.ts`'s: a test double with no
 * `isFocused` must be treated as focused, so the default (`true`) is the side
 * that preserves the SHIPPED behaviour. `focusedChain`'s `!== true` for
 * `readonlySafe` is the opposite default, and both are load-bearing in their own
 * place.
 */
export function focusedChainIfFocused(editor: Editor): ReturnType<Editor['chain']> {
	if (editor.isFocused === false) return editor.chain();
	return focusedChain(editor);
}

/** `window.visualViewport`, read ONCE, for a listener pair that must add and
 * remove on the SAME object.
 *
 * Mobile browsers REPLACE the `VisualViewport` object when the keyboard opens
 * or the URL bar collapses, so re-reading `window.visualViewport` at teardown
 * targets a different object than the one the listener went on and leaks it —
 * along with every handler it still holds. Three sites attach a pair, so the
 * contract needs ONE place to be seen — two carried the reasoning as a local
 * comment over their own `const` and one had no comment at all. What is shared
 * is the CAPTURE, and that is the half that leaks.
 *
 * No count is written beside this on purpose. It used to say "Four sites", name a
 * per-site breakdown of event sets and handler shapes, and describe a
 * `resize`-only caller that does not exist: all three sites take the default
 * event set, so `listenOnVisualViewport`'s `events` parameter has no live consumer
 * at all. A stale count beside a "these are all of them" claim is worse than no
 * count — `editor-menus.ts` records the same hazard on its own side ("no count is
 * written beside this: one did, it was wrong within a few changes"), and
 * `docs/details/editor-focus.md` already said "Three sites", so the code and the
 * doc disagreed while this read as the authority.
 *
 * `null` is a real answer, not a failure: no `window` (SSR), or no
 * `visualViewport` (every engine outside the mobile set).
 *
 * **MODULE-PRIVATE, and that is a fence decision rather than a tidiness one.**
 * Exporting it told callers to "add conditionally and remove from the same
 * captured value" — an instruction {@link listenOnVisualViewport} exists to make
 * unnecessary, because a caller who follows it hand-writes the add and the remove
 * as separate statements and the second is the half that leaks. An export is a
 * second way in, and this docstring is the place the reasoning has to live for
 * the export to have been defensible.
 *
 * `menu-dom.test.ts` bans the call outside this file BY NAME — deliberately, since
 * the name is what a re-introducing edit writes — and also proves the export is
 * not there. */
function captureVisualViewport(): VisualViewport | null {
	if (typeof window === 'undefined') return null;
	return window.visualViewport ?? null;
}

/**
 * Attach `handler` to the visual viewport and hand back the release.
 *
 * {@link captureVisualViewport}'s capture, paired with its own removal.
 * **A capture without its pairing is half a fix:** the capture is extractable on
 * its own, and then every call site writes the add and the remove as separate
 * statements — which is the half that actually leaks, because the object it must
 * remove from is the one it captured, and nothing about writing the two halves
 * far apart in the file forces them to agree. This makes the leak
 * inexpressible rather than merely documented: there is no way to add here and
 * remove from a later `window.visualViewport`.
 *
 * `events` is per-surface because that part is a real UX decision — but NO caller
 * narrows it today. All three take the default `resize` + `scroll`, so the
 * parameter is currently a seam with no consumer. It is kept because narrowing it
 * is a plausible future edit (a code-block highlight that only cares about `resize`
 * is the obvious one) and because removing it would make that edit a signature
 * change at three sites rather than an argument. What is NOT kept is a docstring
 * claiming a narrowing caller exists today.
 *
 * Two of the three sites ALSO register a plain `window.resize` bridge, which stays
 * that surface's own listener: this only owns the viewport half, because the window
 * is not replaced on mobile. That is also why the handler is typed `EventListener`
 * rather than `() => void` — those two share ONE handler between this and the
 * window listener, and it reads the event. A `() => void` parameter would reject
 * them; TypeScript accepts the parameterless handler the third site passes in the
 * other direction.
 *
 * The returned release is idempotent and safe when there was no viewport, so a
 * teardown path needs no guard of its own.
 */
export function listenOnVisualViewport(
	handler: EventListener,
	events: readonly ('resize' | 'scroll')[] = ['resize', 'scroll'],
	/** Abort the pair along with everything else on this surface.
	 *
	 * The pair is already safe against the leak this seam exists for — it closes
	 * over the CAPTURED object, so add and remove cannot drift onto two different
	 * `VisualViewport`s. What a bare `release` closure cannot do is join the rest
	 * of a surface's teardown — and a closure the caller has to remember to call
	 * is exactly the failure the hand-mirrored pairs keep making. With a signal,
	 * "and the rest" is one `abort()`.
	 *
	 * The returned release stays, and stays idempotent, because a caller that
	 * releases early (a menu closed by its own Escape, before the surface
	 * unmounts) must not leave the listeners live until teardown. */
	signal?: AbortSignal
): () => void {
	const viewport = captureVisualViewport();
	if (!viewport) return () => {};
	for (const type of events) viewport.addEventListener(type, handler, { signal });
	let released = false;
	return () => {
		if (released) return;
		released = true;
		for (const type of events) viewport.removeEventListener(type, handler);
	};
}

/**
 * Point `trigger`'s `aria-controls` at `id`, and hand back the release.
 *
 * The pair every popup trigger in the module needs, in one home, because four
 * sites across three files each wrote the same two lines and the RELEASE half
 * is the one that carries the rule: it is ownership-checked, so it only
 * removes the token when this surface is still the one holding it. Without the
 * check, a surface tearing down asynchronously strips the value its
 * replacement just wrote — and in the table handles that strands the row
 * handle's token forever, pointing at an id no longer in the DOM (clicking the
 * row handle and then the column handle never closes the bubble in between).
 *
 * A no-op (returning a no-op) for a missing trigger or id, so callers do not
 * each re-derive the two guards. Detached elements make `getAttribute` throw in
 * some engines, so both directions are guarded; a trigger that detached is
 * unwireable anyway.
 */
export function setAriaControls(
	trigger: HTMLElement | null | undefined,
	id: string | null | undefined
): () => void {
	const release = () => {
		if (!trigger || !id) return;
		try {
			if (trigger.getAttribute('aria-controls') === id) trigger.removeAttribute('aria-controls');
		} catch {
			// Detached trigger — nothing to unwire.
		}
	};
	if (!trigger || !id) return release;
	try {
		trigger.setAttribute('aria-controls', id);
	} catch {
		// Detached trigger — the surface still works, just unwired.
	}
	return release;
}

/** Per-instance dark theme for body-portalled surfaces (slash popup,
 * code-language menu): they mount on `document.body`, outside the
 * `.tiptap-wrap[data-ed-theme='dark']` subtree, so copy the attribute onto
 * the portal itself (tokens.css themes `.sc-pop[data-ed-theme='dark']` /
 * `.code-lang-menu[data-ed-theme='dark']` directly). `html.dark` needs no
 * copy (ancestor selector covers it). No-op on the server. */
export function syncPortalTheme(
	sourceEl: Element | null | undefined,
	portalEl: HTMLElement | null | undefined
): void {
	if (!sourceEl || !portalEl || typeof document === 'undefined') return;
	try {
		const themed = sourceEl.closest<HTMLElement>('[data-ed-theme]');
		const value = themed?.getAttribute('data-ed-theme');
		if (value) portalEl.setAttribute('data-ed-theme', value);
		else portalEl.removeAttribute('data-ed-theme');
	} catch {
		// Detached source — leave the portal unthemed (light).
	}
}

/** The document's end position, or `undefined` when it cannot be read — the
 * upper bound a resolved `pos` is checked against before it is handed to
 * `setTextSelection`/`setNodeSelection`. One home for the read AND for its
 * `as { content?: { size?: number } }` hole, since a minimal editor double in a
 * test has no `doc.content` — and each select helper below spelling its own copy
 * of the read is three chances to leave one behind. */
function docSize(editor: Editor): number | undefined {
	try {
		const size = (editor.state.doc as { content?: { size?: number } }).content?.size;
		return typeof size === 'number' ? size : undefined;
	} catch (error) {
		// A test double, or an editor mid-teardown. A missing bound is not a
		// reason to refuse the action, so this degrades to "no check".
		if (import.meta.env.DEV) console.warn('Editor: could not read the document size.', error);
		return undefined;
	}
}

/**
 * "Is `pos` inside the document?", as one predicate.
 *
 * `undefined` is `true` and that is the point, not an oversight: `docSize`
 * returns `undefined` when it cannot read a bound (a test double, an editor
 * mid-teardown), and every caller has always treated that as "no check" rather
 * than "refuse". Spelling the expression at each site lets each site
 * re-decide that, and they agree only by hand — the same line twice, once in
 * each select helper.
 */
function positionInDoc(size: number | undefined, pos: number): boolean {
	return size === undefined || (pos >= 0 && pos <= size);
}

export const selectElement = (editor: Editor, el: HTMLElement, warn = true): boolean => {
	// The bubble's anchor can detach between open and click (scroll-away,
	// re-render): posAtDOM throws on detached nodes, so a stale anchor is a
	// no-op rather than a crash (DEV-warned so a broken anchor is findable).
	// Returns whether the caret moved — callers must not act on a stale anchor.
	// `warn: false` for callers where a detached anchor is a NORMAL outcome
	// (`table-handles`' `focusCellAt`, where the band was just deleted) and
	// the warning would be noise.
	const pos = posOfElement(editor, el);
	if (pos === null) {
		if (warn && import.meta.env.DEV) {
			console.warn('Editor: context-menu anchor detached — action skipped.');
		}
		return false;
	}
	if (!positionInDoc(docSize(editor), pos)) return false;
	try {
		return focusedChain(editor).setTextSelection(pos).run() !== false;
	} catch (error) {
		if (import.meta.env.DEV) console.warn('Editor: caret placement failed.', error);
		return false;
	}
};

/**
 * Select the image at `el`, or `false`.
 *
 * The twin of `selectElement` above, and it was the one WITHOUT the `warn` flag —
 * which contradicted this file's own header, four hundred lines up: *"other error
 * types from a stale anchor must degrade to the same silent no-op (the call sites
 * already DEV-warn)"*. One call site read that and took it as permission:
 * `context-menu.svelte.ts` returns `false` on this function's answer with no
 * breadcrumb of its own, so a detached image anchor was a dead click with nothing
 * anywhere. The flag is here now for the same reason `selectElement` has it.
 *
 * The bounds check is `positionInDoc` below rather than a re-typed
 * expression: same expression, same `undefined`-means-no-check
 * semantics, two functions, only the name differs.
 */
export const selectImageElement = (editor: Editor, el: HTMLElement, warn = true): boolean => {
	const pos0 = posOfElement(editor, el);
	if (pos0 === null) {
		if (warn && import.meta.env.DEV) {
			console.warn('Editor: context-menu image anchor detached — action skipped.');
		}
		return false;
	}
	try {
		let pos = pos0;
		let node = editor.state.doc.nodeAt(pos);
		if (!node || node.type.name !== 'image') {
			pos += 1;
			node = editor.state.doc.nodeAt(pos);
		}
		if (!node || node.type.name !== 'image') return false;
		if (!positionInDoc(docSize(editor), pos)) return false;
		return focusedChain(editor).setNodeSelection(pos).run() !== false;
	} catch (error) {
		if (import.meta.env.DEV) console.warn('Editor: image selection failed.', error);
		return false;
	}
};

// Deletes the image node at `el`. Named for what it does to the document —
// the caret is placed on the node first (leaf nodes report their position one
// step after their start, hence the +1 retry), then the selection is removed.
// Returns whether a node was deleted — stale anchors no-op.
export const deleteImageAtElement = (editor: Editor, el: HTMLElement): boolean => {
	// `false` on the select, i.e. the anchor was stale. `selectImageElement`'s own
	// `warn` flag is passed as `false` so ONE fault produces ONE line: the default
	// logs "context-menu image anchor detached" and this site used to add a second,
	// vaguer line for the same event — and `context-menu.svelte.ts` dispatches
	// `editImage` through here, so a scroll-away between bubble-open and click put
	// two console lines per attempt. The `warn` flag exists precisely because this
	// caller wanted its own wording; the specific one is the better of the two.
	if (!selectImageElement(editor, el, false)) {
		if (import.meta.env.DEV) console.warn('Editor: image anchor unavailable — action skipped.');
		return false;
	}
	try {
		return editor.chain().deleteSelection().run() !== false;
	} catch (error) {
		// The delete THREW after the selection was placed. Named cause: a command
		// chain can fault on a schema or mark problem, which is DEGRADES-SILENTLY-
		// AND-FOREVER — the node stays selected, nothing is deleted, and the user has
		// no breadcrumb. So this one earns a DEV log rather than a bare decline.
		//
		// A torn-down editor between the select and the delete is the other cause and
		// IS recoverable by design; it cannot be told apart here, and logging for it
		// is the cheaper mistake.
		if (import.meta.env.DEV) console.warn('Editor: image deletion failed.', error);
		return false;
	}
};
