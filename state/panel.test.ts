/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import { createPanelState } from './panel.svelte';

function makePanel(opts?: { readonly?: boolean; headerHeight?: number }) {
	return createPanelState({
		getWrapEl: () => null,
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
		p.openPanelEl = document.createElement('div') as unknown as HTMLDivElement;
		p.closeMenu();
		expect(p.openMenu).toBe(null);
		expect(p.openTriggerEl).toBe(null);
		expect(p.openPanelEl).toBe(null);
	});

	it('triggerAction remembers element for keyboard open', () => {
		const p = makePanel();
		const el = document.createElement('button');
		p.triggerAction(el, 'find');
		expect(p.menuTriggers.find).toBe(el);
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

	it('panelKeys: ignores INPUT targets', () => {
		const p = makePanel();
		const trg = document.createElement('button');
		p.toggleMenu('color', trg);
		const input = document.createElement('input');
		const e = new KeyboardEvent('keydown', { key: 'Escape' }) as unknown as KeyboardEvent;
		Object.defineProperty(e, 'target', { value: input });
		p.panelKeys(e);
		expect(p.openMenu).toBe('color');
	});

	it('headerHeight param is accepted', () => {
		const p = makePanel({ headerHeight: 80, readonly: true });
		expect(p.openMenu).toBe(null);
	});
});
