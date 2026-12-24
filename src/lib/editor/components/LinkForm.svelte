<script lang="ts">
	import { Button } from '@ja/ui';
	import { ExternalLink, Unlink } from '@lucide/svelte';
	import type { WithEditor } from '../actions';
	import { applyLink, openInNewTab, safeRenderableHrefOrNull } from '../link-url';
	import { focusedChain, lastResortMount, mountFromElement } from '../menu-dom';
	import type { ContextMenuState } from '../state/context-menu.svelte';
	import { createFormIds } from '../state/form-ids.svelte';
	import {
		BUTTON_PROPS,
		hostLabel,
		LINK_APPLY_FAILED_MESSAGE,
		LINK_FORM_LABELS,
		LINK_REMOVE_FAILED_MESSAGE,
		LINK_SCHEME_BLOCKED_MESSAGE,
		LINK_URL_REQUIRED_MESSAGE,
		PLAIN_TEXT_INPUT_ATTRS
	} from '../constants';
	import type { EditorLabels, LinkFormLabelId } from '../types';
	import TextField from './TextField.svelte';
	import TipWrap from './TipWrap.svelte';
	import FormShell from './FormShell.svelte';

	/**
	 * The shared link form, rendered by the toolbar's `link` panel (`PanelSwitch`)
	 * and by the bubble's Edit form (`ContextBubble`). Both edit the SAME drafts, so
	 * the form takes the store rather than one binding per field.
	 */
	let {
		bubble,
		href,
		withEditor,
		variant,
		labels,
		onclose
	}: {
		/** Owns the drafts, the two bound inputs and "does the target already carry a
		 * link" (which shows Remove). */
		bubble: ContextMenuState;
		/**
		 * The current href, shown as a clickable "test before applying" link. Only
		 * the `panel` variant renders it.
		 *
		 * REQUIRED, and not defaulted: a prop default is read once, at component
		 * init, so a form that defaulted it would keep the link the document had when
		 * it mounted. A required prop makes each caller name its own tracked
		 * expression.
		 */
		href: string;
		withEditor: WithEditor;
		/**
		 * WHICH surface this form is on — it selects BEHAVIOUR, not layout, hence a
		 * string union rather than `compact: boolean`: only `panel` renders the
		 * "open the current link" anchor, and the `{:else if currentHref}` arm that
		 * guard makes unreachable is the visibility the name buys. Cancel is not one
		 * of the branches — `ImageForm` shows the same control in the same bubble.
		 */
		variant: 'panel' | 'bubble';
		/** The field labels, placeholders and verbs
		 * (`EditorProps.labels.linkFormControls`). */
		labels?: EditorLabels;
		/**
		 * REQUIRED, and there is no `panel.closeMenu()` fallback: a bubble collapses
		 * its edit form, a panel closes the slot, and each caller already holds its
		 * own close.
		 */
		onclose: () => void;
	} = $props();

	// Rejected-protocol feedback: tiptap's setLink silently returns false for
	// non-allowlisted schemes (javascript:/data:/…), so validate up front and
	// keep the form open with an inline error instead of closing as if applied.
	let linkError = $state<string | null>(null);
	// The ACTION failures — Remove's and Apply's — on their OWN channel, never
	// `linkError`: a refusal from `withEditor` (readonly, dead chain, throw) is
	// not a bad URL, so reporting it there marked the field `aria-invalid`,
	// described it as the failure and moved focus to it.
	//
	// ONE field for both verbs: each action clears the channel before it runs, so
	// the two outcomes are mutually exclusive, and `FormShell` renders one action
	// error at a time. A field per verb was two homes for one message.
	// See docs/details/editor-bubbles.md §"The link form has one action-error channel".
	let actionError = $state<string | null>(null);
	// Unique ids for the label/error wiring (multiple forms can mount at once).
	// Hydration-safety rationale lives with the helper.
	const formIds = createFormIds('ed-link');
	const urlId = $derived(formIds.id('url'));
	const textId = $derived(formIds.id('text'));
	const errId = $derived(formIds.id('err'));
	const actionErrId = $derived(formIds.id('actionerr'));
	// Two answers, not two spellings of one: `typed` asks whether ANYTHING was
	// typed (empty and blocked get different copy and opposite behaviour, so it
	// must not normalize), `openHref` is `safeRenderableHrefOrNull`, the module's
	// scheme-then-normalize gate at the RENDER end of the pipe. Apply keeps the
	// STORE gate (`applyLink` → `safeHrefOrNull`), so a `file:` destination can
	// still be saved while the open action refuses it. See
	// docs/details/editor-urls-and-content.md.
	const typed = $derived(bubble.contextLinkUrl.trim() !== '');
	const openHref = $derived(safeRenderableHrefOrNull(bubble.contextLinkUrl));
	const canOpen = $derived(openHref !== null);
	// The SAME two-step gate, for the "test the current link" anchor: the open
	// action and the field cannot show two spellings of one link.
	const currentHref = $derived(safeRenderableHrefOrNull(href));

	/** One control's name, or its module default — the keyed override every other
	 * surface in the module offers (`FindPanel`'s `controlName` is the sibling).
	 * Read during render, so a host swap lands without remounting the form. */
	const controlName = (id: LinkFormLabelId): string =>
		hostLabel(labels?.linkFormControls, LINK_FORM_LABELS, id);

	/** Retire the ACTION errors: the form reports one outcome at a time, and the
	 * next thing the user does supersedes the last. Both fields clear these (a
	 * keystroke cannot invalidate a dispatch refusal), while only the URL
	 * field's retires `linkError`. The `_value` is `TextField`'s signature. */
	const clearActionError = () => {
		actionError = null;
	};
	const clearUrlError = (_value: string) => {
		linkError = null;
		clearActionError();
	};

	/** Remove the link from the selection. Named rather than an inline `onclick`
	 * because its failure branch is a POLICY: keep the form open rather than
	 * close on a write that did not land. */
	function removeLink() {
		// This action supersedes the previous one, so the FIELD error goes with it
		// — the mirror of `apply` clearing the ACTION errors. Without this, a
		// blocked scheme followed by a failed Remove rendered both paragraphs at
		// once and left the URL announced as the invalid field.
		linkError = null;
		actionError = null;
		const result = withEditor((e) => focusedChain(e).extendMarkRange('link').unsetLink().run(), {
			mutating: true
		});
		if (result === false) {
			// The ACTION's error, not the URL's — and the focus STAYS on the
			// Remove button, which is where the user is and where the retry is.
			// Moving it to the URL field said the URL was what needed fixing.
			actionError = LINK_REMOVE_FAILED_MESSAGE;
			return;
		}
		bubble.contextLinkUrl = '';
		bubble.contextLinkText = '';
		onclose();
	}

	/** The URL's own validity — nothing about whether the editor can take the
	 * write, which is the action channel's half of the split. */
	function fieldError(): string | null {
		// Blocked: the user typed something that normalizes, and the gate
		// rejected it. Keep the form open — closing as if applied would silently
		// drop the selection's link.
		if (typed && !canOpen) return LINK_SCHEME_BLOCKED_MESSAGE;
		// Empty URL clears an existing link; with no link to clear it is a
		// missing input, not a remove — keep the form open.
		if (!typed && !bubble.contextLinkHasLink) return LINK_URL_REQUIRED_MESSAGE;
		return null;
	}

	function apply() {
		// Apply supersedes a failed Remove, and a click is not a keystroke, so the
		// field's own clear never sees it.
		clearActionError();
		const invalid = fieldError();
		if (invalid) {
			linkError = invalid;
			bubble.contextLinkInput?.focus();
			return;
		}
		linkError = null;
		const result = withEditor(
			(editor) => applyLink(editor, bubble.contextLinkUrl, bubble.contextLinkText),
			{ mutating: true }
		);
		if (result === false || result === 'failed') {
			// The ACTION's error, not the URL's. Focus stays on the submit button
			// the user pressed, which is where the retry is.
			actionError = LINK_APPLY_FAILED_MESSAGE;
			return;
		}
		bubble.contextLinkUrl = '';
		bubble.contextLinkText = '';
		onclose();
	}

	// Shadow-root-safe mount for the open-link anchor (same seam as
	// pickImageFile/openInNewTab), resolved from the form's own input so no new
	// prop is needed. `null` when neither input is mounted: `lastResortMount`
	// would walk the document and land outside a shadow root, so `openInNewTab`
	// takes its own safe path instead.
	function formMount(): HTMLElement | DocumentFragment | null {
		const el: Element | null = bubble.contextLinkInput ?? bubble.contextLinkTextInput;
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
	{onclose}
	onsubmit={apply}
	error={linkError}
	{actionError}
>
	<!-- `onEscape` is `FormShell`'s, handed to both rows: do NOT re-derive a local
	     `escapeToClose`. Escape in a field must not also reach the panel's keydown
	     and close the panel behind the form, and that has one implementation. -->
	{#snippet children(onEscape)}
		<TextField
			id={textId}
			label={controlName('textLabel')}
			bind:input={bubble.contextLinkTextInput}
			value={bubble.contextLinkText}
			placeholder={controlName('textPlaceholder')}
			attrs={PLAIN_TEXT_INPUT_ATTRS}
			oninput={(value) => {
				bubble.contextLinkText = value;
				// NOT the URL error: this field cannot make a blocked URL valid.
				clearActionError();
			}}
			onkeydown={onEscape}
		/>
		<TextField
			id={urlId}
			label={controlName('urlLabel')}
			bind:input={bubble.contextLinkInput}
			value={bubble.contextLinkUrl}
			inputmode="url"
			placeholder={controlName('urlPlaceholder')}
			invalid={!!linkError}
			describedBy={linkError ? errId : undefined}
			attrs={PLAIN_TEXT_INPUT_ATTRS}
			oninput={(value) => {
				bubble.contextLinkUrl = value;
				clearUrlError(value);
			}}
			onkeydown={onEscape}
		/>
	{/snippet}

	{#snippet actions(onEscape)}
		<!-- BOTH variants, and it used to be panel-only. Escape and a press outside
		     stay the quick paths; this is the DISCOVERABLE one, and the bubble is a
		     floating surface where a keyboard user has neither. `ImageForm` renders
		     a Cancel beside its Save in this same bubble, so suppressing this one
		     made one dismissive action two different controls. -->
		<Button {...BUTTON_PROPS.secondary} type="button" onclick={onclose} onkeydown={onEscape}>
			{controlName('cancel')}
		</Button>
		{#if variant === 'bubble'}
			<!-- Shared wrapper (see TipWrap) so the disabled open-link stays keyboard-reachable. -->
			<!-- WCAG 2.5.3 (Label in Name): the name stays the plain "Open link", the
			     reason it is unavailable rides in the tip as the description. -->
			{@const openLinkLabel = controlName('open')}
			<TipWrap
				tip={canOpen ? openLinkLabel : controlName('openUnavailableTip')}
				disabled={!canOpen}
				label={openLinkLabel}
				onkeydown={onEscape}
			>
				<!-- `onkeydown={onEscape}` is LOAD-BEARING, for the reason
				     `FormShell`'s `actions` docstring gives: Escape on a control
				     inside a bubble reaches the bubble's own keydown, whose
				     `isTypingTarget` guard does not cover a button — so without a
				     handler here, dismissing the form also closed the WHOLE
				     selection bubble and `focusDocument()` reclaimed the caret.
				     Reachable exactly when the URL is valid — i.e. the user tested
				     the link and pressed Escape to back out, which is the path the
				     control exists to serve.

				     It is bound on the WRAPPER, not on this button, because this
				     button is DISABLED while the URL is invalid — and a disabled
				     button dispatches no keydown at all. The wrapper is the
				     focusable proxy in that state (see `TipWrap`), so it is the
				     element that actually holds the tab stop and receives the
				     key. Binding it here alone meant Escape reached the bubble
				     and closed the WHOLE bubble in exactly the state where the
				     user could not press Escape on a working control. -->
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
			{@const openLabel = controlName('openCurrent')}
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
		{#if bubble.contextLinkHasLink}
			{@const removeLabel = controlName('remove')}
			<Button
				type="button"
				variant={BUTTON_PROPS.icon.variant}
				class="{BUTTON_PROPS.icon.class} ed-danger"
				aria-label={removeLabel}
				data-tip={removeLabel}
				onkeydown={onEscape}
				onclick={removeLink}
			>
				<Unlink class="ed-ic" aria-hidden="true"></Unlink>
			</Button>
		{/if}
		<!-- `onkeydown` here is LOAD-BEARING, and it is why `FormShell` passes
		     the handler into this snippet: Escape on the submit button would
		     otherwise reach the bubble behind this form and close the bubble too
		     (`ContextBubble.dom.test.ts` pins it). -->
		<Button {...BUTTON_PROPS.primary} type="submit" onkeydown={onEscape}
			>{controlName('apply')}</Button>
	{/snippet}
</FormShell>
