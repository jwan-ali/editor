/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { mount, unmount, tick } from 'svelte';
import type { Editor } from '@tiptap/core';
import ContextBubble from './ContextBubble.svelte';
import { createContextMenuState } from '../state/context-menu.svelte';
import { createPanelState } from '../state/panel.svelte';

// The keyboard table section: a text selection inside a table also lists the
// configured table actions (they are caret-scoped, needing no handle anchor).
// This is the pointer-free route into the table UI — the handle bubbles are
// ordinary tab stops and have their own keyboard path, but a handle only exists
// while the pointer rests on a band, so with no pointer involved this is the
// only one. These tests pin that wiring with a stub editor — same mount idiom as
// TableHandles.test.ts.

function makeEditor(inTable: boolean, chain: Record<string, ReturnType<typeof vi.fn>>) {
	const editor = {
		isActive: (name: string) => inTable && name === 'table',
		chain: () => chain
	};
	return editor as unknown as Editor;
}

function makeChain() {
	const chain: Record<string, unknown> = {};
	for (const n of ['focus', 'addRowBefore', 'addRowAfter', 'toggleBold'])
		chain[n] = vi.fn(() => chain);
	chain.run = vi.fn(() => true);
	return chain as Record<string, ReturnType<typeof vi.fn>>;
}

async function mountBubble(opts: { inTable: boolean; readonly: boolean }) {
	const chain = makeChain();
	const editor = makeEditor(opts.inTable, chain);
	const panel = createPanelState({ getReadonly: () => opts.readonly });
	const bubble = createContextMenuState({
		getEditor: () => editor,
		getContainerEl: () => document.body,
		getReadonly: () => opts.readonly,
		getOpenMenu: () => panel.openMenu
	});
	const anchor = document.createElement('div');
	anchor.getBoundingClientRect = () =>
		({ left: 100, top: 200, right: 150, bottom: 220, width: 50, height: 20 }) as DOMRect;
	document.body.append(anchor);
	bubble.openContextMenu('text', anchor);

	const instance = mount(ContextBubble, {
		target: document.body,
		props: {
			bubble,
			panel,
			readonly: opts.readonly,
			withEditor: (fn: (e: Editor) => void) => {
				fn(editor);
				return true;
			},
			getEditor: () => editor
		}
	});
	await tick();
	return { instance, bubble, chain };
}

describe('ContextBubble table section', () => {
	beforeEach(() => {
		document.body.replaceChildren();
	});

	afterEach(async () => {
		document.body.replaceChildren();
		vi.restoreAllMocks();
	});

	it('lists table actions for a text selection inside a table', async () => {
		const { instance } = await mountBubble({ inTable: true, readonly: false });
		try {
			const addRow = document.body.querySelector('button[aria-label="Insert row above"]');
			expect(addRow).not.toBe(null);
			expect(document.body.querySelector('button[aria-label="Delete table"]')).not.toBe(null);
		} finally {
			await unmount(instance);
		}
	});

	it('dispatches a table action through the registry and closes the menu', async () => {
		const { instance, bubble, chain } = await mountBubble({ inTable: true, readonly: false });
		try {
			(
				document.body.querySelector('button[aria-label="Insert row above"]') as HTMLButtonElement
			).click();
			await tick();
			expect(chain.addRowBefore).toHaveBeenCalled();
			expect(bubble.contextMenu).toBe(null);
		} finally {
			await unmount(instance);
		}
	});

	it('omits table actions outside tables', async () => {
		const { instance } = await mountBubble({ inTable: false, readonly: false });
		try {
			expect(document.body.querySelector('button[aria-label="Insert row above"]')).toBe(null);
			// The text actions themselves still render.
			expect(document.body.querySelector('.ed-bubble')).not.toBe(null);
		} finally {
			await unmount(instance);
		}
	});

	it('does not steal arrow keys while editing the link form', async () => {
		const { instance, bubble } = await mountBubble({ inTable: false, readonly: false });
		try {
			await bubble.openLinkForm('', 'replace');
			await tick();
			const input = document.body.querySelector(
				'input[placeholder^="Link URL"]'
			) as HTMLInputElement;
			const event = new KeyboardEvent('keydown', {
				key: 'ArrowRight',
				bubbles: true,
				cancelable: true
			});
			input.dispatchEvent(event);
			expect(event.defaultPrevented).toBe(false);
		} finally {
			await unmount(instance);
		}
	});

	it('Escape on a form button closes only the form', async () => {
		const { instance, bubble } = await mountBubble({ inTable: false, readonly: false });
		try {
			await bubble.openLinkForm('', 'replace');
			await tick();
			const apply = document.body.querySelector('button[type="submit"]') as HTMLButtonElement;
			apply.dispatchEvent(
				new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
			);
			await tick();
			expect(bubble.contextLinkOpen).toBe(false);
			expect(bubble.contextMenu).not.toBeNull();
		} finally {
			await unmount(instance);
		}
	});

	it('re-clamps the bubble when the viewport resizes while it is open', async () => {
		// jsdom has no layout (rect = 0), so stub a 600px bubble surface to
		// exercise the clamp path instead of the unmeasured fallback. The
		// bubble measures via one getBoundingClientRect (both axes), not
		// offsetWidth/Height, so the rect is the seam to stub.
		const origRect = HTMLElement.prototype.getBoundingClientRect;
		HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
			if (this.classList?.contains('ed-bubble')) {
				return { left: 0, top: 0, right: 600, bottom: 40, width: 600, height: 40 } as DOMRect;
			}
			return origRect.call(this);
		};
		const origWidth = window.innerWidth;
		try {
			const { instance, bubble } = await mountBubble({ inTable: false, readonly: false });
			try {
				const edge = document.createElement('div');
				edge.getBoundingClientRect = () =>
					({ left: 900, top: 200, right: 950, bottom: 220, width: 50, height: 20 }) as DOMRect;
				document.body.append(edge);
				bubble.openContextMenu('text', edge);
				await tick();
				const el = document.body.querySelector('.ed-bubble') as HTMLDivElement;
				// Anchor x 925, half-width 300 → left edge 625, clamped to
				// 1024 − 600 − 8 = 416 → center 716.
				expect(el.style.left).toBe('716px');
				window.innerWidth = 500;
				window.dispatchEvent(new Event('resize'));
				// The viewport sync is rAF-coalesced (a resize burst fires many
				// events and each one is a layout read).
				await new Promise((r) => requestAnimationFrame(() => r(null)));
				await tick();
				// The 600px bubble no longer fits: pinned to the margin → center 308.
				expect(el.style.left).toBe('308px');
			} finally {
				await unmount(instance);
			}
		} finally {
			HTMLElement.prototype.getBoundingClientRect = origRect;
			window.innerWidth = origWidth;
		}
	});

	it('omits table actions in readonly even inside a table', async () => {
		const { instance } = await mountBubble({ inTable: true, readonly: true });
		try {
			expect(document.body.querySelector('button[aria-label="Insert row above"]')).toBe(null);
		} finally {
			await unmount(instance);
		}
	});
});
