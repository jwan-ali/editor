import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import TiptapEditor from './TiptapEditor.svelte';

describe('TiptapEditor SSR', () => {
	it('renders the edit-mode toolbar without a Tooltip.Provider crash', () => {
		const { body } = render(TiptapEditor, { props: { readonly: false } });
		expect(body).toContain('Block type');
		expect(body).toContain('Paragraph');
		expect(body).toContain('tiptap-edit');
	});

	it('renders the readonly view without a toolbar', () => {
		const { body } = render(TiptapEditor, { props: { readonly: true } });
		expect(body).not.toContain('Block type');
		expect(body).toContain('tiptap-view');
	});
});
