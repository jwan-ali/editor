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
		/** Returns whether an editor was ready (mirrors `actions.withEditor`). */
		withEditor: (fn: (editor: Editor) => void) => boolean;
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
	// Assigned in onMount: Math.random() mismatches SSR ↔ hydration (and can
	// duplicate), while a render-time counter drifts across SSR requests on a
	// long-lived server. SSR and the first client render agree on the
	// placeholder; each mounted instance then takes a unique id. The
	// placeholder is per-variant (toolbar vs bubble) so the two co-mounted
	// forms never share an id before their onMount counters land. `compact`
	// is a static variant per mount — capturing its initial value is
	// intentional.
	// svelte-ignore state_referenced_locally
	let uid = $state(`ed-link-form-${compact ? 'bubble' : 'toolbar'}`);
	onMount(() => {
		uid = `ed-link-${++uidCounter}`;
	});
	const urlId = $derived(`${uid}-url`);
	const textId = $derived(`${uid}-text`);
	const errId = $derived(`${uid}-err`);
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
		placeholder="Link URL (https://…)"
		aria-invalid={linkError !== null}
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
			<!-- Span keeps the tooltip discoverable while disabled: `disabled`
			     suppresses pointer events on the button itself, so data-tip lives on
			     the wrapper (same pattern as Toolbar's toolButton). -->
			<span class="ed-tbc" data-tip={canOpen ? 'Open link' : 'Enter a valid URL to open'}>
				<button
					type="button"
					class="ed-btn ed-btn--icon"
					aria-label={canOpen ? 'Open link' : 'Open link (disabled — enter a valid URL)'}
					disabled={!canOpen}
					onclick={() => openInNewTab(openHref, formMount())}
				>
					<ExternalLink class="ed-ic" aria-hidden="true"></ExternalLink>
				</button>
			</span>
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
		<button type="submit" class="ed-btn ed-btn--sm ed-btn--outline">Apply</button>
	</div>
</form>
