/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, afterEach, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import BubbleShell from './BubbleShell.svelte';

/**
 * The bubble CONTAINER, shared by `ContextBubble` and `TableHandles`.
 *
 * It had no test because it did not exist: both surfaces wrote the element out
 * themselves — the `ed-bubble` class and its `is-below` flip, the
 * `role`/`aria-label`/`aria-orientation` trio, the `handleBubbleKeys` bridge, the
 * `onfocusin`/`onfocusout` latch pair and a ~10-line `bubbleKeys` wrapper each.
 * ~30 shared lines across two files, already diverged on the first frame (the
 * table bubble hides until measured; the selection bubble paints unclamped), and
 * with nothing that stops the next attribute joining only one of them.
 *
 * So this is tested at the seam the two surfaces actually share, rather than twice
 * through each of them: the behaviours below are the ones a future caller could
 * silently opt out of by passing a prop, and the `role`/`aria-orientation` pairing
 * is the one an assistive technology reads.
 */

let instances: unknown[] = [];

afterEach(() => {
	for (const instance of instances) unmount(instance as never);
	instances = [];
	document.body.innerHTML = '';
});

function render(props: Record<string, unknown>) {
	// One surface at a time: a test that renders two and then queries
	// `document` gets the FIRST one, which is how every assertion below passed
	// against the wrong element before the helper tore down the previous mount.
	for (const instance of instances) unmount(instance as never);
	instances = [];
	document.body.innerHTML = '';
	const instance = mount(BubbleShell, {
		target: document.body,
		props: {
			label: 'Editor actions',
			left: 10,
			top: 20,
			// Required by the component, so the helper states it: a defaulted
			// orientation is exactly the bug that made `aria-orientation` appear on
			// a dialog (see the component's prop comment).
			orientation: 'horizontal',
			keys: { container: null, close: vi.fn(), focusDocument: vi.fn() },
			...props
		} as never
	});
	instances.push(instance);
	flushSync();
	return {
		el: document.querySelector('.ed-bubble') as HTMLElement,
		instance
	};
}

describe('BubbleShell', () => {
	it('positions and names itself from the props', () => {
		const { el } = render({ label: 'Table actions', left: 12, top: 34, below: true });
		expect(el.style.left).toBe('12px');
		expect(el.style.top).toBe('34px');
		expect(el.classList.contains('is-below')).toBe(true);
		expect(el.getAttribute('aria-label')).toBe('Table actions');
		// The extra class rides alongside `ed-bubble` rather than replacing it.
		const extra = render({ extraClass: 'tbl-bubble' });
		expect(extra.el.classList.contains('tbl-bubble')).toBe(true);
		const card = render({ extraClass: 'ed-bubble--card' });
		expect(card.el.classList.contains('ed-bubble--card')).toBe(true);
	});

	it('paints a form surface as a dialog with NO orientation', () => {
		// `aria-orientation` is meaningless on a dialog, and a screen reader
		// announcing "horizontal" for one is a false claim about the widget.
		const toolbar = render({ role: 'toolbar' }).el;
		expect(toolbar.getAttribute('role')).toBe('toolbar');
		expect(toolbar.getAttribute('aria-orientation')).toBe('horizontal');

		const dialog = render({ role: 'dialog', orientation: undefined }).el;
		expect(dialog.getAttribute('role')).toBe('dialog');
		expect(dialog.hasAttribute('aria-orientation')).toBe(false);
	});

	it('consumes only the axis it DECLARES', () => {
		// The invariant, and the same one `Toolbar.test.ts` fences for the bar: the
		// axis a surface CONSUMES is the axis it DECLARES. `handleBubbleKeys` used
		// to hardcode `arrows: 'both'`, so both bubbles repeated it — ArrowUp/ArrowDown
		// were consumed and roved SIDEWAYS along a single-row flex pill (the inverse
		// of the spatial mapping ARIA expects) and, being consumed, took page
		// scrolling away from a keyboard user. That matters here because the editor
		// sits inside a tall scrollable card.
		//
		// Asserted on the MOUNTED shell and its declared `aria-orientation`, because
		// the failure is a disagreement between the markup and the handler and
		// neither can see the other. `BubbleShell` now DERIVES the axis from
		// `orientation`, which is what makes the pair unfalsifiable by a caller.
		const press = (el: HTMLElement, key: string) => {
			const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
			el.dispatchEvent(e);
			return e.defaultPrevented;
		};

		// A rovable set, and the shell as its own container: `handleMenuKeys`
		// collects against `opts.container` first and returns false on an empty
		// set, so without real buttons nothing is consumed and the axis could not
		// be observed at all.
		const withButtons = (props: Record<string, unknown>) => {
			const { el } = render({
				...props,
				keys: {
					container: null,
					close: vi.fn(),
					focusDocument: vi.fn(),
					...(props.keys as object)
				}
			});
			for (let i = 0; i < 3; i++) {
				const b = document.createElement('button');
				b.type = 'button';
				b.className = 'ed-cmb';
				el.appendChild(b);
			}
			// Re-point the container at the now-populated element.
			return render({
				...props,
				keys: {
					container: el,
					close: vi.fn(),
					focusDocument: vi.fn(),
					...(props.keys as object)
				}
			}).el;
		};

		const horizontal = withButtons({ role: 'toolbar' });
		expect(horizontal.getAttribute('aria-orientation')).toBe('horizontal');
		expect(press(horizontal, 'ArrowRight'), 'ArrowRight is the pill axis').toBe(true);
		expect(press(horizontal, 'ArrowLeft'), 'ArrowLeft is the pill axis').toBe(true);
		expect(press(horizontal, 'ArrowDown'), 'ArrowDown belongs to the page').toBe(false);
		expect(press(horizontal, 'ArrowUp'), 'ArrowUp belongs to the page').toBe(false);
		// Home/End are axis-independent and stay ours.
		expect(press(horizontal, 'Home')).toBe(true);
		expect(press(horizontal, 'End')).toBe(true);

		// A FORM surface stacks its controls, so all four arrows are its own — the
		// one case where `both` is the honest answer, and it is reached by the
		// absence of an orientation rather than by a second literal.
		const dialog = withButtons({ role: 'dialog', orientation: undefined });
		expect(dialog.hasAttribute('aria-orientation')).toBe(false);
		expect(press(dialog, 'ArrowDown')).toBe(true);
		expect(press(dialog, 'ArrowUp')).toBe(true);

		// …and an explicit `arrows` still wins, which is the link preview card's
		// exception: it stacks a URL above a row of actions, so it is genuinely
		// two-dimensional while its shell still declares `horizontal`.
		const card = withButtons({
			role: 'toolbar',
			keys: { arrows: 'both' }
		});
		expect(press(card, 'ArrowDown'), 'the card states its own axis').toBe(true);
		expect(press(card, 'ArrowRight'), 'the card states its own axis').toBe(true);
	});

	it('hides an unmeasured surface from focus AND from assistive tech', () => {
		// The half that had already diverged. `inert` is what removes the controls
		// from the tab order; `aria-hidden` alone does not, and `visibility: hidden`
		// alone does not either — so all three appear together or the table bubble
		// is focusable before it has a width to clamp against.
		const el = render({ unmeasured: true }).el;
		// Read as a PROPERTY, not `hasAttribute`. `inert` is a reflected boolean
		// in every engine and in jsdom, and Svelte writes the property — so
		// `hasAttribute` reads the wrong thing here, and would have let
		// `inert=''` (a FALSY value that does nothing) pass as a working guard.
		expect((el as unknown as { inert?: boolean }).inert).toBe(true);
		expect(el.getAttribute('aria-hidden')).toBe('true');
		// As a CLASS, not an inline style. The hiding used to be a JS string
		// assembled in the `style` attribute, which put it beyond
		// `a11y.test.ts`'s "every emitted class is styled by the module" fence —
		// the one piece of presentation in the module nothing could check — and
		// made it unoverridable without `!important`. The class is now
		// fence-visible and host-overridable.
		expect(el.classList.contains('ed-bubble--unmeasured')).toBe(true);
		expect(el.style.visibility).toBe('');

		const measured = render({ unmeasured: false }).el;
		expect((measured as unknown as { inert?: boolean }).inert).toBeFalsy();
		expect(measured.hasAttribute('aria-hidden')).toBe(false);
		expect(measured.classList.contains('ed-bubble--unmeasured')).toBe(false);
		expect(measured.style.visibility).toBe('');
	});

	it('keeps editor focus on a control press, except on editable targets', () => {
		// `pointer="prevent"`: buttons must not move focus out of the document, but
		// links, inputs and the editable surface keep native behaviour (drag,
		// selection, AT focus).
		const el = render({ pointer: 'prevent' }).el;
		const button = document.createElement('button');
		button.type = 'button';
		el.appendChild(button);
		const onButton = new MouseEvent('pointerdown', { bubbles: true, cancelable: true });
		button.dispatchEvent(onButton);
		expect(onButton.defaultPrevented).toBe(true);

		const input = document.createElement('input');
		el.appendChild(input);
		const onInput = new MouseEvent('pointerdown', { bubbles: true, cancelable: true });
		input.dispatchEvent(onInput);
		expect(onInput.defaultPrevented).toBe(false);
	});

	it('leaves the press un-prevented in `stop` mode, and keeps it off `window`', () => {
		// The table bubble's mode: its contents are all buttons and it must not
		// swallow a click on the surrounding table, so it stops propagation and
		// leaves the default alone.
		//
		// The listener is on `window` rather than on `document.body` for a reason
		// worth recording, because it is the ONLY level this can honestly assert.
		// Svelte 5 DELEGATES `pointerdown` (it is in the framework's
		// `DELEGATED_EVENTS`, alongside `focusin`/`keydown`), so the handler is
		// invoked from a single root listener rather than from the element — which
		// means `stopPropagation()` cannot retract native propagation that has
		// already reached that root. Measured here: the event still reaches
		// `document.body`, and does NOT reach `document` or `window`.
		//
		// That is nevertheless the level the contract is about: this module's two
		// window-level pointer gates are `state/hover.ts`'s tracker and
		// `TableHandles`' own, both on `window`. So the table bubble still does
		// what it was written to do — a press inside it never closes the hover
		// tracker — and a test asserting `document.body` never sees the event would
		// be asserting a framework implementation detail rather than the behaviour.
		const el = render({ pointer: 'stop' }).el;
		const button = document.createElement('button');
		button.type = 'button';
		el.appendChild(button);
		const atWindow: string[] = [];
		const onWindow = () => atWindow.push('window');
		window.addEventListener('pointerdown', onWindow);
		try {
			const e = new MouseEvent('pointerdown', { bubbles: true, cancelable: true });
			button.dispatchEvent(e);
			expect(e.defaultPrevented).toBe(false);
			expect(atWindow).toEqual([]);
		} finally {
			window.removeEventListener('pointerdown', onWindow);
		}
	});

	it("hands focusout to the caller's latch and does not swallow focusin", () => {
		// The latch is a PAIR split across the boundary: the shell writes the
		// `focused` prop on `focusin`, and hands `focusout` to the caller's
		// `bubbleFocusLatch`. Splitting them is what let each bubble write its own
		// `onfocusin` before this component existed.
		//
		// Only the readable half is asserted here, and deliberately: Svelte's
		// `mount()` returns only `$destroy`/`$on`/`$set` — no prop accessors — so a
		// plain mount cannot observe the write-back. The write IS covered, through
		// a real `$bind:` binding, in `TableHandles.test.ts` ("records that the
		// bubble took focus"), which exercises this exact path.
		const onfocusout = vi.fn();
		const { el } = render({ focused: false, onfocusout });

		el.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
		flushSync();
		// Not swallowed: the shell writes its prop and nothing else.
		expect(onfocusout).not.toHaveBeenCalled();

		el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
		flushSync();
		expect(onfocusout).toHaveBeenCalled();
	});

	it('routes Escape through the shared contract and hands focus back', () => {
		// `handleBubbleKeys` is `roving.ts`'s; this asserts the shell is what calls
		// it, since a wrapper either surface owns can stop calling it.
		const close = vi.fn();
		const focusDocument = vi.fn();
		// The container is the element the shell renders, so it does not exist
		// until after the mount — which is exactly the shape both surfaces hit,
		// since each passes its own `bind:`-bound element. A GETTER models it: the
		// object identity the closure captured is the object that answers.
		let container: HTMLElement | null = null;
		const { el } = render({
			keys: {
				get container() {
					return container;
				},
				close,
				focusDocument
			}
		});
		container = el;
		flushSync();

		el.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
		);
		expect(close).toHaveBeenCalled();
		expect(focusDocument).toHaveBeenCalled();
	});
});
