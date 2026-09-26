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
