<script lang="ts">
	import { ExternalLink, Unlink } from '@lucide/svelte';
	import type { WithEditor } from '../actions';
	import { applyLink, openInNewTab, safeHrefOrNull } from '../link-url';
	import { lastResortMount, mountFromElement } from '../menu-dom';
	import { createFormIds } from '../state/form-ids.svelte';
	import {
		BUTTON_CLASS,
		LINK_APPLY_FAILED_MESSAGE,
		LINK_REMOVE_FAILED_MESSAGE,
		LINK_SCHEME_BLOCKED_MESSAGE,
		LINK_URL_REQUIRED_MESSAGE,
		PLAIN_TEXT_INPUT_ATTRS
	} from '../constants';
	import TextField from './TextField.svelte';
	import TipWrap from './TipWrap.svelte';
	import FormShell from './FormShell.svelte';

	import { focusedChain } from '../menu-dom';
	let {
		linkUrl = $bindable(''),
		linkInput = $bindable<HTMLInputElement | null>(null),
		linkText = $bindable(''),
		linkTextInput = $bindable<HTMLInputElement | null>(null),
		hasLink = false,
		href = '',
		withEditor,
		variant,
		onclose
	}: {
		linkUrl: string;
		linkInput: HTMLInputElement | null;
		/** Display text — prefilled from the selection, inserted on a collapsed caret. */
		linkText: string;
		linkTextInput: HTMLInputElement | null;
		/** Whether the target already carries a link (shows Remove). */
		hasLink?: boolean;
		/**
		 * The current href, shown as a clickable "test before applying" link.
		 *
		 * Only the `panel` variant renders it — see {@link variant}. It is still a
		 * plain prop rather than two components because the FIELDS and the submit
		 * path are identical, and splitting those would duplicate the apply logic
		 * that is the whole point of having one form.
		 */
		href?: string;
		withEditor: WithEditor;
		/**
	 * WHICH surface this form is on — and it selects behaviour, not layout.
	 * So it is a string union and not `compact: boolean`: the flag chooses
	 * TWO branches (a disabled "Open link" `TipWrap` button, and — by sitting in
	 * front of the `{:else if href …}` arm — it makes the anchor below it
	 * UNREACHABLE). A reader met `compact` here would reasonably take it for a
	 * layout flag, which is what a name has to rule out.
	 *
	 * The DISMISS control is deliberately not one of the branches. Cancel renders
	 * in both variants: `ImageForm` shows the same control in the same bubble,
	 * and one dismissive action in two forms must not be two different controls.
	 *
	 * A discriminated name says what it selects, and the unreachable arm is
	 * visible rather than inferred: only `panel` renders the "open the current
	 * link" anchor.
		 */
		variant: 'panel' | 'bubble';
		/**
		 * REQUIRED, and there is no `panel.closeMenu()` fallback.
		 *
		 * Do not re-thread `panel` for the close alone: both callers already hold
		 * a close, and making the callback required removes a prop from two
		 * components and a hop from the panel's own close. It also makes the
		 * choice explicit: a bubble collapses its edit form, a panel closes the
		 * slot.
		 */
		onclose: () => void;
	} = $props();

	// Rejected-protocol feedback: tiptap's setLink silently returns false for
	// non-allowlisted schemes (javascript:/data:/…), so validate up front and
	// keep the form open with an inline error instead of closing as if applied.
	let linkError = $state<string | null>(null);
	// The REMOVAL failure, on its OWN channel.
	//
	// One error field for two unrelated outcomes put the removal failure on the
	// URL field: it was announced `aria-invalid="true"`, its accessible
	// description became "The link could not be removed.", and the focus moved
	// to the URL input — telling the user the URL was what needed fixing when
	// nothing about the URL was. The URL's error and the action's error are
	// different facts, and they are announced differently.
	let removeError = $state<string | null>(null);
	// Unique ids for the label/error wiring (multiple forms can mount at once).
	// Hydration-safety rationale lives with the helper.
	const formIds = createFormIds('ed-link');
	const urlId = $derived(formIds.id('url'));
	const textId = $derived(formIds.id('text'));
	const errId = $derived(formIds.id('err'));
	const removeErrId = $derived(formIds.id('rmerr'));
	// TWO derived values, deliberately, and not two spellings of one rule:
	// `typed` answers "did the user type anything at all" (the form needs
	// to tell an empty field from a blocked scheme — they get different error
	// copy and opposite behaviors), while `openHref` is the single two-step gate
	// `safeHrefOrNull` owns: reject the scheme, THEN normalize. Open-coding that
	// pair here as `normalizeUrl` + `isSafeHref` on the
	// normalized result is a THIRD spelling of the gate in the module
	// (the others are `extensions.ts` and `safe-link.ts`).
	//
	// `openHref` is a `$derived` and `normalizeUrl` runs on every keystroke of
	// this field, so it is deliberately not memoized: it is a short, linear
	// computation (the shape tests no longer backtrack — see
	// docs/details/editor-urls-and-content.md).
	//
	// "Did the user type anything that normalizes" is asked WITHOUT normalizing.
	// `safeHrefOrNull` calls `normalizeUrl` internally, so asking the second
	// question through it would run the full normalization twice per keystroke —
	// and a large paste is the case that pays. The two `$derived`s above are
	// still two (they answer different questions and the form needs both); the
	// second normalization is what is gone.
	const typed = $derived(linkUrl.trim() !== '');
	const openHref = $derived(safeHrefOrNull(linkUrl));
	const canOpen = $derived(openHref !== null);
	// The SAME two-step gate Apply uses (reject the scheme, then normalize), so the
	// "test the current link" anchor and the field cannot show two spellings of one
	// link.
	const currentHref = $derived(safeHrefOrNull(href));

	/** Clear BOTH inline errors on any keystroke. ONE handler for both fields —
	 * it was spelled twice, which is the visible cost of the form skeleton being
	 * copied rather than shared (see `FormShell`). */
	// `TextField`'s `oninput` hands the NEW VALUE, so the errors clear on any
	// keystroke. The signature is the component's, not this form's — hence the
	// wrapper.
	//
	// `removeError` is cleared here too, and the pairing is the point: it is the
	// ACTION's error, so a keystroke in the URL does not literally invalidate it —
	// but leaving it standing meant the message survived every edit of the URL it
	// was about and then rendered BESIDE a later Apply failure, two paragraphs
	// about two different actions with nothing saying which was current. The form
	// reports one outcome at a time; the next thing the user does retires the
	// last one.
	const clearError = (_value: string) => {
		linkError = null;
		removeError = null;
	};

	/** Remove the link from the current selection. Its own function rather than an
	 * inline `onclick` buried in the action row, because the failure branch (the
	 * command declined) is a
	 * POLICY — keep the form open with an error rather than closing on a write
	 * that did not land — that is worth reading on its own. */
	function removeLink() {
		// This action supersedes the previous one, so the FIELD error goes with it
		// — the mirror of `apply` clearing `removeError`. Without this, a blocked
		// scheme followed by a failed Remove rendered both paragraphs at once and
		// left the URL announced as the invalid field.
		linkError = null;
		const result = withEditor((e) => focusedChain(e).extendMarkRange('link').unsetLink().run());
		if (result === false) {
			// The ACTION's error, not the URL's — and the focus STAYS on the
			// Remove button, which is where the user is and where the retry is.
			// Moving it to the URL field said the URL was what needed fixing.
			removeError = LINK_REMOVE_FAILED_MESSAGE;
			return;
		}
		linkUrl = '';
		linkText = '';
		onclose();
	}

	function apply() {
		// This action supersedes the previous one, so the REMOVE error goes with
		// it. A `Remove` that failed and then an `Apply` that fails would
		// otherwise render two paragraphs about two different actions, with
		// nothing saying which is current — and clicking Apply is not a
		// keystroke, so `clearError` never sees it.
		removeError = null;
		// Blocked: the user typed something that normalizes, and the gate
		// rejected it. Refuse with an inline error and keep the form open —
		// closing as if applied would silently drop the selection's link.
		if (typed && !canOpen) {
			linkError = LINK_SCHEME_BLOCKED_MESSAGE;
			linkInput?.focus();
			return;
		}
		if (!typed) {
			// Empty URL clears an existing link; with no link to clear it is
			// a missing input, not a remove — keep the form open.
			if (!hasLink) {
				linkError = LINK_URL_REQUIRED_MESSAGE;
				linkInput?.focus();
				return;
			}
		}
		linkError = null;
		const result = withEditor((editor) => applyLink(editor, linkUrl, linkText));
		if (result === false || result === 'failed') {
			linkError = LINK_APPLY_FAILED_MESSAGE;
			linkInput?.focus();
			return;
		}
		linkUrl = '';
		linkText = '';
		onclose();
	}

	// Shadow-root-safe mount for the transient open-link anchor (same seam as
	// pickImageFile/openInNewTab): inside a shadow host the anchor must mount
	// under the form's own root — document.body would land outside it.
	// Resolved through the shared `mountFromElement` (menu-dom.ts) from the
	// form's own input, so no new prop (and no editor accessor) is needed to
	// stay self-contained.
	function formMount(): HTMLElement | DocumentFragment | null {
		// The null arm is the case a cast used to hide. Both targets are inputs, so
		// the two are disjoint shapes, and with NEITHER mounted there is no node to
		// derive a root from — `lastResortMount(null)` would walk the DOCUMENT's
		// tree and land the anchor outside a shadow root, which is the one thing
		// this seam exists to prevent. `null` lets `openInNewTab` take its own
		// safe path instead.
		const el: Element | null = linkInput ?? linkTextInput;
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
	actionErrId={removeErrId}
	class={variant === 'bubble' ? 'ed-form--compact' : 'ed-form--link'}
	{onclose}
	onsubmit={apply}
	error={linkError}
	actionError={removeError}
>
	<!-- `onEscape` is `FormShell`'s, handed to both rows. Do NOT build a local
	     `escapeToClose(() => onclose())` here — that is the same
	     handler, the same `stopPropagation` half, re-derived — while the shell
	     owns the identical one for the buttons below. Escape inside a field must
	     not ALSO reach `PanelShell`'s panel keydown and close the panel behind
	     the form, and that guarantee has one implementation. -->
	{#snippet children(onEscape)}
		<TextField
			id={textId}
			label="Display text"
			bind:input={linkTextInput}
			value={linkText}
			placeholder="Display text"
			attrs={PLAIN_TEXT_INPUT_ATTRS}
			oninput={(value) => {
				linkText = value;
				clearError(value);
			}}
			onkeydown={onEscape}
		/>
		<TextField
			id={urlId}
			label="Link URL"
			bind:input={linkInput}
			value={linkUrl}
			inputmode="url"
			placeholder="Link URL (https://…)"
			invalid={!!linkError}
			describedBy={linkError ? errId : undefined}
			attrs={PLAIN_TEXT_INPUT_ATTRS}
			oninput={(value) => {
				linkUrl = value;
				clearError(value);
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
		<button type="button" class={BUTTON_CLASS.outlineSm} onclick={onclose} onkeydown={onEscape}>
			Cancel
		</button>
		{#if variant === 'bubble'}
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
				<button
					type="button"
					class={BUTTON_CLASS.icon}
					aria-label={openLinkLabel}
					disabled={!canOpen}
					onclick={() => openInNewTab(openHref, formMount())}
				>
					<ExternalLink class="ed-ic" aria-hidden="true"></ExternalLink>
				</button>
			</TipWrap>
		{:else if currentHref}
			{@const openLabel = 'Open current link'}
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
		{#if hasLink}
			{@const removeLabel = 'Remove link'}
			<button
				type="button"
				class="{BUTTON_CLASS.icon} ed-danger"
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
		<button type="submit" class={BUTTON_CLASS.primarySm} onkeydown={onEscape}>Apply</button>
	{/snippet}
</FormShell>
