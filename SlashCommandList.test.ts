/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { mount, unmount, tick } from 'svelte';
import SlashCommandList from './SlashCommandList.svelte';
import type { SlashCommandPopupState } from './slash-command.svelte';

function mountList(items: SlashCommandPopupState['items']) {
	// Plain object (not $state — runes don't transform in .test.ts): the
	// component only reads on initial render, which is all these tests need.
	const state: SlashCommandPopupState = {
		items,
		selectedIndex: 0,
		onSelect: vi.fn()
	};
	const instance = mount(SlashCommandList, { target: document.body, props: { state } });
	return { instance, state };
}

const ITEMS = [
	{ title: 'Paragraph', description: 'Plain text block', command: () => {} },
	{ title: 'Image', description: 'Insert an image', command: () => {} }
];

describe('SlashCommandList', () => {
	// jsdom has no scrollIntoView (the component keeps the active row in
	// view on every selection change).
	beforeEach(() => {
		Element.prototype.scrollIntoView ??= vi.fn();
	});
	it('exposes menu semantics with the active option marked current', async () => {
		const { instance } = mountList(ITEMS);
		try {
			await tick();
			const pop = document.body.querySelector('.sc-pop');
			expect(pop?.getAttribute('role')).toBe('menu');
			const options = [...document.body.querySelectorAll('[role="menuitem"]')];
			expect(options).toHaveLength(2);
			expect(options[0].getAttribute('aria-current')).toBe('true');
			expect(options[1].getAttribute('aria-current')).not.toBe('true');
		} finally {
			await unmount(instance);
			document.body.replaceChildren();
		}
	});

	it('renders a status empty state instead of an empty box', async () => {
		const { instance } = mountList([]);
		try {
			await tick();
			const empty = document.body.querySelector('.sc-empty');
			expect(empty?.textContent).toContain('No matching commands');
			expect(empty?.getAttribute('role')).toBe('status');
			expect(document.body.querySelectorAll('.sc-item')).toHaveLength(0);
		} finally {
			await unmount(instance);
			document.body.replaceChildren();
		}
	});
});
