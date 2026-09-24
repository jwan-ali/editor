/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import { mount, unmount, tick } from 'svelte';
import LinkForm from './LinkForm.svelte';
import { createPanelState } from '../state/panel.svelte';

describe('LinkForm', () => {
	it('accepts relative URLs and submits them to the editor seam', async () => {
		const panel = createPanelState({ getReadonly: () => false });
		const withEditor = vi.fn(() => true);
		const close = vi.fn();
		const instance = mount(LinkForm, {
			target: document.body,
			props: {
				panel,
				linkUrl: '/kb/page',
				linkInput: null,
				linkText: 'Page',
				linkTextInput: null,
				withEditor,
				onclose: close
			}
		});
		await tick();
		const form = document.body.querySelector('form') as HTMLFormElement;
		const input = document.body.querySelector('input[placeholder^="Link URL"]') as HTMLInputElement;
		expect(input.type).toBe('text');
		expect(form.checkValidity()).toBe(true);
		form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
		expect(withEditor).toHaveBeenCalled();
		expect(close).toHaveBeenCalled();
		await unmount(instance);
		document.body.replaceChildren();
	});

	it('keeps the form open when the editor is unavailable', async () => {
		const panel = createPanelState({ getReadonly: () => false });
		const close = vi.fn();
		const instance = mount(LinkForm, {
			target: document.body,
			props: {
				panel,
				linkUrl: '/kb/page',
				linkInput: null,
				linkText: 'Page',
				linkTextInput: null,
				withEditor: () => false,
				onclose: close
			}
		});
		await tick();
		(document.body.querySelector('form') as HTMLFormElement).dispatchEvent(
			new Event('submit', { bubbles: true, cancelable: true })
		);
		expect(close).not.toHaveBeenCalled();
		await unmount(instance);
		document.body.replaceChildren();
	});
});
