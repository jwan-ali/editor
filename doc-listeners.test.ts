/**
 * @vitest-environment jsdom
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { blankSourceComments, moduleSources as walkModule } from './fence-blank';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachDocListeners } from './doc-listeners';
import { createPanelState } from './state/panel.svelte';
import { createContextMenuState } from './state/context-menu.svelte';
import { createTooltipState } from './state/tooltip.svelte';

// The bundle previously lived as two hand-mirrored add/remove blocks in
// Editor.svelte; these tests pin that what was attached is what gets removed
// (fire → detach → fire again → no reaction).

function makeDeps() {
	const container = document.createElement('div');
	document.body.appendChild(container);
	const panel = createPanelState({ getReadonly: () => false });
	const bubble = createContextMenuState({
		getEditor: () => null,
		getContainerEl: () => container,
		getReadonly: () => false,
		getOpenMenu: () => panel.openMenu
	});
	const tooltip = createTooltipState();
	return { panel, bubble, tooltip, container };
}

function pointerEvent(type: string, target: Element): PointerEvent {
	const e = new Event(type, { bubbles: true }) as PointerEvent;
	Object.defineProperty(e, 'target', { value: target });
	// Real PointerEvents default buttons to 0 (no drag); the hover handler
	// requires it.
	Object.defineProperty(e, 'buttons', { value: 0 });
	return e;
}

afterEach(() => {
	document.body.innerHTML = '';
});

describe('attachDocListeners', () => {
	it('routes pointerdown into the bubble state (outside press suppresses selection menu)', () => {
		const deps = makeDeps();
		const detach = attachDocListeners(deps);
		const outside = document.createElement('div');
		document.body.appendChild(outside);
		document.dispatchEvent(pointerEvent('pointerdown', outside));
		expect(deps.bubble.selectionBlocked).toBe('outside');
		detach();
	});

	it('routes pointerup into the bubble state so selection menus wait for release', () => {
		const deps = makeDeps();
		const onPointerUp = vi.spyOn(deps.bubble, 'onDocPointerUp');
		const detach = attachDocListeners(deps);
		document.dispatchEvent(pointerEvent('pointerup', document.body));
		expect(onPointerUp).toHaveBeenCalledOnce();
		detach();
		document.dispatchEvent(pointerEvent('pointerup', document.body));
		expect(onPointerUp).toHaveBeenCalledOnce();
	});

	it('routes pointermove hover into the bubble state (opens the link bubble after the delay)', () => {
		vi.useFakeTimers();
		const deps = makeDeps();
		const detach = attachDocListeners(deps);
		const link = document.createElement('a');
		link.setAttribute('href', 'https://example.com');
		deps.container.appendChild(link);
		window.dispatchEvent(pointerEvent('pointermove', link));
		vi.advanceTimersByTime(350); // editorMenus.showDelay
		expect(deps.bubble.contextMenu?.type).toBe('link');
		detach();
		vi.useRealTimers();
	});

	it('shows the tooltip on pointerover and hides it on pointerdown', () => {
		vi.useFakeTimers();
		const deps = makeDeps();
		const detach = attachDocListeners(deps);
		const target = document.createElement('button');
		target.dataset.tip = 'Hello';
		document.body.appendChild(target);
		document.dispatchEvent(pointerEvent('pointerover', target));
		vi.advanceTimersByTime(450);
		expect(deps.tooltip.tip?.label).toBe('Hello');
		document.dispatchEvent(pointerEvent('pointerdown', target));
		expect(deps.tooltip.tip).toBeNull();
		detach();
		vi.useRealTimers();
	});

	it('detach removes every handler: the same events do nothing afterwards', () => {
		vi.useFakeTimers();
		const deps = makeDeps();
		const detach = attachDocListeners(deps);
		detach();
		const outside = document.createElement('div');
		document.body.appendChild(outside);
		document.dispatchEvent(pointerEvent('pointerdown', outside));
		expect(deps.bubble.selectionBlocked).not.toBe('outside');
		const link = document.createElement('a');
		link.setAttribute('href', 'https://example.com');
		deps.container.appendChild(link);
		window.dispatchEvent(pointerEvent('pointermove', link));
		vi.advanceTimersByTime(1000);
		expect(deps.bubble.contextMenu).toBeNull();
		vi.useRealTimers();
	});

	it('detach releases all NINE, not the two the other test fires', () => {
		// The bundle's teardown is ONE `AbortController` now, so the risk is not a
		// missing `removeEventListener` line — it is a listener registered in a
		// shape the signal does not cover, which is silent and per-event. The
		// sibling test fires two of the nine; this covers all nine, and does it two
		// ways because the two sets want different evidence.
		//
		// The MECHANISM, for all nine: every registration carries the same
		// `signal`, and detach aborts it. A behavioural proxy cannot see a listener
		// whose handler happens to be a no-op on the fixture — `pointerup` and
		// `pointercancel` clear `selectionPointerActive`, which is a plain `let` and
		// only observable through `refreshContextMenu`, which needs a live editor
		// AND an un-suppressed latch, and this harness has neither. So the
		// capture-phase pair is asserted where it can actually be seen.
		// Spying on `EventTarget.prototype` alone sees only SIX of the nine: jsdom's
		// `window` carries its own `addEventListener` rather than inheriting the
		// prototype's, so a prototype spy misses all three window listeners — and
		// "six" would then have looked like a complete count. Both targets are
		// named, because the point of the assertion is that the count is NINE.
		const addWindow = vi.spyOn(window, 'addEventListener');
		const addDocument = vi.spyOn(document, 'addEventListener');
		const deps = makeDeps();
		// The bundle makes its own controller, so read the signal off the
		// registrations rather than trying to reach the controller.
		const detach = attachDocListeners(deps);
		const optionsOf = (calls: unknown[][]) =>
			calls
				.map((c) => c[2] as { signal?: AbortSignal; capture?: boolean } | undefined)
				.filter((o): o is { signal?: AbortSignal; capture?: boolean } => !!o?.signal);
		const registered = [...optionsOf(addWindow.mock.calls), ...optionsOf(addDocument.mock.calls)];
		addWindow.mockRestore();
		addDocument.mockRestore();
		// window×3 + document×6. The visual-viewport pair contributes nothing:
		// jsdom ships no `window.visualViewport`, which is the helper's own
		// documented "not a failure" answer.
		expect(registered.length).toBe(9);
		// One signal for the whole bundle is the claim; nine signals would mean the
		// property is spelled nine times and is exactly as driftable as the pairs
		// were.
		expect(new Set(registered.map((o) => o.signal)).size).toBe(1);
		// The capture-phase listeners still ask for the capture PHASE, which is a
		// different concern from the abort wiring and does not merge with it:
		// window scroll, document pointerup, document pointercancel.
		expect(registered.filter((o) => o.capture).length).toBe(3);
		const signal = registered[0].signal!;
		expect(signal.aborted).toBe(false);
		detach();
		expect(signal.aborted).toBe(true);
	});

	it('detach makes the seven OBSERVABLE handlers inert, with a baseline first', () => {
		// The other half of the pair above: the handlers a fixture can actually
		// drive. The baseline is not decoration — without it these assertions pass
		// against a bundle that registered nothing, which is the direction a
		// "passes for the wrong reason" test fails in.
		vi.useFakeTimers();
		const deps = makeDeps();
		const detach = attachDocListeners(deps);
		const outside = document.createElement('div');
		document.body.appendChild(outside);
		const link = document.createElement('a');
		link.setAttribute('href', 'https://example.com');
		link.dataset.tip = 'Hello';
		deps.container.appendChild(link);

		// Baseline: attached, the events do reach the handlers.
		document.dispatchEvent(pointerEvent('pointerover', link));
		vi.advanceTimersByTime(450);
		expect(deps.tooltip.tip?.label).toBe('Hello');
		document.dispatchEvent(pointerEvent('pointerdown', outside));
		expect(deps.bubble.selectionBlocked).toBe('outside');
		window.dispatchEvent(pointerEvent('pointermove', link));
		vi.advanceTimersByTime(1000);
		expect(deps.bubble.contextMenu).not.toBeNull();

		detach();
		document.dispatchEvent(pointerEvent('pointerover', link));
		vi.advanceTimersByTime(450);
		expect(deps.tooltip.tip).toBeNull();
		document.dispatchEvent(pointerEvent('pointerdown', link));
		document.dispatchEvent(pointerEvent('pointerup', outside));
		document.dispatchEvent(pointerEvent('pointercancel', outside));
		window.dispatchEvent(pointerEvent('pointermove', outside));
		window.dispatchEvent(new Event('scroll'));
		window.dispatchEvent(new Event('resize'));
		document.dispatchEvent(new FocusEvent('focusin'));
		document.dispatchEvent(new FocusEvent('focusout'));
		vi.advanceTimersByTime(1000);
		// The pointerdown latch is the observer: it is set by a handler that was
		// live before detach, and nothing here may move it, so a surviving
		// pointermove/scroll/focus listener would show as a changed menu here.
		expect(deps.bubble.selectionBlocked).toBe('outside');
		vi.useRealTimers();
	});

	it('detaches visualViewport listeners from the object it attached to', () => {
		// Mobile browsers REPLACE the VisualViewport when the on-screen
		// keyboard opens or the URL bar collapses. Re-reading
		// `window.visualViewport` at teardown (minutes or navigations later)
		// can therefore target a different object, and both listeners would
		// leak for the life of the page — a retired editor would keep
		// repositioning panels on every scroll. The bundle must capture the
		// object once.
		const first = new EventTarget() as unknown as VisualViewport;
		const second = new EventTarget() as unknown as VisualViewport;
		const descriptor = Object.getOwnPropertyDescriptor(window, 'visualViewport');
		Object.defineProperty(window, 'visualViewport', { value: first, configurable: true });
		const addFirst = vi.spyOn(first, 'addEventListener');
		const removeFirst = vi.spyOn(first, 'removeEventListener');
		const addSecond = vi.spyOn(second, 'addEventListener');
		const removeSecond = vi.spyOn(second, 'removeEventListener');
		try {
			const deps = makeDeps();
			const detach = attachDocListeners(deps);
			// The browser swaps the object mid-session, as iOS does on focus.
			Object.defineProperty(window, 'visualViewport', { value: second, configurable: true });
			detach();
			expect(addFirst).toHaveBeenCalled();
			expect(removeFirst).toHaveBeenCalledTimes(addFirst.mock.calls.length);
			expect(addSecond).not.toHaveBeenCalled();
			expect(removeSecond).not.toHaveBeenCalled();
		} finally {
			if (descriptor) Object.defineProperty(window, 'visualViewport', descriptor);
			else Reflect.deleteProperty(window, 'visualViewport');
		}
	});
});

describe('no hand-mirrored listener pairs outside the abort-signal shape', () => {
	// The module's 28 `addEventListener` calls are now five `AbortController`s
	// (`doc-listeners`, `mount-editor`, the code-language menu,
	// `ContextBubble`'s effect, `upload`'s picker) plus the one pair per
	// `listenOnVisualViewport` call, which is the seam that owns its own
	// add/remove. What is left to hand-mirror is nothing — and hand-mirroring is
	// the thing that kept producing half-removals: the `capture` option has to be
	// repeated in both halves, `passive` must NOT be (removal ignores it), and a
	// listener added near the top of a teardown-capable function with no removal
	// is green.
	//
	// The rule is therefore stated as an ABSENCE, which is the only shape that
	// makes the pair inexpressible: a `removeEventListener` anywhere else means
	// somebody is managing a pair by hand.
	//
	// The three exemptions are all reasoned, and two of them are the same reason:
	// a listener hung off a signal this module did NOT create can only be
	// detached by removing it, because aborting a caller's signal is not ours to
	// do. `menu-dom.ts` is the seam that owns a pair by design — it is the helper
	// whose whole contract is that add and remove hit the same captured object.
	it('has no removeEventListener outside the three reasoned exemptions', () => {
		const EXEMPT = new Set(['menu-dom.ts']);
		/**
		 * `signal?.removeEventListener('abort', …)` — a listener on the CALLER's
		 * signal, so it is exempt wherever it appears rather than by file. Spelled
		 * as the whole shape it is exempting, so a bare
		 * `window.removeEventListener` cannot inherit the exemption by sitting on
		 * the same line.
		 */
		const CALLER_SIGNAL = /^\s*signal\?\.removeEventListener\(/;
		const root = resolve(process.cwd(), 'src/lib/editor');
		const offenders: string[] = [];
		const walk = (dir: string): void => {
			for (const entry of readdirSync(dir, { withFileTypes: true })) {
				const full = join(dir, entry.name);
				if (entry.isDirectory()) {
					walk(full);
					continue;
				}
				if (!/\.(ts|svelte)$/.test(entry.name) || entry.name.endsWith('.test.ts')) continue;
				const rel = full.slice(root.length + 1);
				if (EXEMPT.has(rel)) continue;
				// Comments blanked IN PLACE: `doc-listeners.ts` names both halves in
				// prose, and a comment that describes the banned shape is not one.
				blankSourceComments(readFileSync(full, 'utf8'))
					.split('\n')
					.forEach((raw, i) => {
						const line = raw.replace(/^[^\S\n]*\/\/.*$/, '');
						if (!/\bremoveEventListener\s*\(/.test(line)) return;
						if (CALLER_SIGNAL.test(line)) return;
						offenders.push(`${rel}:${i + 1}  ${line.trim()}`);
					});
			}
		};
		walk(root);
		expect(offenders).toEqual([]);
		for (const rel of EXEMPT) {
			expect(existsSync(join(root, rel))).toBe(true);
		}
	});

	it('still has the seven controllers, so the fence is not passing by absence', () => {
		// A fence that reads "no removeEventListener" passes just as happily on a
		// module that never registered anything, so the positive count is asserted
		// here — and comments are blanked first, because
		// `state/upload.svelte.ts` NAMES `new AbortController()` in a comment
		// explaining a construction that no longer exists, which is precisely the
		// kind of line a text count picks up as one.
		//
		// EIGHT runtime controllers, and the composition is the point.
		//
		// SIX are listener bundles: the `doc-listeners` bundle,
		// `state/viewport-watch.svelte.ts` (shared by both bubbles — the two
		// hand-written copies it replaced are gone), `Editor.svelte`'s
		// scroll-more listener, `mount-editor`'s keydown bundle, the
		// code-language menu's, and `upload`'s file-picker.
		//
		// TWO are not listeners at all: the fetch request in `upload.ts` and the
		// per-editor upload lease in `upload-lock.ts`. A count of six would be
		// wrong the moment either of those is refactored, which is why it is eight
		// and why the composition is written here.
		//
		// The count is a NON-VACUITY FLOOR, and it is the only thing that stops this
		// fence passing by absence — a `removeEventListener` fence whose walk
		// returned nothing reports nothing, which is the 16th pass's shape. It has
		// now caught two real additions, which is the argument for keeping a
		// number in a file about listener hygiene: both arrived as ordinary
		// features and neither author would have thought to update it.
		let controllers = 0;
		for (const { rel, source } of walkModule(['.ts', '.svelte'], { includeServer: true })) {
			if (rel === 'doc-listeners.test.ts') continue;
			controllers += (blankSourceComments(source).match(/new AbortController\(\)/g) ?? []).length;
		}
		expect(controllers).toBe(8);
	});
});
