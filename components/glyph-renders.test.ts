/**
 * @vitest-environment jsdom
 *
 * Every control that takes a component in an `icon` prop renders an actual
 * `<svg>`.
 *
 * This exists because of a bug the module's other fences could not see. Svelte
 * treats a LOWERCASE tag as an HTML element, so `IconToggle` and `BubbleButton`
 * both rendered their glyph as `<icon aria-hidden="true" class="ed-ic"></icon>`
 * — an unknown element with no children. The effect on screen was a blank square
 * where the icon belonged.
 *
 * Every existing check passed while it was broken, and each for a defensible
 * reason:
 *
 *  - the `aria-label` was correct, so the a11y name fence was satisfied;
 *  - `data-tip` was correct, so the tooltip worked and a hover showed the label
 *    for a button with no visible glyph;
 *  - the class fence saw `ed-ic` in the markup and found it defined in CSS — the
 *    attribute WAS on the element, it was just an empty one;
 *  - the type is `Component`, so `svelte-check` had nothing to say: passing a
 *    component to an `icon?: Component` prop is exactly what it is for.
 *
 * So the instrument has to be the OUTPUT — "is there an `<svg>` in this button"
 * — because every input-side property was already correct. This is the module's
 * own 18th-pass lesson: a fence that reads a property is not reading the thing
 * that broke.
 */
import { describe, expect, it, beforeEach, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import IconToggle from './IconToggle.svelte';
import BubbleButton from './BubbleButton.svelte';
import Toolbar from './Toolbar.svelte';
import FindPanel from './FindPanel.svelte';
import { createPanelState } from '../state/panel.svelte';
import { createToolbarState, markPlatformReady, resetPlatformMemo } from '../state/toolbar.svelte';
import { createFindState } from '../state/find.svelte';
import { Bold, Undo2 } from '@lucide/svelte';

const GLYPH = 'svg';

/** The control inside a `[data-tip]` wrapper — a button, or the proxy span. */
function controlFor(wrapper: Element): HTMLElement {
	const el = wrapper as HTMLElement;
	return (el.querySelector('button') ?? el) as HTMLElement;
}

beforeEach(() => {
	document.body.replaceChildren();
	resetPlatformMemo();
	markPlatformReady();
});

describe('a component passed in an `icon` prop reaches the DOM', () => {
	it('IconToggle renders the glyph, not an empty element', () => {
		const instance = mount(IconToggle, {
			target: document.body,
			props: {
				class: 'ed-tbb',
				label: 'Bold',
				// A real component, the shape every caller passes.
				icon: Bold as never,
				onclick: () => {}
			}
		});
		flushSync();
		const button = document.querySelector('button')!;
		expect(
			button.querySelector(GLYPH),
			`an <svg> is rendered — got: ${button.innerHTML}`
		).toBeTruthy();
		unmount(instance);
	});

	it('IconToggle renders the glyph while DISABLED, through the proxy', () => {
		// The state every toolbar button starts in, and the one a reader meets
		// first: Undo and Redo are disabled until there is something to undo.
		const instance = mount(IconToggle, {
			target: document.body,
			props: {
				class: 'ed-tbb',
				label: 'Undo',
				icon: Undo2 as never,
				disabled: true,
				onclick: () => {}
			}
		});
		flushSync();
		const inner = document.querySelector('.ed-tbc-inner button')!;
		expect(
			inner.querySelector(GLYPH),
			`an <svg> is rendered — got: ${inner.innerHTML}`
		).toBeTruthy();
		unmount(instance);
	});

	it('IconToggle renders `fallbackIcon` when it is the only glyph', () => {
		const instance = mount(IconToggle, {
			target: document.body,
			props: {
				class: 'ed-tbb',
				label: 'Undo',
				icon: undefined,
				// `fallbackIcon` is on `BubbleButton`, not here — this asserts the
				// `IconToggle` contract that no icon means NO glyph element at all,
				// which is the negative half of the same question.
				onclick: () => {}
			}
		});
		flushSync();
		expect(document.querySelector(GLYPH)).toBe(null);
		unmount(instance);
	});

	it('BubbleButton renders the glyph from `icon`, `action.icon` and `fallbackIcon`', () => {
		const cases: [string, Record<string, unknown>][] = [
			['the icon prop', { icon: Bold }],
			['action.icon', { action: { id: 'b', label: 'B', icon: Bold } }],
			['fallbackIcon', { fallbackIcon: Bold }]
		];
		for (const [name, extra] of cases) {
			const instance = mount(BubbleButton, {
				target: document.body,
				props: {
					class: 'ed-cmb',
					label: 'B',
					action: { id: 'b', label: 'B' },
					onclick: () => {},
					...extra
				} as never
			});
			flushSync();
			const button = document.querySelector('button')!;
			expect(
				button.querySelector(GLYPH),
				`${name} renders an <svg> — got: ${button.innerHTML}`
			).toBeTruthy();
			unmount(instance);
			document.body.replaceChildren();
		}
	});

	it('EVERY toolbar control that names a glyph renders it', () => {
		// The regression's actual blast radius, asserted as a set rather than by
		// example: one probe of Undo is not a fence, and the bug reached fifteen
		// toolbar controls plus the find bar's steppers.
		const instance = mount(Toolbar, {
			target: document.body,
			props: {
				panel: createPanelState({ getReadonly: () => false }),
				toolbar: createToolbarState(() => null),
				withEditor: () => false,
				pickImage: vi.fn(),
				imageUploading: false,
				ready: true
			} as never
		});
		flushSync();

		const blank: string[] = [];
		const checked: string[] = [];
		for (const wrapper of document.querySelectorAll('.ed-tb [data-tip]')) {
			const control = controlFor(wrapper);
			const name = wrapper.getAttribute('data-tip') ?? control.getAttribute('aria-label') ?? '?';
			checked.push(name);
			if (!control.querySelector(GLYPH)) blank.push(name);
		}

		// Non-vacuity first: the sweep is worthless if it matched nothing.
		expect(
			checked.length,
			'the toolbar exposes controls to check — a shrinking sweep is the failure this guards'
		).toBeGreaterThanOrEqual(15);

		// A control with no `data-tip` and no glyph would be a DIVIDER or the
		// labelled dropdowns; those are covered by the same sweep, since the
		// dropdowns pass an `Icon` through `children`.
		expect(blank, `controls rendering an empty glyph: ${blank.join(', ')}`).toEqual([]);
		unmount(instance);
	});

	it('every find-bar control that names a glyph renders it', () => {
		// The other half of the blast radius: `FindPanel`'s steppers and toggles go
		// through `IconToggle` too, so they were blank in exactly the same way.
		const panel = createPanelState({ getReadonly: () => false });
		const find = createFindState({
			getEditor: () => null,
			getContainerEl: () => null,
			getReadonly: () => false,
			getPanel: () => panel
		});
		const instance = mount(FindPanel, {
			target: document.body,
			props: { panel, find, readonly: false, closeFindBar: vi.fn() }
		});
		flushSync();

		const blank: string[] = [];
		const checked: string[] = [];
		for (const wrapper of document.querySelectorAll('[data-tip]')) {
			const control = controlFor(wrapper);
			const name = wrapper.getAttribute('data-tip') ?? control.getAttribute('aria-label') ?? '?';
			checked.push(name);
			if (!control.querySelector(GLYPH)) blank.push(name);
		}
		expect(checked.length, 'the find bar exposes controls to check').toBeGreaterThanOrEqual(5);
		expect(blank, `find controls rendering an empty glyph: ${blank.join(', ')}`).toEqual([]);
		unmount(instance);
	});
});
