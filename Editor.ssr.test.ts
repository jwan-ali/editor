import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import Editor from './Editor.svelte';

describe('Editor SSR', () => {
	it('renders the edit-mode toolbar without a Tooltip.Provider crash', () => {
		const { body } = render(Editor, { props: { readonly: false } });
		expect(body).toContain('Block type');
		expect(body).toContain('Paragraph');
		expect(body).toContain('tiptap-edit');
		expect(body).toContain('aria-keyshortcuts="Control+b"');
	});

	it('renders the readonly view without a toolbar', () => {
		const { body } = render(Editor, { props: { readonly: true } });
		expect(body).not.toContain('Block type');
		expect(body).toContain('tiptap-view');
	});
});
