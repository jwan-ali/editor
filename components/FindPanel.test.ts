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
	// The panel used to hand-write both its inputs, applying
	// `{...PLAIN_TEXT_INPUT_ATTRS}` + `class="ed-in"` by hand and carrying NO
	// `<label for>` at all — so both fields were named by `aria-label` alone,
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
