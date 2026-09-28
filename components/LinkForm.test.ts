/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import { mount, unmount, tick } from 'svelte';
import type { ComponentProps } from 'svelte';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import LinkForm from './LinkForm.svelte';
import { createPanelState } from '../state/panel.svelte';
import type { WithEditor } from '../actions';

describe('LinkForm', () => {
	// Every case mounts into `document.body` and queries it, so a leaked mount
	// makes the NEXT case read the previous case's form — which is how an
	// unrelated failure above turned into a confusing one here. Centralised so
	// no case can skip it by returning early on a failed assertion.
	const mounted: Record<string, unknown>[] = [];
	const unsubscribes: (() => void)[] = [];
	afterEach(async () => {
		while (mounted.length) await unmount(mounted.pop() as never);
		while (unsubscribes.length) unsubscribes.pop()?.();
		document.body.replaceChildren();
	});

	it('accepts relative URLs and submits them to the editor seam', async () => {
		const panel = createPanelState({ getReadonly: () => false });
		const withEditor = vi.fn(() => true);
		const close = vi.fn();
		mountTracked(LinkForm, {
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
	});

	it('keeps the form open when the editor is unavailable', async () => {
		const panel = createPanelState({ getReadonly: () => false });
		const close = vi.fn();
		mountTracked(LinkForm, {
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
	});

	// The protocol gate. Two tests existed and one was named "accepts relative
	// URLs", which made the gate look covered; it was not exercised at all.
	// These three are the mutations that used to pass silently.
	it('refuses a blocked scheme, keeps the form open, and announces the reason', async () => {
		const { withEditor, close } = await mountForm('javascript:alert(1)', () => true);
		await submit();
		// Not closed-as-if-applied: `applyLink` would have REMOVED the link, so
		// the user silently loses their selection with no message.
		expect(close).not.toHaveBeenCalled();
		expect(withEditor).not.toHaveBeenCalled();
		const alert = document.body.querySelector('[role="alert"]');
		expect(alert?.textContent).toContain('scheme is blocked');
		// The URL field specifically — it is the second input (the first is the
		// display-text field), and it is the one that carries `aria-invalid` +
		// `aria-describedby` pointing at the error row.
		const urlInput = document.body.querySelector(
			'input[placeholder^="Link URL"]'
		) as HTMLInputElement;
		expect(urlInput.getAttribute('aria-invalid')).toBe('true');
		expect(urlInput.getAttribute('aria-describedby')).toBe(alert?.id);
	});

	it('treats an empty URL with no existing link as a missing input, not a remove', async () => {
		const { withEditor, close } = await mountForm('', () => true, { hasLink: false });
		await submit();
		expect(close).not.toHaveBeenCalled();
		expect(withEditor).not.toHaveBeenCalled();
		expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('Enter a URL');
	});

	it('clears the inline error as soon as the field is edited again', async () => {
		await mountForm('javascript:alert(1)', () => true);
		await submit();
		expect(document.body.querySelector('[role="alert"]')).not.toBeNull();
		// The error is only cleared from the field's own `oninput`, so a stale
		// row would survive a correction and block the submit.
		const input = document.body.querySelector('input[placeholder^="Link URL"]') as HTMLInputElement;
		input.value = 'https://example.com/';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		await tick();
		expect(document.body.querySelector('[role="alert"]')).toBeNull();
	});

	it('closes the form on Escape without letting the panel keydown also close the panel', async () => {
		// The documented contract (`LinkForm.svelte`): the input's Escape
		// `stopPropagation` keeps it from ALSO reaching `PanelShell`'s panel
		// keydown. Without the stop, one Escape tore down the whole toolbar
		// dropdown — and nothing failed when that changed.
		const panel = createPanelState({ getReadonly: () => false });
		const close = vi.fn();
		const panelClosed = vi.fn();
		unsubscribes.push(panel.setPanelHooks({ onClose: panelClosed }));
		mountTracked(LinkForm, {
			target: document.body,
			props: {
				panel,
				linkUrl: '/kb/page',
				linkInput: null,
				linkText: 'Page',
				linkTextInput: null,
				withEditor: () => true,
				onclose: close
			}
		});
		await tick();
		const input = document.body.querySelector('input[placeholder^="Link URL"]') as HTMLInputElement;
		// Bubbles, so a missing `stopPropagation` would reach a panel-level
		// listener bound further up — which is what `panelClosed` stands in for.
		input.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
		);
		expect(close).toHaveBeenCalled();
		expect(panelClosed).not.toHaveBeenCalled();
	});

	it('gives co-mounted forms disjoint DOM ids, so labels cannot cross-wire', async () => {
		// The invariant `createFormIds` exists for, asserted where it actually
		// matters rather than on the helper in isolation. Two editors (or a bubble
		// form plus a toolbar form) on one page must not emit the same input id:
		// duplicate ids break every `<label for>` / `aria-describedby` pairing in
		// the second one, and nothing else in the suite would notice. A
		// "hard-code `-1`" edit to the allocator would pass every other case.
		await mountForm('/kb/one', () => true);
		await mountForm('/kb/two', () => true);
		const inputs = [...document.body.querySelectorAll('input')];
		expect(inputs.length).toBeGreaterThanOrEqual(4);
		const urlIds = inputs.map((el) => el.id).filter((id) => id.includes('-url'));
		expect(urlIds).toHaveLength(2);
		expect(urlIds[0]).not.toBe(urlIds[1]);
		// And the ids are non-empty, i.e. `onMount` has actually allocated —
		// two `undefined`s would also be "disjoint".
		expect(urlIds.every((id) => id.length > 0)).toBe(true);
	});

	function mountTracked(
		component: typeof LinkForm,
		options: { target: Element; props: ComponentProps<typeof LinkForm> }
	) {
		const instance = mount(component, options);
		mounted.push(instance as unknown as Record<string, unknown>);
		return instance;
	}

	async function mountForm(
		linkUrl: string,
		withEditor: WithEditor,
		extra: { hasLink?: boolean } = {}
	) {
		const panel = createPanelState({ getReadonly: () => false });
		// `WithEditor` is generic (`<T>(fn) => T | boolean`), which `vi.fn`
		// cannot preserve — it erases the signature to `unknown`. One cast here
		// rather than a looser prop type at every call site.
		const withEditorSpy = vi.fn(withEditor) as unknown as WithEditor & Mock;
		const close = vi.fn();
		mountTracked(LinkForm, {
			target: document.body,
			props: {
				panel,
				linkUrl,
				linkInput: null,
				linkText: 'Page',
				linkTextInput: null,
				withEditor: withEditorSpy,
				onclose: close,
				...extra
			}
		});
		await tick();
		return { panel, withEditor: withEditorSpy, close };
	}

	// The inline error is `$state`, so the row renders on the next flush —
	// without the `tick()` the assertion reads a DOM that has not caught up.
	async function submit() {
		(document.body.querySelector('form') as HTMLFormElement).dispatchEvent(
			new Event('submit', { bubbles: true, cancelable: true })
		);
		await tick();
	}
});

// The `bind:` list is the fence's subject, and it has to be read from the
// SOURCE of both components: Svelte's `bind:` is resolved at runtime, so a
// wrapper that omits a target compiles, mounts, and leaves that field's state
// permanently at its default with no error anywhere.
describe('LinkForm is rendered from exactly one place', () => {
	// Repo-relative, because the two components live at DIFFERENT depths
	// (`Editor.svelte` is a module root, the rest are in `components/`).
	const src = (name: string): string =>
		readFileSync(resolve(process.cwd(), 'src/lib/editor', name), 'utf8')
			.replace(/<!--[\s\S]*?-->/g, '')
			.replace(/\/\*[\s\S]*?\*\//g, '')
			.replace(/^[^\S\n]*\/\/.*$/gm, '');

	it('the wrapper binds every $bindable prop LinkForm declares', () => {
		// `contextLinkTextInput` was the live instance: it is bound in BOTH
		// callers, and `createContextMenuState`'s teardown list missed it
		// because that list was written from the components rather than from
		// the `bind:` sites. Add a fifth bindable here and forget the wrapper
		// and the second surface's draft is stale forever.
		const form = src('components/LinkForm.svelte');
		const bindables = new Set(
			[...form.matchAll(/(\w+)\s*=\s*\$bindable/g)].map((m) => m[1] as string)
		);
		expect(bindables.size).toBeGreaterThanOrEqual(4);
		const wrapper = src('components/BubbleLinkForm.svelte');
		for (const name of bindables) {
			expect(wrapper, `BubbleLinkForm must bind ${name}`).toContain(`bind:${name}=`);
		}
	});

	it('no second component renders LinkForm directly', () => {
		// A new caller rendering `<LinkForm>` has to re-inline the four
		// two-way binds by hand, which is the duplication this wrapper exists
		// to remove — so it is an error, not a style note.
		const offenders: string[] = [];
		for (const name of [
			'components/ContextBubble.svelte',
			'Editor.svelte',
			'components/FindPanel.svelte',
			'components/ImageForm.svelte'
		]) {
			const body = src(name);
			if (/<LinkForm[\s>]/.test(body)) offenders.push(name);
		}
		expect(offenders).toEqual([]);
	});
});
