/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mount, unmount, tick } from 'svelte';
import { Bold } from '@lucide/svelte';
import MenuPanel from './MenuPanel.svelte';
import { ARIA_HASPOPUP, createPanelState, menuPanelRole } from '../state/panel.svelte';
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
//     swaps blockType ↔ align, so the focus has to be re-driven. An `onMount`
//     cannot re-run at all, and PalettePanel's colour ↔
//     highlight swap re-drives focus from an `$effect` — the same event, two
//     mechanisms, one of which cannot fire twice.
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
		// The `role="status"` element is separate from the empty-state text and is
		// mounted regardless: inside the
		// `{#if}` that renders the text, the live region and its text mount in
		// the same frame, and a region that is not already in the accessibility
		// tree when the text arrives announces nothing. A block-type or align
		// menu configured with zero items opened as a silently-labelled dialog.
		//
		// The region is always-mounted with only its BODY conditional, which
		// is the same pattern as `FindPanel`'s `.ed-count`, the slash popup's
		// `.sc-live` and the editor's load status — the module states the rule
		// three times after getting it wrong three times. It also has to sit
		// BESIDE the panel rather than inside it, because the populated panel is
		// a `role="menu"` and a menu may only contain menuitems; both properties
		// are asserted, because each fix is the other one's regression.
		// The region lives BESIDE the panel, not inside it: `role="menu"`
		// owns only menuitems, so a live region is an illegal child of the
		// populated panel — the rule `SlashCommandList.svelte` states and
		// honours. Gating it on `items.length` instead would satisfy that and
		// break the rule this test exists for (a region and its text mounting in
		// one frame announce nothing), because `items` goes populated → empty
		// while the panel stays mounted. Both halves are asserted below.
		const m = mountMenu();
		await tick();
		// Premise: the region exists while the menu is POPULATED. If it were
		// inside the `{#if}` it would not be here yet, and the empty state would
		// have nothing to announce into.
		const live = document.body.querySelector('[aria-live="polite"]');
		expect(live, 'live region must exist before the empty state does').not.toBeNull();
		expect(live?.textContent?.trim()).toBe('');
		// …and it is NOT inside the menu: a menu may only contain menuitems.
		expect(m.root.contains(live), 'live region must not be a child of role=menu').toBe(false);
		expect(
			[...m.root.children].every((c) => c.getAttribute('role') === 'menuitemradio'),
			'every child of role=menu is a menuitem'
		).toBe(true);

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

	it("the role and the trigger's aria-haspopup come from ONE function", () => {
		// The fence for a pair that was two functions in two files. `Toolbar`'s
		// trigger decided from a NAME list while this panel decided from its
		// DATA, so a zero-item command list would promise `aria-haspopup="menu"`
		// over a `role="dialog"` — the same silently-labelled popup the empty
		// state was fixed for. Unreachable while both catalogs are constants,
		// which is exactly why nothing caught it.
		//
		// Asserted as a function, not as today's values: the point is that a
		// populated and an empty list each answer the same on both sides, and
		// that a future third case cannot be added to one side only.
		expect(menuPanelRole(ITEMS.length)).toBe('menu');
		expect(ARIA_HASPOPUP(ITEMS.length)).toBe('menu');
		expect(menuPanelRole(0)).toBe('dialog');
		expect(ARIA_HASPOPUP(0)).toBe('dialog');
		// ONE function, two names: the trigger site and the container site must
		// not be able to answer differently for the same input. They are the same
		// reference now rather than two functions that agreed by hand — so this
		// loop is non-vacuous about the ALIASING, and would fail on a re-split.
		expect(ARIA_HASPOPUP).toBe(menuPanelRole);
		for (const n of [0, 1, ITEMS.length, 99]) {
			expect(ARIA_HASPOPUP(n)).toBe(menuPanelRole(n));
		}
	});

	it('the panel renders the role its own trigger promises', async () => {
		// The behavioural half, so the two functions above are not just mutually
		// consistent: the mounted panel's real `role` and the value a trigger
		// would advertise have to agree in both states.
		const m = mountMenu();
		await tick();
		expect(m.root.getAttribute('role')).toBe(ARIA_HASPOPUP(ITEMS.length));
		m.props.items = [];
		await tick();
		expect(m.root.getAttribute('role')).toBe(ARIA_HASPOPUP(0));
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
