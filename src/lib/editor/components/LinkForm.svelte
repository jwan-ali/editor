<script lang="ts">
	import { Button } from '@ja/ui';
	import { ExternalLink, Unlink } from '@lucide/svelte';
	import type { WithEditor } from '../actions';
	import { applyLink, openInNewTab } from '../link-commands';
	import { safeRenderableHrefOrNull } from '../link-url';
	import { lastResortMount, mountFromElement } from '../editor-dom';
	import { focusedChain } from '../selection-commands';
	import type { BubbleState } from '../state/bubble.svelte';
	import { BUTTON_PROPS, PLAIN_TEXT_INPUT_ATTRS } from '../constants';
	import TextField from './TextField.svelte';
	import TipWrap from './TipWrap.svelte';
	import FormShell from './FormShell.svelte';
	import { useLabels } from '../labels-context';
	const { names, messages } = useLabels();
	const controls = names.linkFormControls;

	/**
	 * The shared link form, rendered by the toolbar's `link` panel (`PanelSwitch`)
	 * and by the bubble's Edit form (`ContextBubble`). Both edit the SAME drafts, so
	 * the form takes the store rather than one binding per field.
	 */
	let {
		link,
		href,
		withEditor,
		variant,
		onclose
	}: {
		/** Owns the drafts, the two bound inputs and "does the target already carry a
		 * link" (which shows Remove). */
		link: BubbleState['link'];
		/** The current href, shown by the `panel` variant as a "test before applying" link. REQUIRED:
		 * a prop default is read once, so it would keep the link the document had at mount. */
		href: string;
		withEditor: WithEditor;
		/** WHICH surface this form is on: it picks which "open" control the row gets. */
		variant: 'panel' | 'bubble';
		/** The caller's own close: a bubble collapses its form, a panel closes the slot. */
		onclose: () => void;
	} = $props();

	// Rejected-protocol feedback: tiptap's setLink silently returns false for
	// non-allowlisted schemes (javascript:/data:/…), so validate up front and
	// keep the form open with an inline error instead of closing as if applied.
	let linkError = $state<string | null>(null);
	// Remove's and Apply's failures, on ONE channel of their own: a refused write is not a bad URL.
	// See docs/details/editor-bubbles.md §"The link form has one action-error channel".
	let actionError = $state<string | null>(null);
	const uid = $props.id();
	const urlId = `ed-link-${uid}-url`;
	const textId = `ed-link-${uid}-text`;
	const errId = `ed-link-${uid}-err`;
	const actionErrId = `ed-link-${uid}-actionerr`;
	// `typed` asks whether ANYTHING was typed: empty and blocked get different copy. `openHref` is the
	// RENDER gate, while Apply keeps the STORE gate (`applyLink`), so a `file:` destination can be
	// saved but not opened. See docs/details/editor-urls-and-content.md.
	const typed = $derived(link.url.trim() !== '');
	const openHref = $derived(safeRenderableHrefOrNull(link.url));
	const canOpen = $derived(openHref !== null);
	// The SAME two-step gate, for the "test the current link" anchor: the open
	// action and the field cannot show two spellings of one link.
	const currentHref = $derived(safeRenderableHrefOrNull(href));

	/** The form reports one outcome at a time. Both fields clear this one, only the URL's field
	 * clears `linkError`. */
	const clearActionError = () => {
		actionError = null;
	};
	const clearUrlError = () => {
		linkError = null;
		clearActionError();
	};

	/** A failure keeps the form open, and focus on the button, which is where the retry is. */
	function removeLink() {
		clearUrlError();
		const result = withEditor((e) => focusedChain(e).extendMarkRange('link').unsetLink().run(), {
			mutating: true
		});
		if (result === false) {
			actionError = messages.linkRemoveFailed;
			return;
		}
		link.url = '';
		link.text = '';
		onclose();
	}

	/** The URL's own validity — nothing about whether the editor can take the
	 * write, which is the action channel's half of the split. */
	function fieldError(): string | null {
		// Blocked: the user typed something that normalizes, and the gate
		// rejected it. Keep the form open — closing as if applied would silently
		// drop the selection's link.
		if (typed && !canOpen) return messages.linkSchemeBlocked;
		// Empty URL clears an existing link; with no link to clear it is a
		// missing input, not a remove — keep the form open.
		if (!typed && !link.hasLink) return messages.linkUrlRequired;
		return null;
	}

	function apply() {
		// Apply supersedes a failed Remove, and a click is not a keystroke, so the
		// field's own clear never sees it.
		clearActionError();
		const invalid = fieldError();
		if (invalid) {
			linkError = invalid;
			link.input?.focus();
			return;
		}
		linkError = null;
		const result = withEditor(
			(editor) => applyLink(editor, link.url, link.text),
			{ mutating: true }
		);
		if (result === false || result === 'failed') {
			actionError = messages.linkApplyFailed;
			return;
		}
		link.url = '';
		link.text = '';
		onclose();
	}

	// Shadow-root-safe mount for the open-link anchor (same seam as
	// pickImageFile/openInNewTab), resolved from the form's own input so no new
	// prop is needed. `null` when neither input is mounted: `lastResortMount`
	// would walk the document and land outside a shadow root, so `openInNewTab`
	// takes its own safe path instead.
	function formMount(): HTMLElement | DocumentFragment | null {
		const el: Element | null = link.input ?? link.textInput;
		if (!el) return null;
		return lastResortMount(mountFromElement(el));
	}
</script>

<!-- The layout modifier is a class and not a boolean: `ed-form--link` is the
     two-field dialog's column layout, and `--compact` the single-field one.
     `ImageForm` wears `--compact` alone, which is why the width rules key on it
     rather than on the link modifier. -->
<FormShell
	{errId}
	{actionErrId}
	class={variant === 'bubble' ? 'ed-form--compact' : 'ed-form--link'}
	cancelLabel={controls.cancel}
	{onclose}
	onsubmit={apply}
	error={linkError}
	{actionError}
>
	{#snippet children()}
		<TextField
			id={textId}
			label={controls.textLabel}
			bind:input={link.textInput}
			value={link.text}
			placeholder={controls.textPlaceholder}
			attrs={PLAIN_TEXT_INPUT_ATTRS}
			oninput={(value) => {
				link.text = value;
				// NOT the URL error: this field cannot make a blocked URL valid.
				clearActionError();
			}}
		/>
		<TextField
			id={urlId}
			label={controls.urlLabel}
			bind:input={link.input}
			value={link.url}
			inputmode="url"
			placeholder={controls.urlPlaceholder}
			invalid={!!linkError}
			describedBy={linkError ? errId : undefined}
			attrs={PLAIN_TEXT_INPUT_ATTRS}
			oninput={(value) => {
				link.url = value;
				clearUrlError();
			}}
		/>
	{/snippet}

	{#snippet actions()}
		{#if variant === 'bubble'}
			<!-- Shared wrapper (see TipWrap) so the disabled open-link stays keyboard-reachable. -->
			<!-- WCAG 2.5.3 (Label in Name): the name stays the plain "Open link", the
			     reason it is unavailable rides in the tip as the description. -->
			{const openLinkLabel = $derived(controls.open)}
			<TipWrap
				tip={canOpen ? openLinkLabel : controls.openUnavailableTip}
				disabled={!canOpen}
				label={openLinkLabel}
			>
				<Button
					type="button"
					{...BUTTON_PROPS.icon}
					aria-label={openLinkLabel}
					disabled={!canOpen}
					onclick={() => openInNewTab(openHref, formMount())}
				>
					<ExternalLink class="ed-ic" aria-hidden="true"></ExternalLink>
				</Button>
			</TipWrap>
		{:else if currentHref}
			{const openLabel = $derived(controls.openCurrent)}
			<a
				class="ed-form-open"
				href={currentHref}
				target="_blank"
				rel="noopener noreferrer"
				aria-label={openLabel}
				data-tip={openLabel}
			>
				<ExternalLink class="ed-ic" aria-hidden="true"></ExternalLink>
			</a>
		{/if}
		{#if link.hasLink}
			{const removeLabel = $derived(controls.remove)}
			<Button
				type="button"
				variant={BUTTON_PROPS.icon.variant}
				class="{BUTTON_PROPS.icon.class} ed-danger"
				aria-label={removeLabel}
				data-tip={removeLabel}
				onclick={removeLink}
			>
				<Unlink class="ed-ic" aria-hidden="true"></Unlink>
			</Button>
		{/if}
		<Button {...BUTTON_PROPS.primary} type="submit">{controls.apply}</Button>
	{/snippet}
</FormShell>
