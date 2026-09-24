/**
 * @vitest-environment jsdom
 */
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
		expect(deps.bubble.suppressSelectionMenu).toBe(true);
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
		expect(deps.bubble.suppressSelectionMenu).toBe(false);
		const link = document.createElement('a');
		link.setAttribute('href', 'https://example.com');
		deps.container.appendChild(link);
		window.dispatchEvent(pointerEvent('pointermove', link));
		vi.advanceTimersByTime(1000);
		expect(deps.bubble.contextMenu).toBeNull();
		vi.useRealTimers();
	});
});
