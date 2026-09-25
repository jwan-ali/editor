/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import ImageForm from './ImageForm.svelte';

function setup(result: boolean | undefined = true) {
	const updateAttributes = vi.fn(() => result ?? true);
	const onclose = vi.fn();
	const editor = { commands: { updateAttributes } } as never;
	const instance = mount(ImageForm, {
		target: document.body,
		props: {
			alt: 'Before',
			input: null,
			withEditor: ((fn: (value: unknown) => unknown) => fn(editor)) as never,
			onclose
		}
	});
	return { instance, onclose, updateAttributes };
}

describe('ImageForm', () => {
	it('saves trimmed alt text and closes', async () => {
		const state = setup();
		const input = document.querySelector<HTMLInputElement>('input');
		expect(input).not.toBeNull();
		input!.value = '  Network diagram  ';
		input!.dispatchEvent(new Event('input', { bubbles: true }));
		await tick();
		document
			.querySelector<HTMLFormElement>('form')!
			.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
		await tick();
		expect(state.updateAttributes).toHaveBeenCalledWith('image', { alt: 'Network diagram' });
		expect(state.onclose).toHaveBeenCalledOnce();
		await unmount(state.instance);
		document.body.replaceChildren();
	});

	it('keeps the form open when the command fails', async () => {
		const state = setup(false);
		document
			.querySelector<HTMLFormElement>('form')!
			.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
		await tick();
		expect(state.onclose).not.toHaveBeenCalled();
		expect(document.querySelector('[role="alert"]')?.textContent).toContain('could not be saved');
		await unmount(state.instance);
		document.body.replaceChildren();
	});
});
