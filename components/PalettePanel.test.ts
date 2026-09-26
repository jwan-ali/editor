/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mount, unmount, tick } from 'svelte';
import PalettePanel from './PalettePanel.svelte';
import { createPanelState } from '../state/panel.svelte';
import { TEXT_COLORS } from '../constants';

// Regression cover for the palette's roving-focus contract. `Swatches` used to
// carry its own `swatchKeys` handler AND sit inside `PanelShell`, whose keydown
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
});
