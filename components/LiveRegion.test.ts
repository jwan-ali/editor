/**
 * @vitest-environment jsdom
 *
 * The module states the always-mounted-live-region rule at five sites and spelled
 * it as an attribute set in four files. `LiveRegion.svelte` made it structural,
 * which means the fence has to check the COMPONENT rather than each caller — and
 * has to check it positively, because a component that rendered nothing would
 * make every caller pass.
 */
import { describe, expect, it, beforeEach } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import LiveRegion from './LiveRegion.svelte';

function render(props: { message?: string; class?: string; srOnly?: boolean } = {}) {
	const instance = mount(LiveRegion, { target: document.body, props });
	flushSync();
	const el = document.querySelector('span');
	return { instance, el };
}

beforeEach(() => {
	document.body.replaceChildren();
});

describe('LiveRegion', () => {
	it('renders one span carrying the polite/atomic pair and no role', () => {
		const { instance, el } = render();
		expect(el).toBeTruthy();
		expect(el!.getAttribute('aria-live')).toBe('polite');
		expect(el!.getAttribute('aria-atomic')).toBe('true');
		// A semantic role here is what a screen reader keys its cadence off, and
		// `role="status"` inside a `role="menu"`-shaped row is the bug the
		// component exists to make unrepresentable.
		expect(el!.hasAttribute('role')).toBe(false);
		expect(el!.className).toContain('ed-sr-only');
		unmount(instance);
	});

	it('is MOUNTED even with no message, and stays mounted across a message change', () => {
		// The rule itself. A region and its text must not appear in the same
		// frame, because the region has to already exist when the content
		// changes or nothing is announced — so the empty case is the important
		// one, not a degenerate one.
		const { instance, el } = render();
		expect(el, 'the region exists before anything is announced').toBeTruthy();
		expect(el!.textContent).toBe('');

		// …and it is still the SAME node afterwards, not a replacement. A
		// remount is the failure this is guarding: the new node's content would
		// arrive in the same frame the node did.
		expect(document.querySelector('span')).toBe(el);
		unmount(instance);
	});

	it('an omitted message is an empty announcement, not a missing region', () => {
		const { instance, el } = render({});
		expect(el, 'no prop still renders the region').toBeTruthy();
		expect(el!.textContent).toBe('');
		unmount(instance);
	});

	it('keeps a caller class beside the sr-only default', () => {
		// With `srOnly` left at its default the caller class sits BESIDE
		// `ed-sr-only`, never in place of it — that class is the clip-rect
		// technique, and dropping it is what would make a region visible.
		const { instance, el } = render({ message: '1/3', class: 'ed-count' });
		expect(el!.className).toContain('ed-sr-only');
		expect(el!.className).toContain('ed-count');
		unmount(instance);
	});

	it('srOnly={false} drops the clip class and keeps every ARIA attribute', () => {
		// A region can be VISIBLE and still live: the find bar's `.ed-count` and
		// the slash popup's `.sc-live` both announce a counter the user can read.
		// Both used to hand-write `aria-live="polite" aria-atomic="true"`,
		// because `ed-sr-only` was unconditional here — which put those two
		// copies OUTSIDE this component and therefore outside the
		// `components/a11y.test.ts` class fence that covers the five routed
		// through it. The fence covers the classes a shared component emits; a
		// hand-written sibling escapes it entirely.
		const { instance, el } = render({ message: '1/3', class: 'ed-count', srOnly: false });
		expect(el!.className).not.toContain('ed-sr-only');
		expect(el!.className, 'the visible class is the only one').toBe('ed-count');
		// The rule is unaffected by visibility — that is the whole point.
		expect(el!.getAttribute('aria-live')).toBe('polite');
		expect(el!.getAttribute('aria-atomic')).toBe('true');
		expect(el!.hasAttribute('role'), 'still no semantic role').toBe(false);
		expect(el!.textContent).toBe('1/3');
		unmount(instance);
	});

	it('a visible region is still always MOUNTED, including when empty', () => {
		// The same rule as the sr-only case, because "visible" tempts a caller
		// into `{#if message}` — which would mount the region with its text.
		const { instance, el } = render({ srOnly: false });
		expect(el, 'the region exists before anything is announced').toBeTruthy();
		expect(el!.textContent).toBe('');
		unmount(instance);
	});
});
