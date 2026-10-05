/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mount, unmount, tick } from 'svelte';
import PalettePanel from './PalettePanel.svelte';
import { createPanelState } from '../state/panel.svelte';
import { TEXT_COLORS } from '../constants';

// Regression cover for the palette's roving-focus contract. `Swatches` owning
// its own `swatchKeys` handler AND sitting inside `PanelShell`, whose keydown
// is the panel's `panelKeys` → `handleMenuKeys` with `PANEL_ROVE_SELECTOR`
// (which includes `.ed-sw` and `.ed-clear`). Both moved focus, and the inner
// one did not stopPropagation, so a single arrow press advanced TWO swatches.
//
// The fix was to delete the redundant handler and let the panel own it — this
// test pins the resulting behavior, not the implementation.

afterEach(() => {
	document.body.innerHTML = '';
});

async function mountPalette(current: string | null = null) {
	const panel = createPanelState({ getReadonly: () => false });
	// Open the slot BEFORE mounting. `setSlot` clears `openPanelEl` whenever the
	// id changes, on the assumption that the shell re-renders the panel inside a
	// `{#if panel.openMenu === 'color'}` — which re-runs `use:panel.panelAction`
	// and re-establishes it. Mounting unconditionally (as this test does) means
	// the action never re-runs, so the order matters.
	const trigger = document.createElement('button');
	document.body.appendChild(trigger);
	panel.toggleMenu('color', trigger);
	const picked: (string | null)[] = [];
	const instance = mount(PalettePanel, {
		target: document.body,
		props: {
			panel,
			label: 'Text color',
			colors: TEXT_COLORS,
			current,
			pick: (hex) => picked.push(hex)
		}
	});
	// A shared tick after mount is required either way — onMount flushes on
	// the microtask queue.
	await tick();
	return { panel, instance, picked, root: document.body.querySelector('.ed-panel') as HTMLElement };
}

function press(root: HTMLElement, key: string, init: KeyboardEventInit = {}) {
	const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
	document.activeElement?.dispatchEvent(e);
	return e;
}

describe('PalettePanel roving focus', () => {
	it('renders the swatches and the None row as one rovable group', async () => {
		const { instance, root } = await mountPalette();
		expect(root).not.toBeNull();
		expect(root.querySelectorAll('.ed-sw')).toHaveLength(TEXT_COLORS.length);
		expect(root.querySelectorAll('.ed-clear')).toHaveLength(1);
		await unmount(instance);
	});

	it('one ArrowDown advances exactly one swatch', async () => {
		const { instance, root } = await mountPalette(TEXT_COLORS[0]);
		const swatches = [...root.querySelectorAll<HTMLElement>('.ed-sw')];
		swatches[0].focus();
		expect(document.activeElement).toBe(swatches[0]);

		const e = press(root, 'ArrowDown');
		// The panel handler owns this and consumes it.
		expect(e.defaultPrevented).toBe(true);
		await tick();
		// ONE step, not two — this is the regression.
		expect(document.activeElement).toBe(swatches[1]);
		await unmount(instance);
	});

	it('one ArrowUp moves back exactly one swatch', async () => {
		const { instance, root } = await mountPalette(TEXT_COLORS[1]);
		const swatches = [...root.querySelectorAll<HTMLElement>('.ed-sw')];
		swatches[1].focus();
		press(root, 'ArrowUp');
		await tick();
		expect(document.activeElement).toBe(swatches[0]);
		await unmount(instance);
	});

	it('End reaches the None row and ArrowDown from there wraps to the first swatch', async () => {
		const { instance, root } = await mountPalette(null);
		const swatches = [...root.querySelectorAll<HTMLElement>('.ed-sw')];
		const clear = root.querySelector<HTMLElement>('.ed-clear')!;
		// `current: null` puts the tab stop on the None row already.
		clear.focus();
		expect(document.activeElement).toBe(clear);
		press(root, 'ArrowDown');
		await tick();
		expect(document.activeElement).toBe(swatches[0]);
		await unmount(instance);
	});

	it('Home jumps to the first swatch', async () => {
		const { instance, root } = await mountPalette(null);
		const swatches = [...root.querySelectorAll<HTMLElement>('.ed-sw')];
		root.querySelector<HTMLElement>('.ed-clear')!.focus();
		press(root, 'Home');
		await tick();
		expect(document.activeElement).toBe(swatches[0]);
		await unmount(instance);
	});

	it('a modified arrow is left to the browser, not consumed', async () => {
		// The panel's roving is VERTICAL by default (`handleMenuKeys` takes
		// `arrows: 'vertical'`; only the toolbar and the bubbles pass 'both').
		const { instance, root } = await mountPalette(TEXT_COLORS[0]);
		const swatches = [...root.querySelectorAll<HTMLElement>('.ed-sw')];
		swatches[0].focus();
		const e = press(root, 'ArrowDown', { metaKey: true });
		await tick();
		expect(e.defaultPrevented).toBe(false);
		expect(document.activeElement).toBe(swatches[0]);
		await unmount(instance);
	});

	it('clicking a swatch still reports through the pick callback', async () => {
		const { instance, root, picked } = await mountPalette(null);
		root.querySelectorAll<HTMLElement>('.ed-sw')[2].click();
		expect(picked).toEqual([TEXT_COLORS[2]]);
		await unmount(instance);
	});

	it('a RETIRED current colour still leaves exactly one tab stop in the group', async () => {
		// The component-owned fallback (`isFallback`). Every other case in this
		// file passes a hex that IS in the palette, so deleting `|| isFallback`
		// left all of them green — while a document whose stored colour was
		// retired from `TEXT_COLORS` produced a `role="radiogroup"` with NO
		// focusable child: a keyboard trap with no way in.
		const retired = '#ff00ff';
		expect(TEXT_COLORS.map((c) => c.toLowerCase())).not.toContain(retired);
		const { instance, root } = await mountPalette(retired);
		const stops = [...root.querySelectorAll<HTMLElement>('.ed-sw')].filter(
			(b) => b.getAttribute('tabindex') === '0'
		);
		expect(stops).toHaveLength(1);
		expect(stops[0]).toBe(root.querySelector('.ed-sw'));
		// The clear button is a sibling tab stop, and must NOT also be 0 —
		// exactly one tab stop per radiogroup, or Tab walks the swatches one at
		// a time.
		expect(root.querySelector('.ed-clear')?.getAttribute('tabindex')).not.toBe('0');
		await unmount(instance);
	});

	it('no current colour falls back to the clear button, not a swatch', async () => {
		// The mirror case: with nothing selected there is no authored colour, so
		// the fallback must not claim the group — the Clear control owns it.
		const { instance, root } = await mountPalette(null);
		expect(root.querySelector('.ed-clear')?.getAttribute('tabindex')).toBe('0');
		const swatchStops = [...root.querySelectorAll<HTMLElement>('.ed-sw')].filter(
			(b) => b.getAttribute('tabindex') === '0'
		);
		expect(swatchStops).toHaveLength(0);
		await unmount(instance);
	});

	it('roves on BOTH axes, because the strip is horizontal', async () => {
		// The deferral to the panel's own key handling was correct about WHO owns
		// the arrows and wrong about WHICH arrows those are. `panelKeys` →
		// `handleMenuKeys` defaulted to `'vertical'`, and this surface is a
		// `flex-wrap` ROW of `role="radiogroup"` — so ArrowLeft/ArrowRight were
		// neither consumed nor acted on, while Up/Down stepped sideways along the
		// strip. That inverts the spatial mapping ARIA expects and leaves a
		// radiogroup a keyboard user cannot traverse in its own orientation.
		//
		// Asserted as focus MOVES, not only as the key is consumed: the previous
		// code consumed the vertical arrows here (so `defaultPrevented` was true
		// and the defect was invisible to a consumption-only fence).
		const { instance, root } = await mountPalette(TEXT_COLORS[3]);
		const swatches = [...root.querySelectorAll<HTMLElement>('.ed-sw')];
		const focusName = () => {
			const at = swatches.indexOf(document.activeElement as HTMLElement);
			return at === -1 ? (document.activeElement as HTMLElement).className : `swatch#${at}`;
		};
		swatches[3].focus();
		expect(focusName()).toBe('swatch#3');

		// The horizontal axis — the one this surface actually has.
		press(root, 'ArrowRight');
		expect(focusName()).toBe('swatch#4');
		press(root, 'ArrowLeft');
		expect(focusName()).toBe('swatch#3');
		// And the vertical, which ARIA also requires of a radiogroup.
		press(root, 'ArrowDown');
		expect(focusName()).toBe('swatch#4');
		press(root, 'ArrowUp');
		expect(focusName()).toBe('swatch#3');
		await unmount(instance);
	});

	it('the radiogroup container itself is not a tab stop', async () => {
		// It carried `tabindex="-1"`, which nothing could ever reach: `focusPanelOnOpen`
		// targets a child swatch and `panelKeys` roves `.ed-sw`/`.ed-clear`. Per
		// ARIA a radiogroup's tab stop belongs to the checked radio, which the
		// swatches already provide.
		const { instance, root } = await mountPalette(TEXT_COLORS[0]);
		const group = root.querySelector('.ed-pal');
		expect(group?.hasAttribute('tabindex')).toBe(false);
		await unmount(instance);
	});

	it('the selected swatch is the single tab stop when the colour is in the palette', async () => {
		// The baseline the retired-hex case is measured against, so a change that
		// made the fallback fire unconditionally would be caught here too.
		const { instance, root } = await mountPalette(TEXT_COLORS[3]);
		const stops = [...root.querySelectorAll<HTMLElement>('.ed-sw')].filter(
			(b) => b.getAttribute('tabindex') === '0'
		);
		expect(stops).toHaveLength(1);
		expect(stops[0].getAttribute('aria-checked')).toBe('true');
		await unmount(instance);
	});
});
