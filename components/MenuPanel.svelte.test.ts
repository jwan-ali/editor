/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mount, unmount, tick } from 'svelte';
import { Bold } from '@lucide/svelte';
import MenuPanel from './MenuPanel.svelte';
import { createPanelState } from '../state/panel.svelte';
import type { WithEditor } from '../actions';

// `.svelte.test.ts` (not `.test.ts`) so this file can use `$state` — the slot
// swap is a PROP change, and Svelte 5 has no `$set` for a runes component.
//
// MenuPanel carries no logic beyond the panel's shared contract, so this pins
// the three things it DOES own that nothing else can:
//
//  1. The roving tabindex. A `role="menu"` is a single tab stop, so the rows
//     cannot each be one — the panel's keydown (`panelKeys` → `handleMenuKeys`)
//     dismisses on Tab without `preventDefault`, so a container full of tab
//     stops is one the browser is computing a Tab-out of while Svelte tears it
//     down in the same keydown. Both sibling list surfaces already rove.
//  2. Refocus across the slot SWAP. The panel element persists while the slot
//     swaps blockType ↔ align, so the focus has to be re-driven. It used to be
//     an `onMount` (which cannot re-run) while PalettePanel's colour ↔
//     highlight swap used an `$effect` — the same event, two mechanisms.
//  3. `aria-controls` on the trigger, wired centrally by `panel.panelAction`.

// `keys` is optional: a row only carries it once the keymap binds the combo,
// and both shapes have to be renderable here (see the last case).
interface MenuItem {
	key: string;
	label: string;
	icon: typeof Bold;
	keys?: readonly string[];
	action: () => void;
}

const ITEMS: MenuItem[] = [
	{ key: 'paragraph', label: 'Paragraph', icon: Bold, action: () => {} },
	{ key: 'h1', label: 'Heading 1', icon: Bold, action: () => {} },
	{ key: 'h2', label: 'Heading 2', icon: Bold, action: () => {} }
];

afterEach(() => {
	document.body.innerHTML = '';
});

function mountMenu(activeKey = 'h1') {
	const panel = createPanelState({ getReadonly: () => false });
	// Open the slot BEFORE mounting: `setSlot` clears `openPanelEl` whenever the
	// id changes, assuming the shell re-renders the panel inside an
	// `{#if panel.openMenu === …}` (which re-runs `use:panel.panelAction`).
	const trigger = document.createElement('button');
	document.body.appendChild(trigger);
	panel.toggleMenu('blockType', trigger);
	const props = $state({
		items: ITEMS,
		activeKey,
		label: 'Block type'
	});
	const instance = mount(MenuPanel, {
		target: document.body,
		props: {
			panel,
			get items() {
				return props.items;
			},
			get activeKey() {
				return props.activeKey;
			},
			get label() {
				return props.label;
			},
			withEditor: ((fn: (e: unknown) => void) => fn) as WithEditor
		}
	});
	return {
		panel,
		instance,
		props,
		trigger,
		root: document.body.querySelector('.ed-panel') as HTMLElement
	};
}

function rows(): HTMLButtonElement[] {
	return [...document.body.querySelectorAll<HTMLButtonElement>('.ed-item')];
}

describe('MenuPanel.svelte', () => {
	it('roves the tab stop onto the active row instead of every row', async () => {
		const m = mountMenu('h1');
		await tick();
		const tabstops = rows().filter((r) => r.getAttribute('tabindex') === '0');
		expect(tabstops).toHaveLength(1);
		expect(tabstops[0]!.getAttribute('aria-checked')).toBe('true');
		expect(rows().map((r) => r.getAttribute('tabindex'))).toEqual(['-1', '0', '-1']);
		await unmount(m.instance);
	});

	it('refocuses the active row when the slot swaps the panel identity', async () => {
		const m = mountMenu('h1');
		await tick();
		// Focus inside the panel is the "re-render" branch of the shared
		// `focusPanelOnOpen` contract — the case a slot swap actually hits.
		rows()[0]!.focus();
		expect(document.activeElement).toBe(rows()[0]);
		// The slot swaps: same component, different menu + label. The panel
		// element persists, so an `onMount` focus could not follow it — this
		// is the regression.
		m.props.label = 'Alignment';
		m.props.activeKey = 'h2';
		await tick();
		expect(document.activeElement).toBe(rows()[2]);
		await unmount(m.instance);
	});

	it('points the trigger at the panel with aria-controls', async () => {
		const m = mountMenu();
		await tick();
		expect(m.root.id).toBeTruthy();
		expect(m.trigger.getAttribute('aria-controls')).toBe(m.root.id);
		await unmount(m.instance);
	});

	it('renders the empty state as a dialog, and announces it from an ALWAYS-MOUNTED region', async () => {
		// The empty state used to BE the `role="status"` element, inside the
		// `{#if}` that renders it — so the live region and its text mounted in
		// the same frame, and a region that is not already in the accessibility
		// tree when the text arrives announces nothing. A block-type or align
		// menu configured with zero items opened as a silently-labelled dialog.
		//
		// The region now lives OUTSIDE the branch and only its body is
		// conditional, which is the same pattern as `FindPanel`'s `.ed-count`,
		// the slash popup's `.sc-live` and the editor's load status — the module
		// states the rule three times after getting it wrong three times.
		const m = mountMenu();
		await tick();
		// Premise: the region exists while the menu is POPULATED. If it were
		// inside the `{#if}` it would not be here yet, and the empty state would
		// have nothing to announce into.
		const live = m.root.querySelector('[aria-live="polite"]');
		expect(live, 'live region must exist before the empty state does').not.toBeNull();
		expect(live?.textContent?.trim()).toBe('');

		m.props.items = [];
		await tick();
		expect(m.root.getAttribute('role')).toBe('dialog');
		// The visible empty state is present and NOT itself a live region.
		const empty = m.root.querySelector('.ed-item--empty');
		expect(empty?.textContent?.trim()).toBe('No options');
		expect(empty?.getAttribute('role')).toBeNull();
		// The already-mounted region is what carries the announcement.
		expect(live?.textContent?.trim()).toBe('No options');
		await unmount(m.instance);
	});

	it('advertises a row’s keys as both a kbd chip and aria-keyshortcuts', async () => {
		// The two halves come from the same `keys` array, so a binding cannot
		// be announced one way and displayed the other. `ITEMS` above carries
		// no `keys` — that is why this path was untested while BLOCK_TYPES was
		// shipping five rows that advertised a binding nothing implemented.
		const m = mountMenu();
		await tick();
		m.props.items = [
			{ key: 'heading1', label: 'Heading 1', icon: Bold, keys: ['Alt', '1'], action: () => {} }
		];
		await tick();
		const row = rows()[0]!;
		expect(row.getAttribute('aria-keyshortcuts')).toMatch(/^(Meta|Control)\+Alt\+1$/);
		expect(row.querySelector('kbd.ed-kbd')?.textContent?.trim()).not.toBe('');
		await unmount(m.instance);
	});
});
