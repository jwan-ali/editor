<script lang="ts">
	import { ExternalLink, Unlink } from '@lucide/svelte';
	import type { WithEditor } from '../actions';
	import type { PanelState } from '../state/panel.svelte';
	import { applyLink, isSafeHref, normalizeUrl, openInNewTab, safeHrefOrNull } from '../link-url';
	import { mountFromElement } from '../menu-dom';
	import { escapeToClose } from '../panel-focus';
	import { createFormIds } from '../state/form-ids.svelte';
	import { PLAIN_TEXT_INPUT_ATTRS } from '../constants';
	import TipWrap from './TipWrap.svelte';
	import FormShell from './FormShell.svelte';

	import { focusedChain } from '../menu-dom';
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
		withEditor: WithEditor;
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
	// Hydration-safety rationale lives with the helper.
	const formIds = createFormIds('ed-link');
	const urlId = $derived(formIds.id('url'));
	const textId = $derived(formIds.id('text'));
	const errId = $derived(formIds.id('err'));
	// TWO derived values, deliberately, and not two spellings of one rule:
	// `normalized` answers "did the user type anything at all" (the form needs
	// to tell an empty field from a blocked scheme — they get different error
	// copy and opposite behaviors), while `openHref` is the single two-step gate
	// `safeHrefOrNull` owns: reject the scheme, THEN normalize. This component
	// used to open-code that pair as `normalizeUrl` + `isSafeHref` on the
	// normalized result, which is a THIRD spelling of the gate in the module
	// (the others are `extensions.ts` and `safe-link.ts`) and the one that
	// dropped the "and normalize to nothing" half — the check `extensions.ts`
	// once forgot, which emitted `![](<>)`.
	//
	// `openHref` is a `$derived` and `normalizeUrl` runs on every keystroke of
	// this field, so it is deliberately not memoized: it is a short bounded
	// computation (see the ReDoS budget on `MAX_SHAPE_TEST_LENGTH`).
	const normalized = $derived(normalizeUrl(linkUrl));
	const openHref = $derived(safeHrefOrNull(linkUrl));
	const canOpen = $derived(openHref !== null);

	/** Clear the inline error on any keystroke. ONE handler for both fields —
	 * it was spelled twice, which is the visible cost of the form skeleton being
	 * copied rather than shared (see `FormShell`). */
	const clearError = () => (linkError = null);

	/** Remove the link from the current selection. Its own function because the
	 * inline `onclick` it used to carry was eleven lines nested three levels deep
	 * in the action row, and the failure branch (the command declined) is a
	 * POLICY — keep the form open with an error rather than closing on a write
	 * that did not land — that is worth reading on its own. */
	function removeLink() {
		const result = withEditor((e) => focusedChain(e).extendMarkRange('link').unsetLink().run());
		if (result === false) {
			linkError = 'The link could not be removed.';
			linkInput?.focus();
			return;
		}
		linkUrl = '';
		linkText = '';
		close();
	}

	function apply() {
		// Blocked: the user typed something that normalizes, and the gate
		// rejected it. Refuse with an inline error and keep the form open —
		// closing as if applied would silently drop the selection's link.
		if (normalized && !canOpen) {
			linkError = 'That URL scheme is blocked — try http(s)://, mailto:, or a relative link.';
			linkInput?.focus();
			return;
		}
		if (!normalized) {
			// Empty URL clears an existing link; with no link to clear it is
			// a missing input, not a remove — keep the form open.
			if (!hasLink) {
				linkError = 'Enter a URL for the link.';
				linkInput?.focus();
				return;
			}
		}
		linkError = null;
		const result = withEditor((editor) => applyLink(editor, linkUrl, linkText));
		if (result === false || result === 'failed') {
			linkError = 'The link could not be applied.';
			linkInput?.focus();
			return;
		}
		linkUrl = '';
		linkText = '';
		close();
	}

	// Escape closes the form. Per-control rather than one handler on the
	// <form>: Svelte's a11y rule rejects a keydown listener on a
	// non-interactive element, and keydown bubbles anyway, so the observable
	// behaviour is identical. `stopPropagation` keeps it from also reaching
	// PanelShell's panel keydown (which would close the whole panel too).
	const closeOnEscape = escapeToClose(() => close());

	// Shadow-root-safe mount for the transient open-link anchor (same seam as
	// pickImageFile/openInNewTab): inside a shadow host the anchor must mount
	// under the form's own root — document.body would land outside it.
	// Resolved through the shared `mountFromElement` (menu-dom.ts) from the
	// form's own input, so no new prop (and no editor accessor) is needed to
	// stay self-contained.
	function formMount(): HTMLElement | DocumentFragment {
		return mountFromElement((linkInput ?? linkTextInput) as Element | null) ?? document.body;
	}
</script>

<!-- The layout modifier is a class and not a boolean: `ed-form--link` is the
     two-field dialog's column layout, and `--compact` the single-field one.
     `ImageForm` wears `--compact` alone, which is why the width rules key on it
     rather than on the link modifier. -->
<FormShell
	{errId}
	class={compact ? 'ed-form--compact' : 'ed-form--link'}
	onclose={close}
	onsubmit={apply}
	error={linkError}
>
	<label class="ed-sr-only" for={textId}>Display text</label>
	<input
		bind:this={linkTextInput}
		bind:value={linkText}
		id={textId}
		aria-label={textId ? undefined : 'Display text'}
		placeholder="Display text"
		{...PLAIN_TEXT_INPUT_ATTRS}
		class="ed-in"
		oninput={clearError}
		onkeydown={closeOnEscape}
	/>
	<label class="ed-sr-only" for={urlId}>Link URL</label>
	<input
		bind:this={linkInput}
		bind:value={linkUrl}
		id={urlId}
		aria-label={urlId ? undefined : 'Link URL'}
		type="text"
		inputmode="url"
		placeholder="Link URL (https://…)"
		aria-invalid={linkError ? true : undefined}
		aria-describedby={linkError ? errId : undefined}
		{...PLAIN_TEXT_INPUT_ATTRS}
		class="ed-in"
		oninput={clearError}
		onkeydown={closeOnEscape}
	/>

	{#snippet actions(onEscape)}
		{#if !compact}
			<button
				type="button"
				class="ed-btn ed-btn--sm ed-btn--outline"
				onclick={close}
				onkeydown={onEscape}>Cancel</button
			>
		{/if}
		{#if compact}
			<!-- Shared wrapper (see TipWrap) so the disabled open-link stays keyboard-reachable. -->
			<!-- WCAG 2.5.3 (Label in Name), same as the bubble's preview-card
			     actions: the accessible name stays the plain "Open link" (so
			     voice control's "click Open link" still works) and the REASON it
			     is unavailable rides in the tip as the description. Naming the
			     button "Open link (unavailable…)" instead would announce a label
			     with no visible counterpart. -->
			{@const openLinkLabel = 'Open link'}
			<TipWrap
				tip={canOpen ? openLinkLabel : 'Open link — unavailable until the URL is valid'}
				disabled={!canOpen}
				label={openLinkLabel}
			>
				<button
					type="button"
					class="ed-btn ed-btn--icon"
					aria-label={openLinkLabel}
					disabled={!canOpen}
					onclick={() => openInNewTab(openHref, formMount())}
				>
					<ExternalLink class="ed-ic" aria-hidden="true"></ExternalLink>
				</button>
			</TipWrap>
		{:else if href && isSafeHref(href)}
			{@const openLabel = 'Open current link'}
			<a
				class="ed-form-open"
				{href}
				target="_blank"
				rel="noopener noreferrer"
				aria-label={openLabel}
				data-tip={openLabel}
			>
				<ExternalLink class="ed-ic" aria-hidden="true"></ExternalLink>
			</a>
		{/if}
		{#if hasLink}
			{@const removeLabel = 'Remove link'}
			<button
				type="button"
				class="ed-btn ed-btn--icon ed-danger"
				aria-label={removeLabel}
				data-tip={removeLabel}
				onkeydown={onEscape}
				onclick={removeLink}
			>
				<Unlink class="ed-ic" aria-hidden="true"></Unlink>
			</button>
		{/if}
		<!-- `onkeydown` here is LOAD-BEARING, and it is why `FormShell` passes
		     the handler into this snippet: Escape on the submit button would
		     otherwise reach the bubble behind this form and close the bubble too
		     (`ContextBubble.test.ts` pins it). -->
		<button type="submit" class="ed-btn ed-btn--sm" onkeydown={onEscape}>Apply</button>
	{/snippet}
</FormShell>
