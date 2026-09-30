/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { mount, unmount, tick } from 'svelte';
import type { Editor } from '@tiptap/core';
import ContextBubble from './ContextBubble.svelte';
import { createContextMenuState } from '../state/context-menu.svelte';
import { createPanelState } from '../state/panel.svelte';
import { registerContextAction, type EditorMenusConfig } from '../editor-menus';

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

async function mountBubble(opts: {
	inTable: boolean;
	readonly: boolean;
	/**
	 * A `menus` override, so a case can list a registered action the default
	 * config does not name. Typed as the ONE section a case actually writes:
	 * `EditorMenusConfig` requires `enabled` and every menu section, and a test
	 * that has to spell all of them to change one is a test that will break on
	 * the next unrelated section.
	 */
	menus?: { text?: { edit: string[]; readonly?: string[] } };
}) {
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
			menus: opts.menus as unknown as EditorMenusConfig | undefined,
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

	/**
	 * `bubble.announce` clears the live region and re-sets it on a 0 ms
	 * `createTimeout`, so the message is not readable until a TIMER has run —
	 * `tick()` flushes Svelte, not the macrotask queue. Every other case here
	 * asserts DOM the store writes synchronously, which is why they need none
	 * of this.
	 */
	async function settleTimers() {
		await new Promise((r) => setTimeout(r, 5));
		await tick();
	}

	afterEach(async () => {
		document.body.replaceChildren();
		vi.restoreAllMocks();
	});

	// Two helpers: a registry entry plus a `menus` config that LISTS it. The
	// registry supplies the implementation; the rows come from the config, so a
	// registered id that no section names renders no button at all.
	function asyncFailingAction(id: string) {
		return {
			config: { text: { edit: [id] } },
			release: registerContextAction({
				// A REAL copy id, deliberately: the failure message is chosen by
				// `isCopyAction`, so a made-up id would take the generic branch
				// and this test would pin a different string than the one a
				// clipboard rejection actually produces.
				id,
				label: 'Copy link',
				// Resolves false — the shape a clipboard action produces on a
				// rejection, after `runContextAction` folds and logs it.
				run: () => Promise.resolve(false) as unknown as void
			})
		};
	}

	it('a FAILED async action does not announce against a target the user has left', async () => {
		// The regression, and it is an asymmetry rather than a missing guard: the
		// success half has always checked `sameContextTarget` + the selection
		// range before flashing, and the failure half announced unconditionally.
		// The live region is always-mounted, so the ungated write is spoken even
		// after the bubble has moved — and the only async result producer is a
		// clipboard action, whose rejection (permission prompt, non-secure
		// context) is genuinely later than the click that started it. Move the
		// caret in that window and a screen reader hears "Could not copy" against
		// a selection the user never tried to copy.
		const { config, release } = asyncFailingAction('copy');
		try {
			const { instance, bubble } = await mountBubble({
				inTable: false,
				readonly: false,
				menus: config
			});
			const btn = [...document.body.querySelectorAll('button')].find(
				(b) => b.getAttribute('aria-label') === 'Copy link'
			);
			expect(btn, 'the registered action renders a button').toBeTruthy();
			btn!.click();
			// The anchor moves before the promise settles.
			const moved = document.createElement('div');
			document.body.append(moved);
			bubble.openContextMenu('text', moved);
			await settleTimers();
			expect(bubble.liveMessage, 'nothing is announced for an abandoned target').toBe('');
			await unmount(instance);
		} finally {
			release();
		}
	});

	it('a FAILED async action still announces while the user is on the target', async () => {
		// The converse, and without it the guard above would pass by never
		// reporting anything — the non-vacuity obligation the module's other
		// fences carry.
		const { config, release } = asyncFailingAction('copy');
		try {
			const { instance, bubble } = await mountBubble({
				inTable: false,
				readonly: false,
				menus: config
			});
			const btn = [...document.body.querySelectorAll('button')].find(
				(b) => b.getAttribute('aria-label') === 'Copy link'
			);
			expect(btn).toBeTruthy();
			btn!.click();
			await settleTimers();
			expect(bubble.liveMessage, 'the failure is still reported').toBe('Could not copy');
			await unmount(instance);
		} finally {
			release();
		}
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
