/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import { mount, unmount, tick } from 'svelte';
import FindPanel from './FindPanel.svelte';
import { createFindState } from '../state/find.svelte';
import { createPanelState } from '../state/panel.svelte';

// Match navigation (prev/next/close) is mode-agnostic; only the replace
// fold is edit-only. These tests pin that split with editor-less stores.

async function mountPanel(readonly: boolean) {
	const panel = createPanelState({ getReadonly: () => readonly });
	const find = createFindState({
		getEditor: () => null,
		getContainerEl: () => null,
		getReadonly: () => readonly,
		getPanel: () => panel
	});
	const instance = mount(FindPanel, {
		target: document.body,
		props: { panel, find, readonly, closeFindBar: vi.fn() }
	});
	await tick();
	return instance;
}

describe('FindPanel mode split', () => {
	it('shows match navigation in readonly, without the replace toggle', async () => {
		const instance = await mountPanel(true);
		try {
			expect(document.body.querySelector('button[aria-label="Next match"]')).not.toBe(null);
			expect(document.body.querySelector('button[aria-label="Previous match"]')).not.toBe(null);
			expect(document.body.querySelector('button[aria-label="Close find and replace"]')).not.toBe(
				null
			);
			expect(document.body.querySelector('button[aria-label="Toggle replace"]')).toBe(null);
		} finally {
			await unmount(instance);
			document.body.replaceChildren();
		}
	});

	it('shows navigation plus the replace toggle while editing', async () => {
		const instance = await mountPanel(false);
		try {
			expect(document.body.querySelector('button[aria-label="Next match"]')).not.toBe(null);
			expect(document.body.querySelector('button[aria-label="Toggle replace"]')).not.toBe(null);
		} finally {
			await unmount(instance);
			document.body.replaceChildren();
		}
	});
});

describe('FindPanel field labelling', () => {
	// Hand-writing both inputs here — `{...PLAIN_TEXT_INPUT_ATTRS}` +
	// `class="ed-in"` with NO
	// `<label for>` at all — names both fields by `aria-label` alone,
	// which is `TextField`'s PRE-MOUNT fallback. That fallback exists because
	// `createFormIds` allocates in `onMount`, so before mount (and during SSR)
	// the id does not exist and the attribute is omitted; after mount the
	// `<label>` is supposed to take over. With no `<label>`, the two fields had
	// no accessible name the moment SSR's fallback went away.
	//
	// So the positive half matters more than the absence: assert the LABEL
	// elements exist and point at the inputs. "No aria-label" would also be
	// satisfied by deleting the field.

	it('gives both inputs a real <label for> pair, not only the pre-mount fallback', async () => {
		const instance = await mountPanel(true);
		try {
			const inputs = [...document.body.querySelectorAll('input')];
			// Both fields render in readonly — find and, once folded, replace. Get
			// the find field at minimum; the replace fold is its own toggle.
			// Selected by PLACEHOLDER rather than by `aria-label`: after mount the
			// name comes from the `<label>`, and `TextField` deliberately drops the
			// fallback once the id exists — so a field identified by its fallback
			// attribute is a field that has no label.
			const findInput = inputs.find((el) => el.getAttribute('placeholder') === 'Find…');
			expect(findInput, 'the find field renders').toBeTruthy();
			expect(findInput!.getAttribute('id'), 'the field has an id after mount').toBeTruthy();

			const label = document.body.querySelector<HTMLLabelElement>(
				`label[for="${findInput!.getAttribute('id')}"]`
			);
			expect(label, 'a label element points at it').toBeTruthy();
			expect(label!.textContent?.trim()).toBe('Find');
			// `ed-sr-only` — present for AT, not laid out.
			expect(label!.className).toContain('ed-sr-only');
		} finally {
			await unmount(instance);
			document.body.replaceChildren();
		}
	});

	it('the two fields have DIFFERENT ids, so each label binds its own field', async () => {
		// The non-vacuity half: a component that allocated one id for both fields
		// would render two labels and bind both to the first input, and the test
		// above would still pass.
		const instance = await mountPanel(false);
		try {
			document.body.querySelector<HTMLButtonElement>('[aria-label="Toggle replace"]')!.click();
			await tick();

			const inputs = [...document.body.querySelectorAll('input')];
			const ids = inputs.map((el) => el.getAttribute('id'));
			expect(ids.length, 'both fields are present').toBeGreaterThanOrEqual(2);
			expect(new Set(ids).size, 'no two fields share an id').toBe(ids.length);
			for (const id of ids) {
				expect(id, 'every id is non-empty').toBeTruthy();
				expect(
					document.body.querySelector(`label[for="${id}"]`),
					`a label binds #${id}`
				).toBeTruthy();
			}
		} finally {
			await unmount(instance);
			document.body.replaceChildren();
		}
	});
});

/**
 * Enter on the Replace button reaches `find.replaceCurrent()`.
 *
 * It did not. The button carried
 * `onkeydown={(e) => { if (e.key === 'Enter') e.preventDefault(); }}` to "keep the
 * field's `findInputKeys` out of it" — and the replace FIELD is a SIBLING of that
 * button, so its handler could never have seen this keydown. Meanwhile Enter's
 * activation of a `<button>` IS the default action of the keydown, so cancelling
 * the keydown cancelled the click: `replaceCurrent` was unreachable from the
 * keyboard on the one control whose tooltip advertises `Enter`. Space still
 * worked, which is why it read as a broken advertised shortcut rather than a
 * dead control.
 *
 * **The test asserts on the EVENT, not on a click.** A `.click()` test passes
 * with or without the handler — `click()` bypasses the keydown entirely — and
 * the defect is invisible to anything that dispatches a synthetic click. What the
 * browser does between the two events is the default action, and the default
 * action runs only while the keydown is uncancelled; so the assertion is
 * `defaultPrevented`, which is exactly the property the handler destroyed.
 */
describe('FindPanel Enter reaches the Replace button', () => {
	/** Open the replace fold and return the two controls it revealed. */
	async function openReplaceFold() {
		const instance = await mountPanel(false);
		const toggle = document.body.querySelector<HTMLButtonElement>('[aria-label="Toggle replace"]')!;
		toggle.click();
		await tick();
		return {
			instance,
			replace: document.body.querySelector<HTMLButtonElement>(
				'button[aria-label="Replace current match"]'
			)!,
			replaceField: document.body.querySelector<HTMLInputElement>('input[placeholder="Replace…"]')!
		};
	}

	function press(el: Element, key: string) {
		const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
		el.dispatchEvent(event);
		return event.defaultPrevented;
	}

	it('does NOT cancel the Enter keydown, so the button can still be activated', async () => {
		const { instance, replace } = await openReplaceFold();
		try {
			expect(replace, 'the Replace button rendered').toBeTruthy();
			expect(press(replace, 'Enter'), 'Enter on the button is left to the browser').toBe(false);
		} finally {
			await unmount(instance);
			document.body.replaceChildren();
		}
	});

	it('…while the FIELD beside it still consumes Enter, so the assertion is not vacuous', async () => {
		// The non-vacuity half. `defaultPrevented === false` is also what a
		// handler-free keydown returns everywhere, so this pins that the panel
		// really does cancel Enter in the place that owns it — `findInputKeys`
		// steps/replaces and stops the event reaching a surrounding form — and
		// that the button's absence of one is a decision rather than an accident.
		const { instance, replaceField } = await openReplaceFold();
		try {
			expect(replaceField, 'the replace field rendered').toBeTruthy();
			expect(press(replaceField, 'Enter'), 'the field consumes Enter').toBe(true);
		} finally {
			await unmount(instance);
			document.body.replaceChildren();
		}
	});
});

/**
 * The replace fold is a DISCLOSURE, so it names the region it controls.
 *
 * It was an `IconToggle` with `pressed={find.findReplaceOpen}`, which announces
 * "toggle button, pressed" — pressed as a member of a set, the pressed one being
 * the current choice. It is a show/hide control. And neither side carried an id,
 * so a screen-reader user was told a thing was behind the chevron and given no
 * way to reach it. Every other popup in the module wires the pair centrally
 * through `PanelShell`/`setAriaControls`; this one is not a panel slot, so the
 * id comes from the panel's own `createFormIds` and the pairing is written here.
 */
describe('FindPanel replace fold is a disclosure', () => {
	function toggle(): HTMLButtonElement {
		return document.body.querySelector<HTMLButtonElement>('[aria-label="Toggle replace"]')!;
	}

	it('answers `aria-expanded`, and points at the row that appears', async () => {
		const instance = await mountPanel(false);
		try {
			const fold = toggle();
			const controls = fold.getAttribute('aria-controls');
			expect(controls, 'the fold names what it controls').toBeTruthy();
			expect(fold.getAttribute('aria-expanded'), 'collapsed to begin with').toBe('false');
			// A DISCLOSURE, not a toggle: `aria-pressed` is the other question,
			// and answering both leaves "is it on?" with two answers.
			expect(fold.hasAttribute('aria-pressed'), 'no pressed state on a fold').toBe(false);

			fold.click();
			await tick();
			expect(fold.getAttribute('aria-expanded'), 'the promise follows the fold').toBe('true');
			const region = document.getElementById(controls!);
			expect(region, `aria-controls="${controls}" resolves to a region`).toBeTruthy();
			expect(
				region!.querySelector('input[placeholder="Replace…"]'),
				'and that region is the replace row'
			).toBeTruthy();
		} finally {
			await unmount(instance);
			document.body.replaceChildren();
		}
	});

	it('its `aria-controls` resolves WHILE the fold is closed', async () => {
		// The id rode on the replace ROW, and the row was inside an
		// `{#if find.findReplaceOpen}` — so a collapsed fold named an id that was
		// not in the DOM. The disclosure pairing is the pattern, and half of it
		// is worse than none: `aria-controls` is a reference to a real element.
		//
		// The region is now mounted either way, and the ROW (with its fields) is
		// inside it — so the IDREF resolves, the id is stable across the toggle,
		// and the replace input is still not mounted while the fold is closed.
		const instance = await mountPanel(false);
		try {
			const controls = toggle().getAttribute('aria-controls');
			expect(controls, 'the fold names what it controls').toBeTruthy();
			const region = document.getElementById(controls!);
			expect(region, `aria-controls="${controls}" resolves while collapsed`).toBeTruthy();
			// …and the region is HIDDEN, so it is not announced and its contents
			// are not reachable.
			expect(region!.hasAttribute('hidden'), 'the collapsed region is hidden').toBe(true);
			// The replace FIELD is not mounted while the fold is closed — a
			// mounted input is a SUBMITTED one, and the find bar lives inside the
			// host's own form.
			expect(
				region!.querySelector('input[placeholder="Replace…"]'),
				'no replace field while collapsed'
			).toBe(null);
		} finally {
			await unmount(instance);
			document.body.replaceChildren();
		}
	});

	it('keeps the pixel state and the promise as one value', async () => {
		// The disclosure still has to LOOK open, which `IconToggle` guarantees by
		// taking the same `expanded` value for `aria-expanded` and `is-on`. A
		// control that announces "expanded" while painting as closed is the same
		// split the pressed mirror exists to prevent, one attribute over.
		const instance = await mountPanel(false);
		try {
			const fold = toggle();
			expect(fold.classList.contains('is-on'), 'closed: no active chrome').toBe(false);
			fold.click();
			await tick();
			expect(fold.classList.contains('is-on'), 'open: the active chrome follows').toBe(true);
		} finally {
			await unmount(instance);
			document.body.replaceChildren();
		}
	});
});
