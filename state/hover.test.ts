/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHoverTracker } from './hover.svelte';
import type { ContextMenuState } from './context-menu.svelte';
import { editorMenus } from '../editor-menus';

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
	let menu: ContextMenuState | null = null;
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
		const menu: ContextMenuState = {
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
