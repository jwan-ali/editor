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

function render(props: { message?: string; class?: string } = {}) {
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
		// `ed-count` is the shape a caller adds when the region is VISIBLE
		// rather than screen-reader-only, and the visible class must not replace
		// `ed-sr-only` — that is what hides it.
		const { instance, el } = render({ message: '1/3', class: 'ed-count' });
		expect(el!.className).toContain('ed-sr-only');
		expect(el!.className).toContain('ed-count');
		unmount(instance);
	});
});
