<script lang="ts">
	import { ExternalLink, Unlink } from '@lucide/svelte';
	import type { Editor } from '@tiptap/core';
	import type { PanelState } from '../state/panel.svelte';
	import { isSafeHref, normalizeUrl, openInNewTab } from '../link-url';

	let {
		panel,
		linkUrl = $bindable(''),
		linkInput = $bindable<HTMLInputElement | null>(null),
		hasLink = false,
		href = '',
		withEditor,
		compact = false,
		onclose
	}: {
		panel: PanelState;
		linkUrl: string;
		linkInput: HTMLInputElement | null;
		/** Whether the target already carries a link (shows Remove). */
		hasLink?: boolean;
		/** The current href, shown as a clickable "test before applying" link. */
		href?: string;
		withEditor: (fn: (editor: Editor) => void) => void;
		/** Bubble variant: no Cancel button (click-away closes). */
		compact?: boolean;
		/** Close callback — defaults to panel.closeMenu() (toolbar usage);
		    the bubble passes one that collapses its edit form instead. */
		onclose?: () => void;
	} = $props();

	const close = () => (onclose ? onclose() : panel.closeMenu());

	// Rejected-protocol feedback: tiptap's setLink silently returns false for
	// non-allowlisted schemes (javascript:/data:/…), so validate up front and
	// keep the form open with an inline error instead of closing as if applied.
	let linkError = $state<string | null>(null);

	function applyLink() {
		const url = normalizeUrl(linkUrl);
		if (url && !isSafeHref(url)) {
			linkError = 'That URL uses a protocol the editor does not allow.';
			linkInput?.focus();
			return;
		}
		linkError = null;
		withEditor((editor) => {
			if (url) editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run();
			else editor.chain().focus().extendMarkRange('link').unsetLink().run();
		});
		close();
	}
</script>

<form
	class="ed-form"
	class:ed-form--compact={compact}
	onsubmit={(e) => {
		e.preventDefault();
		applyLink();
	}}
>
	<input
		bind:this={linkInput}
		bind:value={linkUrl}
		placeholder="https://…"
		aria-label="Link URL"
		aria-invalid={linkError !== null}
		autocomplete="off"
		autocapitalize="off"
		autocorrect="off"
		spellcheck="false"
		class="ed-in ed-grow"
		oninput={() => (linkError = null)}
		onkeydown={(e) => {
			if (e.key === 'Escape') {
				e.stopPropagation();
				close();
			}
		}}
	/>
	{#if linkError}
		<p class="ed-form-err" role="alert">{linkError}</p>
	{/if}
	<button type="submit" class="ed-btn ed-btn--sm ed-btn--outline">Apply</button>
	{#if compact}
		<button
			type="button"
			class="ed-btn ed-btn--icon"
			aria-label="Open link"
			data-tip="Open link"
			onclick={() => openInNewTab(normalizeUrl(linkUrl))}
		>
			<ExternalLink class="ed-ic"></ExternalLink>
		</button>
	{:else if href && isSafeHref(href)}
		<a
			class="ed-form-open"
			{href}
			target="_blank"
			rel="noopener"
			aria-label="Open current link"
			data-tip="Open current link"
		>
			<ExternalLink class="ed-ic"></ExternalLink>
		</a>
	{/if}
	{#if hasLink}
		<button
			type="button"
			class="ed-btn ed-btn--icon ed-danger"
			aria-label="Remove link"
			data-tip="Remove link"
			onclick={() => {
				close();
				withEditor((e) => e.chain().focus().unsetLink().run());
			}}
		>
			<Unlink class="ed-ic"></Unlink>
		</button>
	{/if}
	{#if !compact}
		<button type="button" class="ed-btn ed-btn--sm ed-btn--outline" onclick={close}>Cancel</button>
	{/if}
</form>
