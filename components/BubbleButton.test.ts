/**
 * @vitest-environment jsdom
 *
 * `BubbleButton` is the chrome both floating surfaces share, and the two
 * snippets it replaced had already drifted once in exactly the way a duplicated
 * `aria-pressed` drifts (one had `class:is-on`, the other did not). The pairing
 * and the mirroring are the whole point of the extraction, so they are pinned
 * here rather than left to the module-wide walkers in `a11y.test.ts` — those
 * fence the markup of whatever a component writes, and cannot tell which
 * component decided to write it.
 *
 * The ICON chain (`icon` → `action.icon` → `fallbackIcon`) is not tested here:
 * exercising it needs a real Svelte component, and `TableHandles.test.ts`
 * already mounts that surface with its real lucide icons and queries
 * `.ed-cmb` — so the chain, including the `deleteTable` fallback, runs through
 * this component in a suite that already exists.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount, unmount } from 'svelte';
import BubbleButton from './BubbleButton.svelte';

type Props = {
	action: { id: string; label: string; danger?: boolean };
	label: string;
	pressed?: boolean;
	disabled?: boolean;
	iconClass?: string;
	dataTip?: string;
	onclick: () => void;
};

// Each render gets its own target element, so a test can mount several variants
// and assert on one without the earlier ones shadowing it in a `document.body`
// query — and Svelte 5's `mount` hands back the component's exports, not a
// container, so the per-instance element has to be the target itself.
const mounted: { instance: ReturnType<typeof mount>; target: HTMLElement }[] = [];
afterEach(async () => {
	while (mounted.length) {
		const { instance, target } = mounted.pop()!;
		await unmount(instance);
		target.remove();
	}
});

function render(overrides: Partial<Props> = {}) {
	const props: Props = {
		action: { id: 'bold', label: 'Bold' },
		label: 'Bold',
		onclick: vi.fn(),
		...overrides
	};
	const target = document.createElement('div');
	document.body.appendChild(target);
	mounted.push({ instance: mount(BubbleButton, { target, props }), target });
	const el = target.querySelector('button');
	if (!el) throw new Error('no button rendered');
	return { el, props };
}

describe('BubbleButton', () => {
	it('renders the toggle chrome and fires the handler', () => {
		const { el, props } = render();
		expect(el.className).toContain('ed-cmb');
		expect(el.getAttribute('aria-label')).toBe('Bold');
		el.click();
		expect(props.onclick).toHaveBeenCalledTimes(1);
	});

	it('mirrors `pressed` onto `is-on` — the half the stylesheet actually reads', () => {
		// NO stylesheet keys off `aria-pressed`, so a missing `is-on` means the
		// control announces "pressed" to a screen reader while rendering
		// pixel-identical to its neighbours. That is the bug this component
		// exists to make unrepeatable, so it is asserted in all three states.
		expect(render({ pressed: true }).el.classList.contains('is-on')).toBe(true);
		expect(render({ pressed: false }).el.classList.contains('is-on')).toBe(false);
		// `undefined` is "not a toggle": no `is-on`, and no `aria-pressed` either.
		const plain = render({ pressed: undefined }).el;
		expect(plain.classList.contains('is-on')).toBe(false);
		expect(plain.hasAttribute('aria-pressed')).toBe(false);
		// And the two halves travel together in the pressed case.
		const on = render({ pressed: true }).el;
		expect(on.getAttribute('aria-pressed')).toBe('true');
		expect(on.classList.contains('is-on')).toBe(true);
	});

	it('keeps the accessible name and the tip as separate channels', () => {
		// `TableHandles` owns its tip (no wrapper) and `ContextBubble` does not
		// (its `TipWrap` does). Both spellings have to render without the other —
		// a surface that set both would show the tooltip twice.
		const owns = render({ dataTip: 'Bold' }).el;
		expect(owns.getAttribute('data-tip')).toBe('Bold');
		expect(owns.getAttribute('aria-label')).toBe('Bold');
		expect(render({ dataTip: undefined }).el.hasAttribute('data-tip')).toBe(false);
	});

	it('applies the danger modifier and a real `disabled` attribute', () => {
		expect(
			render({ action: { id: 'x', label: 'X', danger: true } }).el.classList.contains('ed-danger')
		).toBe(true);
		expect(render().el.classList.contains('ed-danger')).toBe(false);
		expect(render({ disabled: true }).el.hasAttribute('disabled')).toBe(true);
		expect(render({ disabled: false }).el.hasAttribute('disabled')).toBe(false);
	});
});
