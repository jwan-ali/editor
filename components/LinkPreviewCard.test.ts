/**
 * @vitest-environment jsdom
 *
 * The card decides whether `href` becomes an anchor, and that decision used to be
 * a PROP.
 *
 * `href` and `safe` had to agree and nothing checked that they did: the card
 * renders `<a href>` only when `safe` is true, so a caller that computed `safe`
 * from a frame earlier than the `href` it rendered beside it renders
 * `<a href="javascript:…">` — an anchor with an arbitrary scheme — with no error,
 * no warning and a green suite. The parent (`ContextBubble`) held the same
 * tension as a `$derived` next to a prop, which is a shape a re-render cannot
 * make wrong by itself.
 *
 * So `safe` is DERIVED from `href` inside the card and the prop is gone: the
 * unsafe combination is unrepresentable rather than merely forbidden. The test
 * pins the OUTPUT — an anchor or a span — because the claim being defended is
 * about what the DOM contains, and a test that asserted the prop's absence would
 * pass for a card that rendered nothing.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import LinkPreviewCard from './LinkPreviewCard.svelte';

type Props = {
	href: string;
	actions: { id: string; label: string }[];
	disabled: (id: string) => boolean;
	disabledReason: (id: string) => string | null;
	copied: (id: string) => boolean;
	onaction: (action: { id: string; label: string }) => void;
};

// Each render gets its own target, so a case that mounts two cards cannot read
// the first one's anchor out of the second's subtree.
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
		href: 'https://example.com/page',
		// One action, so the row is not vacuously empty: the card renders the URL
		// whether or not a menu lists anything.
		actions: [{ id: 'open', label: 'Open' }],
		disabled: () => false,
		disabledReason: () => null,
		copied: () => false,
		onaction: vi.fn(),
		...overrides
	};
	const target = document.createElement('div');
	document.body.appendChild(target);
	mounted.push({ instance: mount(LinkPreviewCard, { target, props }), target });
	flushSync();
	return { target, props };
}

describe('LinkPreviewCard', () => {
	it('renders an anchor for a safe href', () => {
		const { target } = render();
		const anchor = target.querySelector('a');
		expect(anchor, 'the safe href is a link').toBeTruthy();
		expect(anchor!.getAttribute('href')).toBe('https://example.com/page');
		expect(anchor!.getAttribute('rel')).toBe('noopener noreferrer');
	});

	it('renders NO anchor for an unsafe href — and still shows the URL', () => {
		// The positive half matters: "no anchor" is also what a card that rendered
		// nothing would satisfy. The href stays legible as text, which is the whole
		// point of the span branch — the user has to be able to read what they are
		// about to follow even when they must not follow it.
		const { target } = render({ href: 'javascript:alert(1)' });
		expect(target.querySelector('a'), 'no anchor with an arbitrary scheme').toBe(null);
		expect(target.textContent).toContain('javascript:alert(1)');
		expect(target.querySelector('span')?.getAttribute('title')).toBe('javascript:alert(1)');
	});

	it('decides from `href` alone, over the shapes the module distinguishes', () => {
		// The invariant in one sweep: the card's output IS `isSafeHref(href)`, with
		// no second input that could answer differently. The cases are the ones the
		// module already treats as different answers — a relative path and a
		// fragment are SAFE (they are what a KB link usually is), an unknown scheme
		// is not, and `javascript:` is not. A card that carried a `safe` prop would
		// agree with all four today, which is why the sweep is the assertion and
		// not any single case.
		const cases: [string, boolean][] = [
			['https://example.com/page', true],
			['/docs/a-page', true],
			['#section', true],
			['intranet:3000', false],
			['javascript:alert(1)', false],
			['', false]
		];
		for (const [href, safe] of cases) {
			const { target } = render({ href });
			expect(!!target.querySelector('a'), JSON.stringify(href)).toBe(safe);
			target.remove();
		}
	});

	it('renders one action button per action, honouring the per-action predicate', () => {
		// Non-vacuity for the rows: the card is not only a URL, and `disabled` is
		// per action (`docs/details/editor-audit-lessons.md` §3 — the defect this
		// predicate replaced disabled every action when one href was unsafe).
		const { target } = render({
			actions: [
				{ id: 'open', label: 'Open' },
				{ id: 'editLink', label: 'Edit' }
			],
			disabled: (id) => id === 'open'
		});
		const buttons = [...target.querySelectorAll<HTMLButtonElement>('.ed-linkcard-act')];
		expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Open', 'Edit']);
		expect(buttons[0].disabled, 'the refused one is disabled').toBe(true);
		expect(buttons[1].disabled, 'its neighbour is not').toBe(false);
	});
});
