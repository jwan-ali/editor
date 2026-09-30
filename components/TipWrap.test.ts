/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mount, unmount, tick } from 'svelte';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import FindPanel from './FindPanel.svelte';
import { createFindState } from '../state/find.svelte';
import { createPanelState } from '../state/panel.svelte';

/**
 * `TipWrap` is the module's one "a control that can disable" wrapper, and the
 * invariant it owns is the one nobody can see: the DISABLED branch swaps the
 * inner control for a focusable proxy that mirrors its name and state, and the
 * two must not both reach the accessibility tree.
 *
 * The file's header used to argue the opposite — "the inner button is disabled
 * and out of the tab order, so nothing interactive is actually nested inside
 * the proxy" — which is true of the tab order and false of the a11y tree.
 * `disabled` is a STATE, not `display:none`/`aria-hidden`, so the child stayed
 * fully exposed: browse mode announced every disabled control twice ("Whole
 * word, toggle button, pressed, unavailable", then the same again), Voice
 * Control had two matching targets, and the mirrored `aria-pressed` was
 * duplicated, so the two copies could even be reported out of step. Reachable
 * in the DEFAULT config — turning on "Use regular expression" disables "Whole
 * word" — and a proxy exists on every disabled toolbar action, stepper and form
 * button.
 *
 * These cases drive the real `FindPanel` rather than `TipWrap` with a
 * hand-built snippet, because what is under test is the relationship between
 * the proxy and what a real consumer renders inside it; a synthetic snippet
 * would pass whatever the component happened to do with it.
 */
afterEach(() => {
	document.body.innerHTML = '';
});

/** Mount the find bar with the shipped mock editor. */
async function mountFindPanel() {
	const storage = {
		results: [] as Array<{ from: number; to: number }>,
		currentIndex: -1,
		caseSensitive: false,
		wholeWord: true,
		useRegex: false
	};
	const cmds = {
		setSearchTerm: () => {},
		setReplaceTerm: () => {},
		setCaseSensitive: () => {},
		setWholeWord: () => {},
		// FAITHFUL to the real extension: these WRITE storage. Bare no-op
		// stubs make `syncFindState` (which re-reads storage after every
		// command) revert the state, and the test then measures the mock.
		setUseRegex: (v: boolean) => {
			storage.useRegex = v;
		},
		goToNextResult: () => {},
		goToPreviousResult: () => {},
		replace: () => {},
		replaceAll: () => {},
		clearSearch: () => {}
	};
	const ed = {
		storage: { findAndReplace: storage },
		commands: cmds,
		state: { doc: { content: { size: 50 } } },
		view: { coordsAtPos: () => ({ top: 10, bottom: 26, left: 0, right: 0 }) },
		isDestroyed: false
	} as unknown as import('@tiptap/core').Editor;
	const panel = createPanelState({ getReadonly: () => false });
	const find = createFindState({
		getEditor: () => ed,
		getContainerEl: () => null,
		getReadonly: () => false
	});
	panel.setPanelHooks(find.panelHooks);
	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(FindPanel, {
		target,
		props: { panel, find, ids: { uid: 'u', errorId: 'e', replaceId: 'r' } } as never
	});
	await tick();
	return { instance, target, find };
}

describe('a disabled TipWrap proxy does not double-expose its control', () => {
	it('the inner wrapper is aria-hidden, the proxy is not, and it keeps the name and state', async () => {
		const { instance, target, find } = await mountFindPanel();
		// The default config's own reachable case: regex on ⇒ Whole word off.
		find.toggleFindOption('regex');
		find.findTerm = '';
		find.applyFindTerm();
		await tick();

		const proxies = [...target.querySelectorAll<HTMLElement>('.ed-tbc[role="button"]')];
		expect(proxies.length, 'at least one disabled proxy is on screen').toBeGreaterThan(0);
		let checked = 0;

		// The whole word toggle: the one control that is BOTH a proxy and a
		// toggle, so it is the case where a duplicated `aria-pressed` can be
		// reported out of step.
		const proxy = proxies.find((p) => p.getAttribute('aria-label') === 'Whole word')!;
		expect(proxy, 'the Whole word proxy').toBeTruthy();
		expect(proxy.getAttribute('aria-disabled')).toBe('true');
		expect(proxy.getAttribute('aria-pressed')).toBe('true');

		// BOTH directions, and this is the half that was missing. The first
		// version asked only `btn.closest('[aria-hidden="true"]')` — and
		// `closest` walks ANCESTORS, so moving the attribute from the inner
		// wrapper up onto the proxy itself satisfied it. That mutation is
		// strictly worse than the bug the test exists for: it takes
		// `role="button"`, `aria-label`, `aria-pressed` and `aria-disabled` out
		// of the accessibility tree together, so every disabled control in the
		// module is announced as nothing at all. A fence that only bans the
		// double-exposure also bans the fix; the fix here is the wrapper, so
		// the wrapper is what gets asserted.
		for (const p of proxies) {
			// The PROXY is the control: nothing may hide it.
			expect(
				p.getAttribute('aria-hidden'),
				`the "${p.getAttribute('aria-label')}" proxy must stay in the a11y tree`
			).toBeNull();
			// The INNER wrapper is the thing that hides the child.
			const inner = p.querySelector('.ed-tbc-inner');
			expect(inner, `the "${p.getAttribute('aria-label')}" proxy wraps .ed-tbc-inner`).toBeTruthy();
			expect(
				inner!.getAttribute('aria-hidden'),
				`the inner wrapper of "${p.getAttribute('aria-label')}" must be aria-hidden`
			).toBe('true');
			for (const btn of p.querySelectorAll('button')) {
				// …and the control really is inside THAT wrapper, so the two
				// assertions above are about this button and not a sibling.
				expect(inner!.contains(btn), 'the wrapped control is inside the hidden wrapper').toBe(true);
				// Still disabled and still out of the tab order — the roving
				// filter keys off `hasAttribute('disabled')`, and hiding it must
				// not have replaced that.
				expect(btn.hasAttribute('disabled')).toBe(true);
				checked++;
			}
		}
		// Non-vacuity: the loop above is a no-op on a proxy with no wrapped
		// control, which is the shape a future refactor to a snippet would take.
		expect(checked, 'the proxies wrap real controls').toBeGreaterThan(0);
		await unmount(instance);
	});

	it('an ENABLED control is never hidden — there the inner button IS the control', async () => {
		const { instance, target, find } = await mountFindPanel();
		// Regex OFF ⇒ Whole word is available, so it renders as a real button
		// with no proxy at all.
		find.applyFindTerm();
		await tick();
		const btn = [...target.querySelectorAll('button')].find(
			(b) => b.getAttribute('aria-label') === 'Whole word'
		);
		expect(btn, 'Whole word is a real button when enabled').toBeTruthy();
		expect(btn!.closest('[aria-hidden="true"]')).toBeNull();
		await unmount(instance);
	});

	it('the wrapper the fix introduces is display:contents, so it adds no box', () => {
		// The layout half. Without `display: contents` the a11y-hidden wrapper
		// becomes a real box inside the proxy's `inline-flex`, so every disabled
		// control in the module shifts by one element. Asserted against the
		// stylesheet because jsdom resolves no layout, and read as TEXT because
		// a computed style here would be a vacuous pass.
		const css = readFileSync(resolve(import.meta.dirname, '../editor-chrome.css'), 'utf8');
		// Comments stripped first: the rule's own comment legitimately names the
		// property, so a substring test would match the comment alone.
		const body = css.replace(/\/\*[\s\S]*?\*\//g, '');
		const rule = body.match(/\.ed-tbc-inner\s*\{([^}]*)\}/);
		expect(rule, 'a .ed-tbc-inner rule must exist').not.toBeNull();
		expect(rule![1].replace(/\s+/g, ' ')).toContain('display: contents');
	});
});
