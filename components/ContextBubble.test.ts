/**
 * @vitest-environment jsdom
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { mount, unmount, tick } from 'svelte';
import type { Editor } from '@tiptap/core';
import ContextBubble from './ContextBubble.svelte';
import { createContextMenuState } from '../state/context-menu.svelte';
import { createPanelState } from '../state/panel.svelte';
import { registerContextAction, type EditorMenusConfig } from '../editor-menus';
import { a11yNestingIsExercised, a11yNestingOffenders } from '../a11y-nesting';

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
	menus?: {
		text?: { edit: string[]; readonly?: string[] };
		/** Only `edit` is read by this surface (`resolveMenuActions` reads one
		 * section's one mode list), so a case that needs a table row should not
		 * have to spell `event` and `readonly` as well. */
		table?: { edit: string[]; readonly?: string[] };
	};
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

	/**
	 * An action id listed in BOTH `menus.text.edit` and `menus.table.edit`.
	 *
	 * This is a supported configuration, not a broken one — `menus` is a host
	 * prop, and making one control reachable from either surface is the obvious
	 * thing to want — and the merged `{#each}` is keyed on `action.id`. Svelte
	 * THROWS on a duplicate key (`each_key_duplicate`, in production as well as
	 * in dev), so before the dedup this mount rejected rather than rendering:
	 * the bubble was dead, with nothing in the config to say it was wrong.
	 *
	 * Every assertion is POSITIVE, and each one a wrong fix would also fail:
	 * the overlapping id appears ONCE (not zero, which a delete-everything fix
	 * satisfies), the row beside it in the same section survives, the table-only
	 * row survives, and the group separator is still drawn between the two
	 * blocks — which only holds because dedup keeps the text rows first.
	 */
	it('renders an action listed in both sections once, instead of throwing', async () => {
		const { instance } = await mountBubble({
			inTable: true,
			readonly: false,
			menus: {
				text: { edit: ['bold', 'italic'] },
				table: { edit: ['bold', 'addRowBefore'] }
			}
		});
		try {
			const labels = [...document.body.querySelectorAll('.ed-row button')].map((b) =>
				b.getAttribute('aria-label')
			);
			expect(
				labels.filter((l) => l === 'Bold'),
				'the shared id appears once'
			).toHaveLength(1);
			expect(
				labels.filter((l) => l === 'Italic'),
				'and the row that is only in the text section still renders'
			).toHaveLength(1);
			expect(
				labels.filter((l) => l === 'Insert row above'),
				'and so does the table-only row'
			).toHaveLength(1);
			expect(
				document.body.querySelector('.ed-sep--tight'),
				'the group separator survives'
			).not.toBe(null);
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

	// EVERY button inside the form's action row, not just the submit one.
	//
	// `FormShell`'s `actions` docstring calls `onkeydown={onEscape}` load-bearing:
	// Escape on a control inside a bubble reaches the bubble's own keydown, whose
	// `isTypingTarget` guard does not cover a button — so a button without the
	// handler turns "dismiss the form" into "dismiss the bubble AND reclaim the
	// caret". The submit button was the one that mattered when the note was
	// written, and it was the only one tested, so `LinkForm`'s "Open link" icon
	// button shipped without it: reachable exactly when the URL is valid, i.e. the
	// user tested the link and pressed Escape to back out.
	//
	// Enumerating the row rather than naming buttons is the point — a new control
	// added to the row inherits the property without being added here.
	const escapeClosesOnlyTheForm = async (label: string) => {
		const { instance, bubble } = await mountBubble({ inTable: false, readonly: false });
		try {
			await bubble.openLinkForm('https://example.com', 'replace');
			await tick();
			const buttons = [
				...(document.body.querySelectorAll('.ed-bubble button') as NodeListOf<HTMLButtonElement>)
			].filter((b) => !b.disabled);
			expect(buttons.length, 'the form rendered buttons').toBeGreaterThan(1);
			// The LAST enabled button is the one that shipped unhandled.
			const target = buttons.at(-1)!;
			expect(target.getAttribute('aria-label') ?? target.textContent, label).toBeTruthy();
			target.focus();
			target.dispatchEvent(
				new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
			);
			await tick();
			expect(bubble.contextLinkOpen, `${label}: the form closed`).toBe(false);
			expect(bubble.contextMenu, `${label}: the bubble survived`).not.toBeNull();
		} finally {
			await unmount(instance);
		}
	};

	it('Escape on the form SUBMIT button closes only the form', () =>
		escapeClosesOnlyTheForm('submit'));

	it('Escape on the LAST action-row control closes only the form', () =>
		escapeClosesOnlyTheForm('last action-row control'));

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

/**
 * The link PREVIEW CARD's disabled state.
 *
 * The card renders one button per action from `menus.link.edit` — `open`,
 * `copy`, `editLink`, `removeLink` — and it computed `openDisabled` from
 * `isActionDisabled('open')`, which does not reference the loop variable. So the
 * flag was constant across the loop: an unsafe href disabled Copy, Edit link and
 * Remove link too, and every tooltip read "Unsafe link — not opened".
 *
 * That matters because those two are the only in-place routes to FIXING the link
 * (edit the URL) or getting rid of it (remove) — so the unsafe state removed the
 * user's ability to recover from the bubble, forcing a selection plus the
 * toolbar. And the click guard was per-action (`runBubbleAction`), so the
 * rendered attribute and the guard disagreed — the exact drift the comment above
 * `isActionDisabled` claims to have eliminated with "one predicate now drives the
 * guard, the `disabled` attribute and the tip".
 */
describe('ContextBubble link card: per-action disabled state', () => {
	beforeEach(() => {
		document.body.replaceChildren();
	});
	afterEach(() => {
		document.body.replaceChildren();
	});

	async function mountLinkCard(href: string) {
		const chain = makeChain();
		const editor = makeEditor(false, chain);
		const panel = createPanelState({ getReadonly: () => false });
		const bubble = createContextMenuState({
			getEditor: () => editor,
			getContainerEl: () => document.body,
			getReadonly: () => false,
			getOpenMenu: () => panel.openMenu
		});
		const anchor = document.createElement('a');
		anchor.setAttribute('href', href);
		anchor.getBoundingClientRect = () =>
			({ left: 100, top: 200, right: 150, bottom: 220, width: 50, height: 20 }) as DOMRect;
		document.body.append(anchor);
		bubble.openContextMenu('link', anchor);

		const instance = mount(ContextBubble, {
			target: document.body,
			props: {
				bubble,
				panel,
				readonly: false,
				withEditor: (fn: (e: Editor) => void) => {
					fn(editor);
					return true;
				},
				getEditor: () => editor
			}
		});
		await tick();
		return { instance, bubble };
	}

	function cardButtons(): HTMLButtonElement[] {
		return [...document.body.querySelectorAll<HTMLButtonElement>('.ed-linkcard-act')];
	}

	/**
	 * Mount the bubble over an IMAGE, which is the surface that renders the
	 * ACTION ROW with the href-gated actions (`menus.image.edit` carries `open`
	 * and `copy`). A link target renders the preview CARD instead, so the card
	 * and the row are two different surfaces — which is exactly why the row
	 * needed its own reason channel.
	 */
	async function mountImageRow(src: string) {
		const chain = makeChain();
		const editor = makeEditor(false, chain);
		const panel = createPanelState({ getReadonly: () => false });
		const bubble = createContextMenuState({
			getEditor: () => editor,
			getContainerEl: () => document.body,
			getReadonly: () => false,
			getOpenMenu: () => panel.openMenu
		});
		const img = document.createElement('img');
		img.setAttribute('src', src);
		img.getBoundingClientRect = () =>
			({ left: 100, top: 200, right: 150, bottom: 220, width: 50, height: 20 }) as DOMRect;
		document.body.append(img);
		bubble.openContextMenu('image', img);

		const instance = mount(ContextBubble, {
			target: document.body,
			props: {
				bubble,
				panel,
				readonly: false,
				withEditor: (fn: (e: Editor) => void) => {
					fn(editor);
					return true;
				},
				getEditor: () => editor
			}
		});
		await tick();
		return { instance, bubble };
	}

	it('disables ONLY the href-gated actions when the href is unsafe', async () => {
		// `open` and `copy` are BOTH href-gated — `copy` puts the URL on the
		// clipboard, and the registry refuses an unsafe one for exactly that
		// reason — so both are legitimately disabled. `editLink` and
		// `removeLink` are the recovery routes and must stay live: they are the
		// only in-place way to fix the URL or delete the link.
		const { instance } = await mountLinkCard('javascript:alert(1)');
		try {
			const byLabel = new Map(cardButtons().map((b) => [b.getAttribute('aria-label'), b]));
			expect([...byLabel.keys()].sort()).toEqual(['Copy URL', 'Edit', 'Open', 'Remove']);
			expect(byLabel.get('Open')!.disabled, 'open is gated on the href').toBe(true);
			expect(byLabel.get('Copy URL')!.disabled, 'copying the URL is gated too').toBe(true);
			expect(byLabel.get('Edit')!.disabled, 'the recovery route stays available').toBe(false);
			expect(byLabel.get('Remove')!.disabled, 'so does deleting it').toBe(false);
		} finally {
			await unmount(instance);
		}
	});

	it('leaves every action enabled for a safe href', async () => {
		// The non-vacuity half: an all-disabled card would satisfy the test above.
		const { instance } = await mountLinkCard('https://example.com/page');
		try {
			expect(cardButtons().length).toBeGreaterThan(0);
			for (const b of cardButtons())
				expect(b.disabled, b.getAttribute('aria-label') ?? '').toBe(false);
		} finally {
			await unmount(instance);
		}
	});

	it('puts the unsafe reason only on the href-gated actions', async () => {
		const { instance } = await mountLinkCard('javascript:alert(1)');
		try {
			const tips = [...document.body.querySelectorAll('.ed-tbc[data-tip]')].map((el) =>
				el.getAttribute('data-tip')
			);
			// Twice — on Open and Copy URL — and not on Edit/Remove, whose labels
			// must survive (WCAG 2.5.3: the tip explains, the name does not change).
			expect(tips.filter((t) => t === 'Unsafe link — not opened')).toHaveLength(2);
			expect(tips).toContain('Edit');
			expect(tips).toContain('Remove');
		} finally {
			await unmount(instance);
		}
	});

	it('gives the ACTION ROW the same reason the card does', async () => {
		// The gap this closes: the CARD had a reason channel and the ACTION ROW
		// did not, so a disabled `Open` on an unsafe target announced "Open,
		// unavailable" with no explanation — while the card a few pixels away
		// said exactly why. One surface learned the rule and the other was left
		// to remember it.
		//
		// The IMAGE bubble is the reachable case: `menus.image.edit` carries
		// `open` and `copy`, both href-gated, and an image whose `src` fails
		// `isSafeHref` (a `data:` URI, say) renders the action ROW — the link
		// target renders the card instead, so the row is where the gap showed.
		const { instance } = await mountImageRow('data:image/png;base64,AAAA');
		try {
			const byLabel = new Map(
				[...document.body.querySelectorAll<HTMLButtonElement>('.ed-cmb')].map((b) => [
					b.getAttribute('aria-label'),
					b
				])
			);
			// The row's Open button is disabled…
			const open = byLabel.get('Open');
			expect(open, 'the action row renders an Open button').toBeTruthy();
			expect(open!.disabled).toBe(true);
			// …and its tip carries the reason, while the NAME stays the label
			// (WCAG 2.5.3).
			const tip = open!.closest('.ed-tbc');
			expect(tip?.getAttribute('data-tip')).toBe('Unsafe link — not opened');
			expect(open!.getAttribute('aria-label')).toBe('Open');
		} finally {
			await unmount(instance);
		}
	});

	it('does not disable an href-gated id on a target that has no url at all', async () => {
		// "No url" and "an unsafe url" are DIFFERENT answers, and only the second
		// should disable a control. `isSafeHref('')` is false, so a gate reading
		// `unsafeOpen` alone reported `true` for every target with no url — which
		// disabled a plain text-selection `copy` that nothing had ever gated.
		// Caught by the pre-existing announce test above, which registers a
		// host `copy` override over a text target.
		const { config, release } = (() => {
			const cfg = { text: { edit: ['copy'] } };
			return {
				config: cfg,
				release: registerContextAction({
					id: 'copy',
					label: 'Copy',
					run: () => Promise.resolve(true) as unknown as void
				})
			};
		})();
		try {
			const chain = makeChain();
			const editor = makeEditor(false, chain);
			const panel = createPanelState({ getReadonly: () => false });
			const bubble = createContextMenuState({
				getEditor: () => editor,
				getContainerEl: () => document.body,
				getReadonly: () => false,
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
					readonly: false,
					menus: config as unknown as EditorMenusConfig,
					withEditor: (fn: (e: Editor) => void) => {
						fn(editor);
						return true;
					},
					getEditor: () => editor
				}
			});
			await tick();
			try {
				const btn = [...document.body.querySelectorAll('button')].find(
					(b) => b.getAttribute('aria-label') === 'Copy'
				);
				expect(btn, 'the copy action renders').toBeTruthy();
				expect(btn!.disabled, 'and is not disabled for want of a url').toBe(false);
			} finally {
				await unmount(instance);
			}
		} finally {
			release();
		}
	});
});

/**
 * The bubble's form wrapper carries no pointer handler, and the toolbar's link
 * panel carries none either.
 *
 * `.ed-bubble-form` had `onpointerdown={(e) => e.stopPropagation()}`, with a
 * comment saying it "keeps the bubble's pointerdown-preventDefault from stealing
 * focus while typing in the shared form". That behaviour was already covered:
 * `BubbleShell`'s own `onpointerdown` returns early for any target matching
 * `TEXT_FIELD_SELECTOR` (`input, textarea`), which is what both forms' fields
 * are.
 *
 * What the handler cost is the real finding. `pointerdown` is in Svelte 5's
 * `DELEGATED_EVENTS` and the delegated walk breaks on `event.cancelBubble`,
 * which also halts NATIVE propagation at the mount root — so
 * `doc-listeners.ts`'s bubble-phase `document` `pointerdown` pair never fired
 * for any press inside these forms, and `tooltip.onDocPointerDown` was skipped.
 *
 * The asymmetry is the sharper half: the IDENTICAL shared form in the toolbar's
 * link panel (`PanelSwitch.svelte`) never had the wrapper, so one press behaved
 * differently on two surfaces rendering one component.
 */
describe('the bubble form wrapper does not swallow pointerdown', () => {
	it('no stopPropagation on the bubble form wrapper', () => {
		const src = readFileSync(
			resolve(process.cwd(), 'src/lib/editor/components/ContextBubble.svelte'),
			'utf8'
		);
		const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '');
		// Scoped to the wrapper, so an unrelated handler elsewhere in the file is
		// not caught by it.
		const wrapper = /<div\s+class="ed-bubble-form"[\s\S]*?>/.exec(code)?.[0];
		expect(wrapper, 'the wrapper is still there — it owns the group role').toBeTruthy();
		expect(wrapper, 'and it carries no pointer handler').not.toMatch(
			/onpointerdown|stopPropagation/
		);
	});

	it('BOTH surfaces that render the shared link form agree', () => {
		// The rule rather than the one site: `BubbleLinkForm` is rendered from two
		// callers, and neither may add a pointer handler of its own around it.
		for (const rel of [
			'src/lib/editor/components/ContextBubble.svelte',
			'src/lib/editor/components/PanelSwitch.svelte'
		]) {
			const code = readFileSync(resolve(process.cwd(), rel), 'utf8')
				.replace(/\/\*[\s\S]*?\*\//g, '')
				.replace(/<!--[\s\S]*?-->/g, '');
			expect(code, `${rel} renders the shared form`).toContain('BubbleLinkForm');
			expect(code, `${rel} does not stop pointerdown around it`).not.toMatch(
				/onpointerdown=\{\(e\) => e\.stopPropagation\(\)\}/
			);
		}
	});
});

/**
 * The action row is ONE loop over both action sources.
 *
 * It was two `{#each}` blocks over `actions` and `tableActions` with the render
 * ladder written out twice, and the second copy was quietly NARROWER: it omitted
 * the palette branch and the copy-confirmation hoist the first had. Merging them
 * fixed that and introduced the duplicate-key question the two loops never had —
 * see "renders an action listed in both sections once" above for the behavioural
 * half, and `rowActions`' own docstring for why the dedup keeps the text rows
 * first.
 *
 * The danger separator and the group separator were each written twice as well.
 */
describe('the bubble action row is directly owned by its toolbar role', () => {
	// The NESTING half of the ARIA contract, on the rendered tree.
	//
	// `BubbleShell` renders `role="toolbar"`, and `.ed-row` is `display: flex` —
	// a real box in the accessibility tree, not `display: contents` the way
	// `.ed-tgrid-row` is. Without `role="none"` on it, the shipped shape was
	// `toolbar` → `generic` → `button`, and composite-widget navigation
	// (TalkBack/VoiceOver toolbar mode, the JAWS virtual cursor) enumerates a
	// container's OWNED widgets — a generic box in the path stops that.
	//
	// `TableHandles.svelte` renders the SAME `BubbleButton`s as direct children of
	// the same `BubbleShell`, so the two bubbles had diverged on exactly the
	// property `BubbleShell` was extracted to unify. That divergence is invisible
	// to every role/name/tip fence in `a11y.test.ts`, because the roles were all
	// correct — only their NESTING was not. The reader is shared with the other
	// bubble's test file for the reason a copy per file is a reader that will
	// disagree between copies.
	afterEach(() => {
		document.body.replaceChildren();
	});

	it('renders a toolbar whose widgets are not behind an unnamed box', async () => {
		await mountBubble({
			inTable: false,
			readonly: false,
			menus: { text: { edit: ['bold', 'italic'] } }
		});
		expect(
			a11yNestingIsExercised(document.body),
			'the probe really rendered a toolbar that owns buttons'
		).toBe(true);
		expect(a11yNestingOffenders(document.body)).toEqual([]);
	});

	it('…and the table section, which renders through the same row', async () => {
		await mountBubble({
			inTable: true,
			readonly: false,
			menus: { table: { edit: ['addRowAfter'] } }
		});
		expect(a11yNestingIsExercised(document.body)).toBe(true);
		expect(a11yNestingOffenders(document.body)).toEqual([]);
	});
});

describe('the bubble action row is one loop over one list', () => {
	function actionRowSource(): string {
		const src = readFileSync(
			resolve(process.cwd(), 'src/lib/editor/components/ContextBubble.svelte'),
			'utf8'
		);
		const start = src.indexOf('{#snippet actionRow()}');
		expect(start, 'the snippet exists').toBeGreaterThan(-1);
		const code = src
			.slice(start)
			.replace(/\/\*[\s\S]*?\*\//g, '')
			.replace(/<!--[\s\S]*?-->/g, '');
		return code.slice(0, code.indexOf('{/snippet}'));
	}

	it('iterates the combined list once', () => {
		const row = actionRowSource();
		const loops = row.match(/\{#each\b/g) ?? [];
		expect(loops, 'exactly one loop, not one per action source').toHaveLength(1);
		expect(row, 'and it iterates rowActions').toMatch(/\{#each\s+rowActions\b/);
	});

	it('the ladder appears once, with the palette branch and the copy hoist', () => {
		const row = actionRowSource();
		expect(row.match(/\{#if pal\}/g) ?? [], 'one palette branch').toHaveLength(1);
		expect(row.match(/\{@const justCopied/g) ?? [], 'one copy hoist').toHaveLength(1);
		// A second loop carrying NEITHER is the whole finding.
		expect(row, 'no bare {#each tableActions}').not.toMatch(/\{#each\s+tableActions\b/);
	});

	it('still separates the two groups with one group separator', () => {
		const row = actionRowSource();
		expect(row, 'the boundary is the primary count').toMatch(/\{#if\s+i\s*===\s*primaryRowCount\}/);
		expect(row.match(/ed-sep ed-sep--tight/g) ?? []).toHaveLength(2);
	});

	it('the danger separator is guarded against being the first child', () => {
		// The regression. `primaryRowCount` is `-1` for exactly this reason — so
		// the GROUP divider is never a row's first flex child, which its own
		// docstring calls "a rendering fault". The danger divider three lines
		// below had no such guard, and `removeLink`/`removeImage` both carry
		// `danger: true` — so a host config that ordered one first
		// (`menus.link.edit: ['removeLink', 'open']`) painted a leading divider.
		// One rule, two spellings, and the second was missing the rule.
		const row = actionRowSource();
		expect(row, 'the danger arm tests the index').toMatch(
			/\{#if\s+entry\.action\.danger\s*&&\s*i\s*>\s*0\}/
		);
		// …and no separator arm is emitted WITHOUT a guard, so a future third
		// divider cannot land without the check. (The group's own arm is
		// guarded by the `-1` sentinel rather than an inline test, so the shape
		// this looks for is a bare `{#if entry.action.danger}` / `{#if danger}`
		// with nothing else in it.)
		const bareArm = /\{#if\s+(?:entry\.)?(?:action\.)?danger\s*\}\s*<span[^>]*ed-sep/;
		expect(row, 'no separator arm is unguarded').not.toMatch(bareArm);
	});
});

/**
 * The bubble's action dispatch is floated WITH its rejection handler.
 *
 * Fixing the INNER promise — `settleActionResult` never rejects, which is why
 * `runBubbleAction` can `await` it bare — left the OUTER one raw. `runBubbleAction` is `async`, so a synchronous throw anywhere
 * inside it becomes a rejected promise, and both callers passed it as
 * `() => runBubbleAction(...)`, which floats it: a floating surface has no
 * status row, so the whole cost was an unhandled rejection in the console on a
 * button press. The handler is `fireAndForget`'s for the same reason the module
 * uses it everywhere else — the `void` and the `.catch(` are independent halves,
 * so dropping either one compiles.
 *
 * Both assertions are SHAPE, because the throw is not reachable through the
 * module's own code (every editor read in the function is guarded) and the only
 * remaining sources are host-injected getters on an `internals` seam. A
 * behavioural test would have to make a getter throw, which tests the harness
 * rather than the rule.
 */
describe('the bubble action dispatch carries its rejection handler', () => {
	function bubbleScript(): string {
		return readFileSync(
			resolve(process.cwd(), 'src/lib/editor/components/ContextBubble.svelte'),
			'utf8'
		)
			.replace(/\/\*[\s\S]*?\*\//g, '')
			.replace(/<!--[\s\S]*?-->/g, '');
	}

	it('calls runBubbleAction exactly once, and inside fireAndForget', () => {
		const script = bubbleScript();
		// The declaration and the one call. Comments are already stripped, so the
		// docstring's mentions do not inflate the count.
		expect(script.match(/\brunBubbleAction\s*\(/g) ?? []).toHaveLength(2);
		expect(script).toMatch(/fireAndForget\(\s*runBubbleAction\(/);
	});

	it('floats it through neither an inline arrow nor a bare handler prop', () => {
		const script = bubbleScript();
		// The two spellings that were shipped. Each is a way of calling an async
		// function and throwing its promise away.
		expect(script, 'nothing arrows straight at it').not.toMatch(/=>\s*runBubbleAction\s*\(/);
		expect(script, 'and it is not handed out as a handler either').not.toMatch(
			/on(?:click|action)=\{runBubbleAction\}/
		);
	});
});

/**
 * One row, one implementation of "is this action unavailable".
 *
 * The `{#each}` over the merged action list has TWO branches. The ordinary one
 * renders a `TipWrap` + `BubbleButton` disabled by `isActionDisabled(action.id)`;
 * the PALETTE one — taken whenever a registry action declares a `palette` —
 * rendered a bare `PanelTrigger` with no guard at all. Two shapes of row, two
 * states: one computed and one assumed.
 *
 * It was safe only because `bubble-actions.ts`'s `disabled()` answers `false` for
 * every palette id, which is a fact about TODAY'S ids and not a rule: `menus` is
 * a host prop, so registering an action that both declares a palette and carries
 * an href-gated id is a supported configuration that rendered a live trigger for
 * an action the dispatch refuses. The panel id here is `'open'`, which is
 * href-gated for exactly the reason `copy` is: an unsafe href on the clipboard
 * executes somewhere else.
 */
describe('the bubble palette row goes through the disabled predicate too', () => {
	/**
	 * A palette-only action (the registry demands exactly one of run/hook/
	 * palette), listed alongside one ordinary row so the two shapes can be read in
	 * the SAME mount: the refused palette row and a neighbour that is not refused.
	 */
	function paletteActionOnAnHrefGatedId() {
		return {
			menus: { text: { edit: ['open', 'bold'] } },
			release: registerContextAction({ id: 'open', label: 'Open link', palette: 'color' })
		};
	}

	function rowFor(label: string) {
		const el = [...document.body.querySelectorAll<HTMLButtonElement>('.ed-row button')].find(
			(b) => b.getAttribute('aria-label') === label
		);
		expect(el, `the "${label}" row rendered`).toBeTruthy();
		return el!;
	}

	beforeEach(() => {
		document.body.replaceChildren();
	});

	it('disables a palette row whose action id the predicate refuses', async () => {
		const { menus, release } = paletteActionOnAnHrefGatedId();
		try {
			const { instance, bubble } = await mountBubble({ inTable: false, readonly: false, menus });
			// The target's URL is what the predicate reads, and it is unsafe —
			// `isSafeHref('javascript:…')` is false, which is the state an editor's
			// own href gate also refuses. `adoptLinkMirror`, the store's one writer
			// for the mirror field, rather than an assignment the public shape does
			// not offer.
			bubble.adoptLinkMirror('javascript:alert(1)', true);
			await tick();

			expect(rowFor('Open link').disabled, 'the refused palette row is disabled').toBe(true);
			// Non-vacuity, and the point of the fix: the SAME predicate, called with
			// the same shape of id, leaves its ordinary neighbour alone — so the row
			// is not "everything on the row is disabled".
			expect(rowFor('Bold').disabled, 'its neighbour still is not').toBe(false);
			await unmount(instance);
		} finally {
			release();
		}
	});

	it('leaves the same palette row live for a safe target url', async () => {
		// The other direction, without which the test above would pass for a
		// trigger that renders disabled unconditionally.
		const { menus, release } = paletteActionOnAnHrefGatedId();
		try {
			const { instance, bubble } = await mountBubble({ inTable: false, readonly: false, menus });
			bubble.adoptLinkMirror('https://example.com/page', true);
			await tick();
			expect(rowFor('Open link').disabled, 'a safe target opens its palette').toBe(false);
			await unmount(instance);
		} finally {
			release();
		}
	});

	it('still renders the built-in palette rows enabled on the default config', async () => {
		// The config that ships: `color` and `highlight` declare palettes and
		// nothing refuses them, so the predicate has to leave them alone. This is
		// what would catch a fix that reads `isActionDisabled` for every action
		// rather than the palette branch's own ids.
		const { instance } = await mountBubble({ inTable: false, readonly: false });
		try {
			const palettes = [...document.body.querySelectorAll<HTMLButtonElement>('.ed-cmb')];
			expect(palettes.length, 'the default text menu renders palette rows').toBeGreaterThan(0);
			for (const p of palettes) expect(p.disabled, p.getAttribute('aria-label') ?? '').toBe(false);
		} finally {
			await unmount(instance);
		}
	});
});
