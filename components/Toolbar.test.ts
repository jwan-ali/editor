/**
 * @vitest-environment jsdom
 *
 * The toolbar's shortcut table. This was the one piece of `Toolbar.svelte`
 * with no test at all, and it is exactly the piece able to
 * drift: the display label and the `aria-keyshortcuts` value came from two
 * parallel structures (`KEYS` + `K`) passed as two positional arguments, with
 * nothing linking them.
 *
 * The component is mounted rather than only asserting on the table so the
 * wiring is pinned too — the invariant under test is that a button's visible
 * `kbd` chip and the shortcut it announces are derived from ONE row.
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Toolbar from './Toolbar.svelte';
import { createPanelState } from '../state/panel.svelte';
import { createToolbarState, markPlatformReady, resetPlatformMemo } from '../state/toolbar.svelte';

type Deps = Record<string, unknown>;

/** A toolbar with no editor behind it: `withEditor` no-ops, which is exactly
 * the pre-mount state the shortcut rendering must survive. */
function makeDeps(): Deps {
	return {
		panel: createPanelState({ getReadonly: () => false }),
		toolbar: createToolbarState(() => null),
		withEditor: () => false,
		pickImage: vi.fn(),
		imageUploading: false,
		ready: true
	};
}

function mountToolbar(deps: Deps) {
	const instance = mount(Toolbar, { target: document.body, props: deps as never });
	flushSync();
	return instance;
}

type Row = { tip: string; kbd: string | null; aria: string | null };

/** Every control in the bar, with its tip label, its `data-kbd` chip and the
 * `aria-keyshortcuts` the control announces. The two halves come from
 * different attributes on purpose — that is the pairing under test. */
function readRows(): Row[] {
	return [...document.querySelectorAll('.ed-tb [data-tip]')].map((node) => {
		const wrapper = node as HTMLElement;
		// The control is the wrapper's child button, or the wrapper itself when
		// it proxies a disabled control.
		const control = wrapper.querySelector('button') ?? wrapper;
		return {
			tip: wrapper.dataset.tip ?? '',
			kbd: wrapper.dataset.kbd ?? null,
			aria: control.getAttribute('aria-keyshortcuts')
		};
	});
}

/**
 * The machine-readable twin of a display label: the control modifier is
 * spelled `Meta`/`Control` rather than `Cmd`/`Ctrl`, and letter keys are
 * lowercase. This is the *expected* relationship — if the component ever
 * derives one from a different row than the other, the two stop matching here.
 */
function expectedAria(kbd: string): string {
	return kbd
		.replace(/^Cmd\+/, 'Meta+')
		.replace(/^Ctrl\+/, 'Control+')
		.split('+')
		.map((part, i, all) => (i === all.length - 1 ? part.toLowerCase() : part))
		.join('+');
}

beforeEach(() => {
	document.body.replaceChildren();
	resetPlatformMemo();
});

afterEach(() => {
	document.body.replaceChildren();
	resetPlatformMemo();
});

describe('the toolbar consumes only the axis it declares', () => {
	// The invariant: the axis the bar CONSUMES and the axis it DECLARES are the
	// same one. It used to declare `aria-orientation="horizontal"`,
	// `preventDefault()` all four arrows, and step ±1 in DOM order — so
	// ArrowUp/ArrowDown moved horizontally and, being consumed, took page
	// scrolling away from a keyboard user with focus in the bar. That matters
	// here because the editor sits inside a tall scrollable card, and it also
	// told assistive tech the axis was horizontal while the vertical one was
	// being swallowed.
	//
	// Asserted on the MOUNTED component rather than on a seam, because the failure
	// is a disagreement between the markup's declaration and the handler's
	// behaviour, and neither can see the other from its own file.
	it('leaves the vertical arrows to the page and keeps the horizontal ones', () => {
		const instance = mountToolbar(makeDeps());
		try {
			const bar = document.querySelector('.ed-tb') as HTMLElement;
			expect(bar, 'the bar is mounted').not.toBeNull();
			expect(bar.getAttribute('aria-orientation'), 'the axis this fence reasons about').toBe(
				'horizontal'
			);

			const press = (key: string) => {
				const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
				bar.dispatchEvent(e);
				return e.defaultPrevented;
			};

			// The vertical axes belong to the page, not the bar.
			expect(press('ArrowDown'), 'ArrowDown is not consumed').toBe(false);
			expect(press('ArrowUp'), 'ArrowUp is not consumed').toBe(false);
			// The horizontal one is the bar's, and it is consumed.
			expect(press('ArrowRight'), 'ArrowRight is consumed').toBe(true);
			expect(press('ArrowLeft'), 'ArrowLeft is consumed').toBe(true);
			// Home/End are axis-independent and stay ours.
			expect(press('Home')).toBe(true);
			expect(press('End')).toBe(true);
		} finally {
			unmount(instance);
		}
	});
});

describe('Toolbar shortcut pairing', () => {
	it('derives every announced shortcut from the same row as its visible label', () => {
		markPlatformReady();
		const instance = mountToolbar(makeDeps());
		const rows = readRows();
		const shortcutted = rows.filter((r) => r.aria !== null);
		expect(shortcutted.length).toBeGreaterThan(10);

		for (const row of shortcutted) {
			expect(row.kbd, `${row.tip} renders a kbd chip`).toBeTruthy();
			expect(row.aria, `${row.tip} aria matches its label`).toBe(expectedAria(row.kbd!));
		}
		unmount(instance);
	});

	it('pins the keymap every control advertises', () => {
		markPlatformReady();
		const instance = mountToolbar(makeDeps());
		// Display labels are platform-formatted, so pin the *aria* spelling —
		// which is platform-independent for the modifiers and lowercase for keys.
		const byTip = new Map(readRows().map((r) => [r.tip, r.aria]));
		const expect_ = (tip: string, aria: string | null) => expect(byTip.get(tip), tip).toBe(aria);

		expect_('Undo', 'Control+z');
		expect_('Redo', 'Control+Shift+z');
		expect_('Bold', 'Control+b');
		expect_('Italic', 'Control+i');
		expect_('Strikethrough', 'Control+Shift+s');
		expect_('Inline code', 'Control+e');
		expect_('Link', 'Control+k');
		expect_('Blockquote', 'Control+Shift+b');
		expect_('Code block', 'Control+Alt+c');
		expect_('Bullet list', 'Control+Shift+8');
		expect_('Numbered list', 'Control+Shift+7');
		expect_('Task list', 'Control+Shift+9');
		expect_('Divider', 'Control+Alt+-');
		expect_('Insert table', 'Control+Alt+Shift+t');
		expect_('Find & replace', 'Control+f');
		// Controls with no shortcut must advertise none.
		expect_('Block type', null);
		expect_('Text color', null);
		expect_('Highlight', null);
		expect_('Align text', null);
		expect_('Image', null);
		unmount(instance);
	});

	it('advertises every binding mount-editor actually registers', () => {
		// The pairing above only checks the two halves of a shortcut AGREE.
		// This is the other direction: a binding wired in `mount-editor`'s
		// keydown that no toolbar row advertises. `Alt+Shift+T` was such a
		// row — registered, documented, and invisible on the button.
		markPlatformReady();
		const instance = mountToolbar(makeDeps());
		const advertised = new Set(
			readRows()
				.map((r) => r.aria)
				.filter((a): a is string => a !== null)
		);
		for (const aria of ['Control+z', 'Control+b', 'Control+k', 'Control+f', 'Control+Alt+Shift+t'])
			expect(advertised, aria).toContain(aria);
		unmount(instance);
	});

	it('keeps the label/aria pair consistent before the platform is known', () => {
		// `markPlatformReady` is what Editor.svelte's onMount calls. Before it
		// runs, labels are platform-neutral so SSR/first paint cannot mismatch
		// on hydration — and the two halves must still agree.
		resetPlatformMemo();
		const instance = mountToolbar(makeDeps());
		for (const row of readRows()) {
			if (!row.aria) continue;
			expect(row.aria, row.tip).toBe(expectedAria(row.kbd!));
		}
		unmount(instance);
	});
});
