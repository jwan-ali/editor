<script module lang="ts">
	// Per-instance counter for the label/error ids below. Module scope: one
	// instance per app, not per component — every mounted form takes the next
	// value in onMount (SSR and first client render agree on the placeholder).
	let uidCounter = 0;
</script>

<script lang="ts">
	import { onMount } from 'svelte';
	import { ExternalLink, Unlink } from '@lucide/svelte';
	import type { Editor } from '@tiptap/core';
	import type { PanelState } from '../state/panel.svelte';
	import { applyLink, isSafeHref, normalizeUrl, openInNewTab } from '../link-url';
	import TipWrap from './TipWrap.svelte';

	let {
		panel,
		linkUrl = $bindable(''),
		linkInput = $bindable<HTMLInputElement | null>(null),
		linkText = $bindable(''),
		linkTextInput = $bindable<HTMLInputElement | null>(null),
		hasLink = false,
		href = '',
		withEditor,
		compact = false,
		onclose
	}: {
		panel: PanelState;
		linkUrl: string;
		linkInput: HTMLInputElement | null;
		/** Display text — prefilled from the selection, inserted on a collapsed caret. */
		linkText: string;
		linkTextInput: HTMLInputElement | null;
		/** Whether the target already carries a link (shows Remove). */
		hasLink?: boolean;
		/** The current href, shown as a clickable "test before applying" link. */
		href?: string;
		/** Dispatch + read seam (mirrors `actions.withEditor`: void → boolean, value → value|false). */
		withEditor: <T>(fn: (editor: Editor) => T) => T | boolean;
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
	// Unique ids for the label/error wiring (multiple forms can mount at once).
	// Assigned in onMount (not at init): a render-time counter would drift
	// across SSR requests on a long-lived server and mismatch hydration,
	// while Math.random() mismatches SSR ↔ client. SSR and the first client
	// render agree on "no id" (ids omitted until mount); each mounted form
	// then takes a unique id. No duplicate-id frame: pre-mount inputs render
	// without id/for, so co-mounted editors never share an id.
	let uid: string | null = $state(null);
	onMount(() => {
		uid = `ed-link-${++uidCounter}`;
	});
	const urlId = $derived(uid ? `${uid}-url` : undefined);
	const textId = $derived(uid ? `${uid}-text` : undefined);
	const errId = $derived(uid ? `${uid}-err` : undefined);
	const openHref = $derived(normalizeUrl(linkUrl));
	const canOpen = $derived(Boolean(openHref) && isSafeHref(openHref));

	function apply() {
		const url = normalizeUrl(linkUrl);
		if (url && !isSafeHref(url)) {
			linkError = 'That URL scheme is blocked — try http(s)://, mailto:, or a relative link.';
			linkInput?.focus();
			return;
		}
		if (!url) {
			// Empty URL clears an existing link; with no link to clear it is
			// a missing input, not a remove — keep the form open.
			if (!hasLink) {
				linkError = 'Enter a URL for the link.';
				linkInput?.focus();
				return;
			}
		}
		linkError = null;
		withEditor((editor) => {
			applyLink(editor, linkUrl, linkText);
		});
		// Clear the drafts so the next accumulate-mode open re-seeds from the
		// new selection instead of re-showing this link.
		linkUrl = '';
		linkText = '';
		close();
	}

	function closeOnEscape(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			e.stopPropagation();
			close();
		}
	}

	// Shadow-root-safe mount for the transient open-link anchor (same seam as
	// pickImageFile/openInNewTab): inside a shadow host the anchor must mount
	// under the form's own root — document.body would land outside it.
	// Derived from the form's own input so no new prop (and no editor
	// accessor) is needed to stay self-contained.
	function formMount(): HTMLElement | DocumentFragment {
		try {
			const host = (linkInput ?? linkTextInput) as HTMLElement | null;
			const root = host?.getRootNode?.() as ShadowRoot | Document | null;
			if (root instanceof ShadowRoot) return root;
			const wrap = host?.closest?.('.tiptap-wrap') as HTMLElement | null;
			if (wrap) return wrap;
		} catch {
			// Detached input — fall through to the body default.
		}
		return document.body;
	}
</script>

<form
	class="ed-form ed-form--link"
	class:ed-form--compact={compact}
	onsubmit={(e) => {
		e.preventDefault();
		apply();
	}}
>
	<label class="ed-sr-only" for={textId}>Display text</label>
	<input
		bind:this={linkTextInput}
		bind:value={linkText}
		id={textId}
		aria-label={textId ? undefined : 'Display text'}
		placeholder="Display text"
		autocomplete="off"
		autocapitalize="off"
		autocorrect="off"
		spellcheck="false"
		class="ed-in"
		oninput={() => (linkError = null)}
		onkeydown={closeOnEscape}
	/>
	<label class="ed-sr-only" for={urlId}>Link URL</label>
	<input
		bind:this={linkInput}
		bind:value={linkUrl}
		id={urlId}
		aria-label={urlId ? undefined : 'Link URL'}
		type="url"
		inputmode="url"
		placeholder="Link URL (https://…)"
		aria-invalid={linkError ? true : undefined}
		aria-describedby={linkError ? errId : undefined}
		autocomplete="off"
		autocapitalize="off"
		autocorrect="off"
		spellcheck="false"
		class="ed-in"
		oninput={() => (linkError = null)}
		onkeydown={closeOnEscape}
	/>
	{#if linkError}
		<p class="ed-form-err" id={errId} role="alert">{linkError}</p>
	{/if}
	<div class="ed-form-row">
		{#if !compact}
			<button type="button" class="ed-btn ed-btn--sm ed-btn--outline" onclick={close}>Cancel</button
			>
		{/if}
		{#if compact}
			<!-- Shared wrapper (see TipWrap) so the disabled open-link stays keyboard-reachable. -->
			<TipWrap
				tip={canOpen ? 'Open link' : 'Enter a valid URL to open'}
				disabled={!canOpen}
				label="Open link (unavailable — enter a valid URL)"
			>
				<button
					type="button"
					class="ed-btn ed-btn--icon"
					aria-label={canOpen ? 'Open link' : 'Open link (unavailable — enter a valid URL)'}
					disabled={!canOpen}
					onclick={() => openInNewTab(openHref, formMount())}
				>
					<ExternalLink class="ed-ic" aria-hidden="true"></ExternalLink>
				</button>
			</TipWrap>
		{:else if href && isSafeHref(href)}
			<a
				class="ed-form-open"
				{href}
				target="_blank"
				rel="noopener noreferrer"
				aria-label="Open current link"
				data-tip="Open current link"
			>
				<ExternalLink class="ed-ic" aria-hidden="true"></ExternalLink>
			</a>
		{/if}
		{#if hasLink}
			<button
				type="button"
				class="ed-btn ed-btn--icon ed-danger"
				aria-label="Remove link"
				data-tip="Remove link"
				onclick={() => {
					linkUrl = '';
					linkText = '';
					// Act first, close second (same order as Apply): the
					// close path refocuses the document, which must land
					// after the unlink chain runs.
					withEditor((e) => e.chain().focus().extendMarkRange('link').unsetLink().run());
					close();
				}}
			>
				<Unlink class="ed-ic" aria-hidden="true"></Unlink>
			</button>
		{/if}
		<button type="submit" class="ed-btn ed-btn--sm">Apply</button>
	</div>
</form>
