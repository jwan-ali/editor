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

describe('tooltip state', () => {
	it('show/hide cycle', async () => {
		const { createTooltipState } = await import('./tooltip.svelte');
		const t = createTooltipState();
		const el = document.createElement('button');
		el.dataset.tip = 'Hello';
		el.dataset.kbd = '⌘K';
		document.body.appendChild(el);
		vi.useFakeTimers();
		t.showTipFor(el);
		expect(t.tip).toBe(null);
		vi.advanceTimersByTime(500);
		expect(t.tip?.label).toBe('Hello');
		expect(t.tip?.kbd).toBe('⌘K');
		t.hideTip();
		expect(t.tip).toBe(null);
		vi.useRealTimers();
		el.remove();
	});

	it('destroy clears pending timer without throwing', async () => {
		const { createTooltipState } = await import('./tooltip.svelte');
		const t = createTooltipState();
		const el = document.createElement('button');
		el.dataset.tip = 'x';
		document.body.appendChild(el);
		vi.useFakeTimers();
		t.showTipFor(el);
		t.destroy();
		vi.advanceTimersByTime(1000);
		expect(t.tip).toBe(null);
		vi.useRealTimers();
		el.remove();
	});

	it('pointerover on new tip replaces previous', async () => {
		const { createTooltipState } = await import('./tooltip.svelte');
		const t = createTooltipState();
		vi.useFakeTimers();
		const a = document.createElement('button');
		a.dataset.tip = 'A';
		const b = document.createElement('button');
		b.dataset.tip = 'B';
		document.body.appendChild(a);
		document.body.appendChild(b);
		t.showTipFor(a);
		// Simulate moving to B before A's timer fires
		t.onDocPointerOver({ target: b } as unknown as PointerEvent);
		vi.advanceTimersByTime(500);
		expect(t.tip?.label).toBe('B');
		vi.useRealTimers();
		a.remove();
		b.remove();
	});
});
