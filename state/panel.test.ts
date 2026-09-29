/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import { createPanelState, isCtxPaletteMenu, isPaletteMenu, PALETTE_IDS } from './panel.svelte';
import type { MenuId } from './panel.svelte';

// The complement of `PALETTE_IDS`, written out so the partition it forms with
// `PALETTE_IDS` is type-checked rather than assumed.
const NON_PALETTE_MENU_IDS = [
	'blockType',
	'align',
	'link',
	'find',
	'table'
] as const satisfies readonly MenuId[];

function makePanel(opts?: { readonly?: boolean; headerHeight?: number }) {
	return createPanelState({
		getReadonly: () => opts?.readonly ?? false,
		headerHeight: opts?.headerHeight
	});
}

describe('panel state', () => {
	it('toggle / close cycle', () => {
		const p = makePanel();
		const el = document.createElement('button');
		p.toggleMenu('color', el);
		expect(p.openMenu).toBe('color');
		expect(p.openTriggerEl).toBe(el);
		p.toggleMenu('color', el);
		expect(p.openMenu).toBe(null);
	});

	it('opening one closes the other', () => {
		const p = makePanel();
		const a = document.createElement('button');
		const b = document.createElement('button');
		p.toggleMenu('color', a);
		p.toggleMenu('highlight', b);
		expect(p.openMenu).toBe('highlight');
		expect(p.openTriggerEl).toBe(b);
	});

	it('closeMenu clears trigger and panel', () => {
		const p = makePanel();
		const el = document.createElement('button');
		p.toggleMenu('color', el);
		// Same write use:panel performs when a panel renders.
		p.panelAction(document.createElement('div') as unknown as HTMLDivElement);
		p.closeMenu();
		expect(p.openMenu).toBe(null);
		expect(p.openTriggerEl).toBe(null);
		expect(p.openPanelEl).toBe(null);
	});

	it('triggerAction remembers the find trigger for keyboard open (others are never read)', () => {
		const p = makePanel();
		const el = document.createElement('button');
		document.body.appendChild(el);
		try {
			p.triggerAction(el, 'find');
			expect(p.getFindTrigger()).toBe(el);
		} finally {
			el.remove();
		}
	});

	it('remembers non-find triggers for keyboard shortcuts', () => {
		const p = makePanel();
		const el = document.createElement('button');
		document.body.append(el);
		p.triggerAction(el, 'link');
		expect(p.getTrigger('link')).toBe(el);
		el.remove();
	});

	it('getFindTrigger drops a detached anchor instead of positioning off a dead rect', () => {
		const p = makePanel();
		const el = document.createElement('button');
		document.body.appendChild(el);
		p.triggerAction(el, 'find');
		expect(p.getFindTrigger()).toBe(el);
		el.remove();
		expect(p.getFindTrigger()).toBe(null);
	});

	it('panelKeys: Escape closes and refocuses trigger', () => {
		const p = makePanel();
		const trg = document.createElement('button');
		const focus = vi.spyOn(trg, 'focus');
		p.toggleMenu('color', trg);
		p.panelKeys(new KeyboardEvent('keydown', { key: 'Escape' }) as unknown as KeyboardEvent);
		expect(p.openMenu).toBe(null);
		expect(focus).toHaveBeenCalled();
	});

	it('panelKeys: Escape preventDefaults so the mount handler skips its double-close', () => {
		const p = makePanel();
		p.toggleMenu('color', document.createElement('button'));
		const e = new KeyboardEvent('keydown', {
			key: 'Escape',
			cancelable: true
		}) as unknown as KeyboardEvent;
		p.panelKeys(e);
		expect(e.defaultPrevented).toBe(true);
	});

	it('panelKeys: Escape on find/link skips the trigger refocus (their close hooks own focus)', () => {
		for (const id of ['find', 'link'] as const) {
			const p = makePanel();
			const trg = document.createElement('button');
			const focus = vi.spyOn(trg, 'focus');
			p.toggleMenu(id, trg);
			p.panelKeys(new KeyboardEvent('keydown', { key: 'Escape' }) as unknown as KeyboardEvent);
			expect(p.openMenu).toBe(null);
			expect(focus).not.toHaveBeenCalled();
		}
	});

	it('panelKeys: roves among the LINK panel’s own controls', () => {
		// The `link` and `find` panels carry no `.ed-item` / `.ed-sw` / `.ed-clear`
		// at all — their controls are `.ed-btn` / `.ed-in` / `.ed-ftgl`. The
		// roving selector listed only the first two families, so `roveFocus`
		// matched zero items while `handleMenuKeys` still preventDefault'ed and
		// reported the key handled: ArrowDown on the link form's Apply button
		// moved nothing and ate the keystroke. Every arrow key in two of the six
		// panels was a dead key.
		const p = makePanel();
		const trg = document.createElement('button');
		p.toggleMenu('link', trg);
		const panel = document.createElement('div');
		const apply = document.createElement('button');
		apply.className = 'ed-btn ed-btn--sm';
		const clear = document.createElement('button');
		clear.className = 'ed-btn ed-btn--icon';
		panel.append(apply, clear);
		document.body.append(panel);
		// `use:panel` is the only writer of `openPanelEl`, so bind through the
		// action a mounted panel runs.
		p.panelAction(panel as unknown as HTMLDivElement);

		// The keydown originates on the focused control and bubbles, which is
		// how a mounted panel's wrapper handler sees it.
		const press = (key: string, from: HTMLElement) => {
			const e = new KeyboardEvent('keydown', { key, cancelable: true, bubbles: true });
			from.dispatchEvent(e);
			p.panelKeys(e);
			return e;
		};

		apply.focus();
		expect(press('ArrowDown', apply).defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(clear);
		// Home jumps to the first rovable control from anywhere in the panel.
		press('Home', clear);
		expect(document.activeElement).toBe(apply);
		panel.remove();
	});

	it('panelKeys: still ignores INPUT targets for arrows, but Escape still closes', () => {
		const p = makePanel();
		const trg = document.createElement('button');
		p.toggleMenu('color', trg);
		const input = document.createElement('input');
		const e = new KeyboardEvent('keydown', { key: 'Escape' }) as unknown as KeyboardEvent;
		Object.defineProperty(e, 'target', { value: input });
		p.panelKeys(e);
		// Escape is the fallback close for every panel input (the find bar's
		// own inputs stopPropagation first, so this path covers the rest).
		expect(p.openMenu).toBe(null);
	});

	it('headerHeight param is accepted', () => {
		const p = makePanel({ headerHeight: 80, readonly: true });
		expect(p.openMenu).toBe(null);
	});

	it('setPanelHooks: onOpen fires on open, not on toggle-close or close of empty slot', () => {
		const p = makePanel();
		const onOpen = vi.fn();
		const onClose = vi.fn();
		p.setPanelHooks({ onOpen, onClose });
		const el = document.createElement('button');

		p.toggleMenu('color', el);
		expect(onOpen).toHaveBeenCalledWith('color');
		expect(onClose).not.toHaveBeenCalled();

		onOpen.mockClear();
		p.toggleMenu('color', el); // toggle-close
		expect(onOpen).not.toHaveBeenCalled();
		expect(onClose).toHaveBeenCalledWith('color');

		onClose.mockClear();
		p.closeMenu(); // nothing open: silent no-op
		expect(onClose).not.toHaveBeenCalled();
	});

	it('displacing an open panel fires onClose for the old menu, then onOpen for the new', () => {
		const p = makePanel();
		const order: string[] = [];
		p.setPanelHooks({
			onOpen: (id) => order.push(`open:${id}`),
			onClose: (id) => order.push(`close:${id}`)
		});
		const el = document.createElement('button');
		p.toggleMenu('color', el);
		p.toggleMenu('find', el);
		expect(order).toEqual(['open:color', 'close:color', 'open:find']);
	});

	it('openMenuForced force-opens and always fires onOpen (keyboard re-open)', () => {
		const p = makePanel();
		const onOpen = vi.fn();
		p.setPanelHooks({ onOpen });
		const el = document.createElement('button');

		p.openMenuForced('find', null);
		expect(p.openMenu).toBe('find');
		expect(onOpen).toHaveBeenCalledTimes(1);

		p.openMenuForced('find', el); // already open: re-fires, keeps slot, moves anchor
		expect(p.openMenu).toBe('find');
		expect(p.openTriggerEl).toBe(el);
		expect(onOpen).toHaveBeenCalledTimes(2);
	});

	it('openMenuForced keeps the mounted panel reference on a same-panel reopen', () => {
		const p = makePanel();
		const trigger = document.createElement('button');
		p.openMenuForced('find', trigger);
		const panel = document.createElement('div');
		p.panelAction(panel);
		p.openMenuForced('find', trigger);
		expect(p.openPanelEl).toBe(panel);
	});
	it('openMenuForced displaces another panel with onClose for it', () => {
		const p = makePanel();
		const closed: string[] = [];
		p.setPanelHooks({ onClose: (id) => closed.push(id) });
		const el = document.createElement('button');
		p.toggleMenu('color', el);
		p.openMenuForced('find', null);
		expect(p.openMenu).toBe('find');
		expect(closed).toEqual(['color']);
	});

	it('setPanelHooks accumulates: multiple registrations all fire', () => {
		const p = makePanel();
		const seen: string[] = [];
		p.setPanelHooks({ onOpen: (id) => seen.push(`a:${id}`) });
		p.setPanelHooks({ onOpen: (id) => seen.push(`b:${id}`) });
		p.toggleMenu('find', document.createElement('button'));
		expect(seen).toEqual(['a:find', 'b:find']);
	});

	it('closeIfMenu closes only the id that owns the slot', () => {
		const p = makePanel();
		const onClose = vi.fn();
		p.setPanelHooks({ onClose });
		const el = document.createElement('button');
		p.toggleMenu('ctxColor', el);
		expect(p.closeIfMenu('ctxHighlight')).toBe(false); // wrong id: no-op
		expect(p.openMenu).toBe('ctxColor');
		expect(onClose).not.toHaveBeenCalled();
		expect(p.closeIfMenu('ctxColor')).toBe(true);
		expect(p.openMenu).toBe(null);
		expect(onClose).toHaveBeenCalledWith('ctxColor');
		expect(p.closeIfMenu('ctxColor')).toBe(false); // already closed
	});

	it('a panel keydown reports the id it captured, not whatever owns the slot after', () => {
		// Svelte unmounts a displaced panel asynchronously, so a keydown can
		// land in the frame AFTER the slot changed hands. Both the Escape path
		// and the roving path capture the owner and close only that one
		// (`closeIfMenu`), instead of calling an unscoped `closeMenu()` that
		// would shut whatever panel now owns the slot.
		const p = makePanel();
		const onClose = vi.fn();
		p.setPanelHooks({ onClose });
		p.toggleMenu('color', document.createElement('button'));
		p.panelKeys(new KeyboardEvent('keydown', { key: 'Escape' }) as unknown as KeyboardEvent);
		expect(onClose).toHaveBeenCalledWith('color');
		expect(p.openMenu).toBe(null);
		// A stale id is a silent no-op, so a late keydown cannot close a
		// panel it never owned.
		p.toggleMenu('align', document.createElement('button'));
		onClose.mockClear();
		expect(p.closeIfMenu('color')).toBe(false);
		expect(p.openMenu).toBe('align');
		expect(onClose).not.toHaveBeenCalled();
	});

	it('isCtxPaletteMenu prefix-matches, so future ctx palettes orphan too', () => {
		expect(isCtxPaletteMenu('ctxColor')).toBe(true);
		expect(isCtxPaletteMenu('ctxHighlight')).toBe(true);
		expect(isCtxPaletteMenu('color')).toBe(false);
		expect(isCtxPaletteMenu('link')).toBe(false);
		expect(isCtxPaletteMenu(null)).toBe(false);
		expect(isCtxPaletteMenu(undefined)).toBe(false);
	});

	it('isPaletteMenu agrees with PALETTE_IDS, and MenuId with both', () => {
		// The invariant the derived union exists to hold. `isPaletteMenu` used
		// to be a hand-written body spelling four ids while `PaletteId` was an
		// `Extract` that SILENTLY excluded a new one — so a fifth palette
		// compiled (once `PANEL_ALIGN` was fixed), never rendered, and failed no
		// test. Asserting the predicate against the tuple is the cheap half;
		// the compiler enforces the other half via the derived `MenuId`.
		for (const id of PALETTE_IDS) expect(isPaletteMenu(id), id).toBe(true);
		for (const id of NON_PALETTE_MENU_IDS) expect(isPaletteMenu(id), id).toBe(false);
		expect(isPaletteMenu(null)).toBe(false);
		// Every non-palette MenuId is a real MenuId (compile-time), so the two
		// partitions cannot overlap or leave a gap.
		const all: MenuId[] = [...PALETTE_IDS, ...NON_PALETTE_MENU_IDS];
		expect(new Set(all).size).toBe(all.length);
	});

	describe('destroy', () => {
		it('drops the trigger map and both hook registries', () => {
			// Nothing leaks today (getTrigger prunes disconnected triggers
			// lazily, and the shell collects all five disposers), but a
			// registration that forgets its disposer must be observable rather
			// than silent.
			const panel = createPanelState({ getReadonly: () => false });
			let opened = 0;
			let closed = 0;
			panel.setPanelHooks({
				onOpen: () => {
					opened++;
				},
				onClose: () => {
					closed++;
				}
			});
			const trigger = document.createElement('button');
			document.body.appendChild(trigger);
			panel.triggerAction(trigger, 'find');
			expect(panel.getTrigger('find')).toBe(trigger);
			panel.toggleMenu('find', trigger);
			expect(opened).toBe(1);

			panel.closeMenu();
			expect(closed).toBe(1);
			panel.openMenuForced('find', trigger);
			panel.destroy();

			// Slot and trigger map are empty…
			expect(panel.openMenu).toBe(null);
			expect(panel.openTriggerEl).toBe(null);
			expect(panel.getTrigger('find')).toBe(null);
			// …and a torn-down state is no longer reachable through a hook: the
			// slot still opens (it is plain state), but nothing dispatches.
			const openedBefore = opened;
			panel.toggleMenu('find', trigger);
			expect(opened).toBe(openedBefore);
			trigger.remove();
		});

		it('is idempotent', () => {
			const panel = createPanelState({ getReadonly: () => false });
			panel.destroy();
			expect(() => panel.destroy()).not.toThrow();
		});
	});
});
