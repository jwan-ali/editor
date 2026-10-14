/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import { createTooltipState } from './tooltip.svelte';

function tipEl(label: string, kbd?: string): HTMLButtonElement {
	const el = document.createElement('button');
	el.dataset.tip = label;
	if (kbd) el.dataset.kbd = kbd;
	document.body.appendChild(el);
	return el;
}

describe('tooltip state', () => {
	it('show/hide cycle', () => {
		const t = createTooltipState();
		const el = tipEl('Hello', '⌘K');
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

	it('destroy clears pending timer without throwing', () => {
		const t = createTooltipState();
		const el = tipEl('x');
		vi.useFakeTimers();
		t.showTipFor(el);
		t.destroy();
		vi.advanceTimersByTime(1000);
		expect(t.tip).toBe(null);
		vi.useRealTimers();
		el.remove();
	});

	it('pointerover on new tip replaces previous', () => {
		const t = createTooltipState();
		vi.useFakeTimers();
		const a = tipEl('A');
		const b = tipEl('B');
		t.showTipFor(a);
		// Simulate moving to B before A's timer fires
		t.onDocPointerOver({ target: b } as unknown as PointerEvent);
		vi.advanceTimersByTime(500);
		expect(t.tip?.label).toBe('B');
		vi.useRealTimers();
		a.remove();
		b.remove();
	});

	it('direct target switch unlinks the previous aria-describedby', () => {
		const t = createTooltipState();
		const a = tipEl('A');
		const b = tipEl('B');
		t.showTipFor(a, 0);
		expect(a.getAttribute('aria-describedby')).toBe(t.tipId);
		t.showTipFor(b, 0);
		expect(a.getAttribute('aria-describedby')).toBe(null);
		expect(b.getAttribute('aria-describedby')).toBe(t.tipId);
		t.destroy();
		a.remove();
		b.remove();
	});

	it('preserves host aria-describedby tokens', () => {
		const t = createTooltipState();
		const el = tipEl('Existing');
		el.setAttribute('aria-describedby', 'host-help');
		t.showTipFor(el, 0);
		expect(el.getAttribute('aria-describedby')).toBe(`host-help ${t.tipId}`);
		t.hideTip();
		expect(el.getAttribute('aria-describedby')).toBe('host-help');
		el.remove();
	});

	it('does NOT describe an element whose tip IS its accessible name', () => {
		// THE MUTATION THIS GUARDS: deleting the `label === tip` early return in
		// `setDescribedBy` makes `describedBy` become the tip id here.
		//
		// WCAG 2.5.3 requires a description to AT LEAST INCLUDE the visible label;
		// a description identical to the accessible name adds nothing and costs a
		// screen-reader user a second reading of the same words.
		//
		// `TipWrap`'s disabled proxy carries both `aria-label={label ?? tip}` and
		// `data-tip={tip}`, and `IconToggle` defaults `tip` to its `label`. With no
		// `reason` — the common case — the two were the same string, so every
		// disabled toolbar button, every find stepper, the find toggles and the
		// replace chevron announced their name twice. The module had already fixed
		// this twice by hand (`LinkForm.svelte`'s distinct 'Open link — unavailable
		// until the URL is valid'), and `a11y.test.ts`'s `DELIBERATE_SPLITS`
		// registers the prop pair as intentional, so no fence could see it.
		const t = createTooltipState();
		const el = tipEl('Undo');
		el.setAttribute('aria-label', 'Undo');
		t.showTipFor(el, 0);
		expect(el.getAttribute('aria-describedby')).toBe(null);
		// The VISUAL tip still fires — the label is still the best thing to show
		// on hover for an icon-only button, and suppressing it would trade an a11y
		// win for a UX loss. Only the DESCRIPTION link is dropped.
		expect(t.tip?.label).toBe('Undo');

		// …and the additive case still links, or the guard would be "never
		// describe anything". This is the `reason` shape: a NAME and a distinct
		// DESCRIPTION, which is what the rule actually asks for.
		const described = tipEl('Open link — unavailable until the URL is valid');
		described.setAttribute('aria-label', 'Open link');
		t.showTipFor(described, 0);
		expect(described.getAttribute('aria-describedby')).toBe(t.tipId);

		t.destroy();
		el.remove();
		described.remove();
	});
	it('touch pointerover never schedules a tip; touch-tap focus stays silent', () => {
		const t = createTooltipState();
		vi.useFakeTimers();
		const el = tipEl('Touch');
		t.onDocPointerOver({ target: el, pointerType: 'touch' } as unknown as PointerEvent);
		vi.advanceTimersByTime(1000);
		expect(t.tip).toBe(null);
		t.onDocPointerDown({ pointerType: 'touch' } as unknown as PointerEvent);
		t.onDocFocusIn({ target: el } as unknown as FocusEvent);
		vi.advanceTimersByTime(1000);
		expect(t.tip).toBe(null);
		vi.useRealTimers();
		el.remove();
	});

	it('pointerover on a non-tip target hides the open tip', () => {
		const t = createTooltipState();
		vi.useFakeTimers();
		const el = tipEl('A');
		const plain = document.createElement('div');
		document.body.appendChild(plain);
		t.showTipFor(el);
		vi.advanceTimersByTime(500);
		expect(t.tip?.label).toBe('A');
		t.onDocPointerOver({ target: plain } as unknown as PointerEvent);
		expect(t.tip).toBe(null);
		vi.useRealTimers();
		el.remove();
		plain.remove();
	});

	it('focusin shows the tip (keyboard users), focusout hides it', () => {
		const t = createTooltipState();
		vi.useFakeTimers();
		const el = tipEl('Focus tip');
		t.onDocFocusIn({ target: el } as unknown as FocusEvent);
		vi.advanceTimersByTime(500);
		expect(t.tip?.label).toBe('Focus tip');
		t.onDocFocusOut({ target: el } as unknown as FocusEvent);
		expect(t.tip).toBe(null);
		vi.useRealTimers();
		el.remove();
	});

	it('tip is not shown for a target removed before the timer fires', () => {
		const t = createTooltipState();
		vi.useFakeTimers();
		const el = tipEl('Gone');
		t.showTipFor(el);
		el.remove();
		vi.advanceTimersByTime(500);
		expect(t.tip).toBe(null);
		vi.useRealTimers();
	});

	it('skips elements with an empty tip instead of showing an empty bubble', () => {
		const t = createTooltipState();
		vi.useFakeTimers();
		const el = tipEl('');
		t.showTipFor(el);
		vi.advanceTimersByTime(1000);
		expect(t.tip).toBe(null);
		vi.useRealTimers();
		el.remove();
	});

	it('pointerover on an empty-tip element hides the open tip', () => {
		const t = createTooltipState();
		vi.useFakeTimers();
		const el = tipEl('A');
		const empty = tipEl('');
		t.showTipFor(el);
		vi.advanceTimersByTime(500);
		expect(t.tip?.label).toBe('A');
		t.onDocPointerOver({ target: empty } as unknown as PointerEvent);
		vi.advanceTimersByTime(1000);
		expect(t.tip).toBe(null);
		vi.useRealTimers();
		el.remove();
		empty.remove();
	});

	it('reclampTip corrects the center from the measured width, no-ops otherwise', () => {
		const t = createTooltipState();
		const el = tipEl('Hello', '⌘K');
		vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
			left: 10,
			width: 40,
			top: 200,
			bottom: 220,
			right: 50,
			height: 20,
			x: 10,
			y: 200,
			toJSON: () => ({})
		} as DOMRect);
		t.showTipFor(el, 0);
		const before = t.tip!.x;
		// A wider-than-estimated pill shifts the clamped center.
		t.reclampTip(300);
		expect(t.tip!.x).not.toBe(before);
		const settled = t.tip!.x;
		t.reclampTip(300);
		expect(t.tip!.x).toBe(settled);
		// Garbage measurements never move the tip.
		t.reclampTip(NaN);
		t.reclampTip(0);
		expect(t.tip!.x).toBe(settled);
		el.remove();
	});

	it('refuses to show a tip after destroy', () => {
		// `createTooltipState` is an `internals` rewire seam, where teardown
		// order is the host's problem. Without the latch a late `showTipFor`
		// would re-arm the timer and re-attach `aria-describedby` to a dead
		// component.
		vi.useFakeTimers();
		try {
			const t = createTooltipState();
			const el = tipEl('Hello');
			t.destroy();
			t.showTipFor(el);
			vi.advanceTimersByTime(1000);
			expect(t.tip).toBe(null);
			expect(el.getAttribute('aria-describedby')).toBe(null);
		} finally {
			vi.useRealTimers();
		}
	});
});
