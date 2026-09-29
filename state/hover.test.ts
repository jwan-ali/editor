/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHoverTracker } from './hover';
import type { ContextMenuTarget } from './context-menu.svelte';
import { editorMenus } from '../editor-menus';
import { HOVER_CLOSE_GRACE_MS } from '../placement';

// Hover choreography extracted from context-menu.svelte.ts: arm-on-hover
// (config showDelay), drag/link-form suppression, and the grace close for an
// open link/image bubble. These tests pin the timing contract; the bubble
// geometry itself stays covered by context-menu.test.ts.

function anchorEl(kind: 'link' | 'img'): HTMLAnchorElement | HTMLImageElement {
	const el = document.createElement(kind === 'link' ? 'a' : 'img');
	if (kind === 'link') el.setAttribute('href', 'https://example.com');
	else el.setAttribute('src', '/x.png');
	document.body.appendChild(el);
	return el;
}

function makeTracker(overrides: Record<string, unknown> = {}) {
	const opened: Array<{ type: 'link' | 'image'; el: HTMLElement }> = [];
	let menu: ContextMenuTarget | null = null;
	const closeMenu = vi.fn(() => (menu = null));
	const t = createHoverTracker({
		getMenus: () => editorMenus,
		getContainerEl: () => document.body,
		isFormOpen: () => false,
		getMenu: () => menu,
		getMenuEl: () => null,
		openMenu: (type, el) => {
			opened.push({ type, el });
			// Mirror what context-menu's funnel does: opening the bubble
			// gives the tracker a menu to grace-close against.
			menu = { type, x: 0, y: 0, below: true, el };
		},
		closeMenu,
		refresh: vi.fn(),
		...overrides
	});
	return { t, opened, closeMenu };
}

function pointerMove(target: Element, x = 0, y = 0, buttons = 0): PointerEvent {
	const e = new Event('pointermove', { bubbles: true }) as PointerEvent;
	Object.defineProperty(e, 'target', { value: target });
	Object.defineProperty(e, 'clientX', { value: x });
	Object.defineProperty(e, 'clientY', { value: y });
	Object.defineProperty(e, 'buttons', { value: buttons });
	return e;
}

/**
 * Runs `handle` on a pointermove exactly the way production does: dispatched on
 * a node inside a shadow root, observed by a WINDOW listener, and handled DURING
 * dispatch.
 *
 * `pointerMove` above hand-defines `target` to whatever the test names, which is
 * how every case in this file has been written — and it is a value the browser
 * only ever delivers in a light DOM. Inside a shadow root the event is
 * RETARGETED: a `window` listener sees the shadow HOST, because `target` is
 * resolved against the tree the listener is attached to. And `composedPath()` is
 * only populated while the event is being dispatched, so handling it after the
 * fact would fail a second way and hide the first. Both are the reason the gate
 * went unnoticed.
 */
function dispatchPointerMove(node: Node, handle: (e: PointerEvent) => void, x = 0, y = 0) {
	const capture = (e: Event) => handle(e as PointerEvent);
	window.addEventListener('pointermove', capture, { once: true });
	const e = new Event('pointermove', { bubbles: true, composed: true }) as PointerEvent;
	Object.defineProperty(e, 'clientX', { value: x });
	Object.defineProperty(e, 'clientY', { value: y });
	Object.defineProperty(e, 'buttons', { value: 0 });
	node.dispatchEvent(e);
	window.removeEventListener('pointermove', capture);
}

afterEach(() => {
	document.body.innerHTML = '';
});

describe('hover tracker', () => {
	it('opens the link bubble after the config showDelay', () => {
		vi.useFakeTimers();
		const { t, opened } = makeTracker();
		const link = anchorEl('link');
		t.onWindowPointerMove(pointerMove(link));
		vi.advanceTimersByTime(editorMenus.showDelay);
		expect(opened).toEqual([{ type: 'link', el: link }]);
		vi.useRealTimers();
	});

	it('re-arming the same target does not restart the timer', () => {
		vi.useFakeTimers();
		const { t, opened } = makeTracker();
		const link = anchorEl('link');
		t.onWindowPointerMove(pointerMove(link));
		vi.advanceTimersByTime(editorMenus.showDelay - 100);
		t.onWindowPointerMove(pointerMove(link)); // same target: timer keeps running
		vi.advanceTimersByTime(100);
		expect(opened).toHaveLength(1);
		vi.useRealTimers();
	});

	it('a pointer RESTING on a link does not re-fire openMenu', () => {
		// The timer callback used to `clearHover()`, which also nulled
		// `hoverTargetEl` — so the next pointermove over the same link armed a
		// fresh timer and the bubble was re-opened (forced layout + a new
		// setMenu identity = a full bubble re-render) every showDelay for as
		// long as the pointer stayed put.
		vi.useFakeTimers();
		const { t, opened } = makeTracker();
		const link = anchorEl('link');
		t.onWindowPointerMove(pointerMove(link));
		vi.advanceTimersByTime(editorMenus.showDelay);
		expect(opened).toHaveLength(1);
		for (let i = 0; i < 10; i++) {
			t.onWindowPointerMove(pointerMove(link));
			vi.advanceTimersByTime(editorMenus.showDelay);
		}
		expect(opened).toHaveLength(1);
		vi.useRealTimers();
	});

	it('an ABORTED fire re-arms, so the same link can still be hovered later', () => {
		// The `hoverTargetEl` rule above is deliberately narrow: a SUCCESSFUL
		// fire keeps the target so a resting pointer does not re-open the bubble
		// every showDelay. Every ARMED-BUT-REFUSED fire has to give it back, and
		// it did not — the timer is gone once it fires, so a `return` left
		// `hoverTargetEl` naming an element nothing would ever act on again, the
		// next move over the SAME link failed the `hoverTargetEl !== el` test,
		// and hover-open was dead until the pointer left the link entirely.
		//
		// The `isFormOpen` arm is the reachable one: press a link, close its
		// form, hover the same link again.
		vi.useFakeTimers();
		let formOpen = false;
		const { t, opened } = makeTracker({ isFormOpen: () => formOpen });
		const link = anchorEl('link');
		// Armed with the form CLOSED — the gate at the top of the tracker runs
		// `isFormOpen()` before arming, so a form already open at this point
		// would `clearHover()` and never arm a timer at all. The form has to
		// open DURING the delay, which is what leaves an armed-then-refused
		// target behind.
		t.onWindowPointerMove(pointerMove(link));
		formOpen = true;
		vi.advanceTimersByTime(editorMenus.showDelay + 100);
		expect(opened).toHaveLength(0);
		// The form closes (Escape). The pointer never left the link.
		formOpen = false;
		t.onWindowPointerMove(pointerMove(link, 1, 1));
		vi.advanceTimersByTime(editorMenus.showDelay + 100);
		expect(opened).toHaveLength(1);
		vi.useRealTimers();
	});

	it('a detached anchor at fire time re-arms too', () => {
		// The other two refusal arms — a detached anchor, and a pointer the
		// fire-time hit test resolves elsewhere — release the target the same
		// way, so a link that was transiently unserviceable is not permanently
		// un-hoverable.
		vi.useFakeTimers();
		const { t, opened } = makeTracker();
		const link = anchorEl('link');
		t.onWindowPointerMove(pointerMove(link));
		link.remove(); // detached before the delay elapses
		vi.advanceTimersByTime(editorMenus.showDelay + 100);
		expect(opened).toHaveLength(0);
		// Re-attach and move over it again: the tracker must still be armed.
		document.body.appendChild(link);
		t.onWindowPointerMove(pointerMove(link, 2, 2));
		vi.advanceTimersByTime(editorMenus.showDelay + 100);
		expect(opened).toHaveLength(1);
		vi.useRealTimers();
	});

	it('leaving the link and coming back re-arms the timer', () => {
		// The guard above must not pin the handle forever: a pointer that
		// leaves releases it via clearHover, so returning re-opens.
		vi.useFakeTimers();
		const { t, opened } = makeTracker();
		const first = anchorEl('link');
		t.onWindowPointerMove(pointerMove(first));
		vi.advanceTimersByTime(editorMenus.showDelay);
		expect(opened).toHaveLength(1);
		// Pointer moves off the anchor onto plain text.
		t.onWindowPointerMove(pointerMove(document.createElement('p')));
		vi.advanceTimersByTime(editorMenus.showDelay);
		expect(opened).toHaveLength(1);
		t.onWindowPointerMove(pointerMove(first));
		vi.advanceTimersByTime(editorMenus.showDelay);
		expect(opened).toHaveLength(2);
		vi.useRealTimers();
	});

	it('hit-tests through the container shadow root, not the ambient document', () => {
		// `hitTest` used to hard-code a `null` container, which made the
		// shadow-root seam unreachable: the ambient document's
		// `elementFromPoint` returns the shadow HOST, the host is not contained
		// by the link, and `under !== el && !el.contains(under)` suppressed the
		// hover-open entirely.
		vi.useFakeTimers();
		const host = document.createElement('div');
		document.body.appendChild(host);
		const root = host.attachShadow({ mode: 'open' });
		const container = document.createElement('div');
		const link = document.createElement('a');
		link.setAttribute('href', 'https://example.com');
		container.appendChild(link);
		root.appendChild(container);

		const docProbe = host;
		(document as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () =>
			docProbe;
		(root as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () => link;

		try {
			const { t, opened } = makeTracker({ getContainerEl: () => container });
			t.onWindowPointerMove(pointerMove(link));
			vi.advanceTimersByTime(editorMenus.showDelay);
			expect(opened).toEqual([{ type: 'link', el: link }]);
		} finally {
			Reflect.deleteProperty(document, 'elementFromPoint');
		}
		vi.useRealTimers();
	});

	it('accepts an in-editor move whose target arrives RETARGETED to the shadow host', () => {
		// The gate this covers was `containerEl.contains(e.target)`, and `e.target`
		// is retargeted for a `window` listener: a composed pointermove from
		// inside a shadow root reaches `window` with the shadow HOST as its
		// target. The container is inside that root, so the cheap test failed for
		// every in-editor move — hover-open never armed, with nothing thrown
		// anywhere. The hit-test seam above was already shadow-aware; the gate in
		// front of it was not, and it won.
		//
		// The stubbed `pointerMove` helper could never see this: it defines
		// `target` to the in-shadow link, which is a value the browser only
		// delivers to a listener bound INSIDE the tree.
		vi.useFakeTimers();
		const host = document.createElement('div');
		document.body.appendChild(host);
		const root = host.attachShadow({ mode: 'open' });
		const container = document.createElement('div');
		const link = document.createElement('a');
		link.setAttribute('href', 'https://example.com');
		container.appendChild(link);
		root.appendChild(container);

		const { t, opened } = makeTracker({ getContainerEl: () => container });
		const seen: { target: EventTarget | null } = { target: null };
		dispatchPointerMove(link, (e) => {
			seen.target = e.target;
			t.onWindowPointerMove(e);
		});
		// The premise, asserted rather than assumed: jsdom retargets like a
		// browser does, so this test is really about the tracker and not about a
		// jsdom quirk.
		expect(seen.target).toBe(host);
		expect(container.contains(seen.target as Node)).toBe(false);
		vi.advanceTimersByTime(editorMenus.showDelay);
		expect(opened).toEqual([{ type: 'link', el: link }]);
		vi.useRealTimers();
	});

	it('the cheap container gate still arms the grace close', () => {
		// The gate short-circuits `composedElementFromEvent` +
		// `trackHoverTarget` when the pointer is outside the editor container —
		// and it must NOT short-circuit the CLOSE path. A hover-opened bubble is
		// open precisely because the pointer is on the card, so a move off the
		// card is the clearest possible "not on it" signal; returning before
		// `graceCloseHoverMenu` left the bubble stuck open until a click,
		// Escape or scroll.
		//
		// Every other case in this file passes `getContainerEl: () =>
		// document.body` and appends its "far away" node to the body, so
		// `containerEl.contains(target)` is always true and the gate never
		// fires. This is the only case that gives the tracker a real container
		// it can actually reject, which is why it is written this way.
		vi.useFakeTimers();
		const container = document.createElement('div');
		const outside = document.createElement('div');
		document.body.append(container, outside);
		const link = document.createElement('a');
		link.setAttribute('href', 'https://example.com');
		container.appendChild(link);

		const { t, closeMenu } = makeTracker({ getContainerEl: () => container });
		t.onWindowPointerMove(pointerMove(link));
		vi.advanceTimersByTime(editorMenus.showDelay);
		expect(closeMenu).not.toHaveBeenCalled();

		// Pointer leaves the container: the gate fires…
		t.onWindowPointerMove(pointerMove(outside, 500, 500));
		vi.advanceTimersByTime(HOVER_CLOSE_GRACE_MS - 1);
		expect(closeMenu).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(closeMenu).toHaveBeenCalledTimes(1);
		vi.useRealTimers();
	});

	it('the container gate still drops the armed open timer for an abandoned target', () => {
		// The other half of the same gate: a pointer that left the container
		// must not let a pending open timer fire for a target it abandoned.
		vi.useFakeTimers();
		const container = document.createElement('div');
		const outside = document.createElement('div');
		document.body.append(container, outside);
		const link = document.createElement('a');
		link.setAttribute('href', 'https://example.com');
		container.appendChild(link);

		const { t, opened } = makeTracker({ getContainerEl: () => container });
		t.onWindowPointerMove(pointerMove(link));
		t.onWindowPointerMove(pointerMove(outside, 500, 500));
		vi.advanceTimersByTime(editorMenus.showDelay + 100);
		expect(opened).toHaveLength(0);
		vi.useRealTimers();
	});

	it('a drag (e.buttons) suppresses hover-open', () => {
		vi.useFakeTimers();
		const { t, opened } = makeTracker();
		const link = anchorEl('link');
		t.onWindowPointerMove(pointerMove(link, 0, 0, 1));
		vi.advanceTimersByTime(editorMenus.showDelay + 100);
		expect(opened).toHaveLength(0);
		vi.useRealTimers();
	});

	it('a touch pointer never arms hover-open (no hover on touch)', () => {
		vi.useFakeTimers();
		const { t, opened } = makeTracker();
		const link = anchorEl('link');
		const e = pointerMove(link);
		Object.defineProperty(e, 'pointerType', { value: 'touch' });
		t.onWindowPointerMove(e);
		vi.advanceTimersByTime(editorMenus.showDelay + 100);
		expect(opened).toHaveLength(0);
		vi.useRealTimers();
	});

	it('the open link form suppresses hover-open', () => {
		vi.useFakeTimers();
		const { t, opened } = makeTracker({ isFormOpen: () => true });
		const link = anchorEl('link');
		t.onWindowPointerMove(pointerMove(link));
		vi.advanceTimersByTime(editorMenus.showDelay + 100);
		expect(opened).toHaveLength(0);
		vi.useRealTimers();
	});

	it('a pending timer is cancelled when the pointer moves off the anchor', () => {
		vi.useFakeTimers();
		const { t, opened } = makeTracker();
		const link = anchorEl('link');
		t.onWindowPointerMove(pointerMove(link));
		t.onWindowPointerMove(pointerMove(document.createElement('div')));
		vi.advanceTimersByTime(editorMenus.showDelay + 100);
		expect(opened).toHaveLength(0);
		vi.useRealTimers();
	});

	it('grace-closes an open link bubble when the pointer leaves menu + anchor', () => {
		vi.useFakeTimers();
		const { t, closeMenu } = makeTracker();
		const link = anchorEl('link');
		t.onWindowPointerMove(pointerMove(link));
		vi.advanceTimersByTime(editorMenus.showDelay);
		// jsdom has no elementFromPoint; the stub plays the hit-test: the
		// anchor first (pointer over it), then a far-off node.
		const far = document.createElement('div');
		document.body.appendChild(far);
		let hit: Element = link;
		(document as unknown as { elementFromPoint: () => Element | null }).elementFromPoint = () =>
			hit;
		try {
			// Pointer over the anchor: no close.
			t.onWindowPointerMove(pointerMove(link));
			expect(closeMenu).not.toHaveBeenCalled();
			// Pointer far away (elementFromPoint misses the anchor): grace timer arms.
			hit = far;
			t.onWindowPointerMove(pointerMove(far, 999, 999));
			vi.advanceTimersByTime(120 - 1); // HOVER_CLOSE_GRACE_MS - 1
			expect(closeMenu).not.toHaveBeenCalled();
			vi.advanceTimersByTime(1);
			expect(closeMenu).toHaveBeenCalledTimes(1);
		} finally {
			delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
		}
		vi.useRealTimers();
	});

	it('does not grace-close a text-selection bubble', () => {
		vi.useFakeTimers();
		const menu: ContextMenuTarget = {
			type: 'text',
			x: 0,
			y: 0,
			below: true,
			el: document.body
		};
		const closeMenu = vi.fn();
		const t = createHoverTracker({
			getMenus: () => editorMenus,
			getContainerEl: () => document.body,
			isFormOpen: () => false,
			getMenu: () => menu,
			getMenuEl: () => null,
			openMenu: vi.fn(),
			closeMenu,
			refresh: vi.fn()
		});
		t.onWindowPointerMove(pointerMove(document.body, 999, 999));
		vi.advanceTimersByTime(1000);
		expect(closeMenu).not.toHaveBeenCalled();
		vi.useRealTimers();
	});

	it('grace-closes via target containment when elementFromPoint is unavailable', () => {
		vi.useFakeTimers();
		const { t, closeMenu } = makeTracker();
		const link = anchorEl('link');
		t.onWindowPointerMove(pointerMove(link));
		vi.advanceTimersByTime(editorMenus.showDelay);
		const had = (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
		delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
		try {
			// Pointer still over the anchor (target containment): no close.
			t.onWindowPointerMove(pointerMove(link));
			vi.advanceTimersByTime(1000);
			expect(closeMenu).not.toHaveBeenCalled();
			// Pointer far away: grace timer arms without layout.
			const far = document.createElement('div');
			document.body.appendChild(far);
			t.onWindowPointerMove(pointerMove(far, 999, 999));
			vi.advanceTimersByTime(120);
			expect(closeMenu).toHaveBeenCalledTimes(1);
		} finally {
			if (had !== undefined)
				(document as unknown as { elementFromPoint?: unknown }).elementFromPoint = had;
		}
		vi.useRealTimers();
	});

	it('stays quiet after destroy() — a later pointermove must not re-arm the timers', () => {
		vi.useFakeTimers();
		const { t, opened } = makeTracker();
		const link = anchorEl('link');
		document.body.appendChild(link);
		t.destroy();
		// `onWindowPointerMove` stays reachable on the returned object, which is
		// exactly the hazard: without the teardown latch this re-arms the open
		// timer and then drives `openMenu` on an already-destroyed bubble store.
		t.onWindowPointerMove(pointerMove(link), null);
		vi.advanceTimersByTime(editorMenus.showDelay + 100);
		expect(opened).toHaveLength(0);
		vi.useRealTimers();
	});

	it('ignores pointer targets without element geometry instead of throwing', () => {
		vi.useFakeTimers();
		const { t, opened } = makeTracker();
		const link = anchorEl('link');
		// Text-node target (no `closest`): must not throw, must clear pending.
		const text = document.createTextNode('hello');
		link.appendChild(text);
		const e = new Event('pointermove', { bubbles: true }) as PointerEvent;
		Object.defineProperty(e, 'target', { value: text });
		Object.defineProperty(e, 'buttons', { value: 0 });
		expect(() => t.onWindowPointerMove(e, null)).not.toThrow();
		// Null target (pointer left the document): also a silent no-op.
		const e2 = new Event('pointermove', { bubbles: true }) as PointerEvent;
		Object.defineProperty(e2, 'target', { value: null });
		Object.defineProperty(e2, 'buttons', { value: 0 });
		expect(() => t.onWindowPointerMove(e2, null)).not.toThrow();
		vi.advanceTimersByTime(editorMenus.showDelay + 100);
		expect(opened).toHaveLength(0);
		vi.useRealTimers();
	});
});
