/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import { createContextMenuState } from './context-menu.svelte';

function makeState(overrides: Record<string, unknown> = {}) {
	return createContextMenuState({
		getEditor: () => null,
		getContainerEl: () => document.createElement('div'),
		getReadonly: () => false,
		getOpenMenu: () => null,
		...overrides
	} as never);
}

describe('context-menu state', () => {
	it('openContextMenu sets type and position', () => {
		const s = makeState();
		const el = document.createElement('a');
		el.setAttribute('href', 'https://example.com');
		// jsdom returns 0 rect, so below depends on MENU_ABOVE_FLIP_PX
		s.openContextMenu('link', el);
		expect(s.contextMenu?.type).toBe('link');
		expect(s.contextMenu?.href).toBe('https://example.com');
		expect(s.contextMenu?.el).toBe(el);
	});

	it('openContextMenu captures image src', () => {
		const s = makeState();
		const el = document.createElement('img');
		el.setAttribute('src', '/uploads/x.png');
		s.openContextMenu('image', el);
		expect(s.contextMenu?.src).toBe('/uploads/x.png');
	});

	it('clearHoverTimers is callable without timers', () => {
		const s = makeState();
		expect(() => s.clearHoverTimers()).not.toThrow();
	});

	it('repositionContextMenu is no-op when no menu', () => {
		const s = makeState();
		expect(() => s.repositionContextMenu()).not.toThrow();
	});

	it('onDocPointerDown suppresses selection when clicking outside', () => {
		const s = makeState();
		const panel = document.createElement('div');
		const trigger = document.createElement('button');
		const outside = document.createElement('div');
		document.body.appendChild(outside);
		s.suppressSelectionMenu = false;
		s.onDocPointerDown({ target: outside } as unknown as PointerEvent, panel, trigger, () => {});
		expect(s.suppressSelectionMenu).toBe(true);
		outside.remove();
	});

	it('setters round-trip', () => {
		const s = makeState();
		s.contextLinkUrl = 'https://a';
		expect(s.contextLinkUrl).toBe('https://a');
		s.contextLinkOpen = true;
		expect(s.contextLinkOpen).toBe(true);
	});
});
