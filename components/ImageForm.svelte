<script lang="ts">
	import type { WithEditor } from '../actions';
	import { Check } from '@lucide/svelte';
	import { createFormIds } from '../state/form-ids.svelte';
	import {
		BUTTON_CLASS,
		hostLabel,
		IMAGE_ALT_SAVE_FAILED_MESSAGE,
		IMAGE_FORM_LABELS,
		PROSE_INPUT_ATTRS
	} from '../constants';
	import type { EditorLabels, ImageFormLabelId } from '../types';
	import { MAX_ALT_LENGTH } from '../upload';
	import FormShell from './FormShell.svelte';
	import TextField from './TextField.svelte';

	let {
		alt = $bindable(''),
		input = $bindable<HTMLInputElement | null>(null),
		withEditor,
		labels,
		onclose
	}: {
		alt: string;
		input: HTMLInputElement | null;
		withEditor: WithEditor;
		/** The field label, placeholder, empty-alt hint and verbs
		 * (`HostProps.labels.imageFormControls`). */
		labels?: EditorLabels;
		onclose: () => void;
	} = $props();

	/** One control's name, or its module default — the keyed override every other
	 * surface in the module offers (`LinkForm`'s is the sibling). */
	const controlName = (id: ImageFormLabelId): string =>
		hostLabel(labels?.imageFormControls, IMAGE_FORM_LABELS, id);

	let error = $state<string | null>(null);
	// Same id strategy as LinkForm, from the shared helper — and the reason the
	// ERROR id is passed INTO `FormShell` rather than minted there: the input's
	// `aria-describedby` and the paragraph's `id` have to come from one allocation,
	// or a fifth field added to one form would describe an element that does not
	// exist. The `<label>` + pre-mount `aria-label` fallback below is LinkForm's
	// approach too, and is `TextField`'s shared shape rather than two habits that
	// happen to match.
	const formIds = createFormIds('ed-image-alt');
	const inputId = $derived(formIds.id('input'));
	const errorId = $derived(formIds.id('err'));
	/**
	 * Whether saving an EMPTY alt is worth a second look.
	 *
	 * An image with no alt text is invisible to a screen reader, and this editor
	 * is a knowledge-base authoring tool: an un-alt'd screenshot is a real defect
	 * in a published article, and the form is the one moment the author is looking
	 * at the image. `alt=""` is also legitimate — it marks a DECORATIVE image —
	 * so this is a hint and not a gate: it never blocks the save, and the copy
	 * says what to do instead of only what is wrong.
	 *
	 * It is a hint rather than a warning-with-a-dialog because the bubble's form
	 * is a floating surface with no room for a confirmation step, and a modal
	 * would be a worse answer than a line of text the author can read and ignore.
	 */
	const altIsEmpty = $derived(alt.trim().length === 0);
	const hintId = $derived(formIds.id('hint'));
	// ONE `aria-describedby` for both, space-joined. Written as a derived rather
	// than two attributes because an element can carry the attribute only once —
	// a second `aria-describedby` would silently replace the first, so whichever
	// branch came last would win and the other message would be unreachable.
	const describedBy = $derived(
		[error ? errorId : null, altIsEmpty ? hintId : null].filter(Boolean).join(' ') || undefined
	);

	/**
	 * Trim to `MAX_ALT_LENGTH`, surrogate-safe.
	 *
	 * Every INSERT path clamps through `sanitizeImageAlt` (`upload.ts`) — picker,
	 * paste, drop, slash — and this is the one write path that does not, so a user
	 * pasting a long string into the alt field wrote it verbatim into the image
	 * node and from there into the stored document JSON, the rendered HTML and the
	 * KB save validator. `Array.from` rather than `slice` because `slice` can split
	 * a surrogate pair and leave a lone surrogate in the document — the exact hazard
	 * `sanitizeImageAlt`'s own docstring is about.
	 */
	function clampedAlt(): string {
		const chars = Array.from(alt.trim());
		return chars.length <= MAX_ALT_LENGTH
			? chars.join('')
			: chars.slice(0, MAX_ALT_LENGTH).join('').trimEnd();
	}

	function apply() {
		const result = withEditor(
			(editor) => {
				// `updateAttributes` writes to the CURRENT selection (the store parks
				// it on the image at open), so a moved selection must be refused.
				if (!editor.isActive('image')) return false;
				return editor.commands.updateAttributes('image', { alt: clampedAlt() });
			},
			{ mutating: true }
		);
		if (result === false) {
			// A FAILED apply keeps the form open — same policy as LinkForm's, and
			// the reason `FormShell` separates `onsubmit` from `onclose`: closing a
			// dialog whose write did not land loses the user's draft silently.
			error = IMAGE_ALT_SAVE_FAILED_MESSAGE;
			input?.focus();
			return;
		}
		onclose();
	}
</script>

<!-- `ed-form--compact` alone. This form is a SINGLE field: it has no link, no
     second input and no `.ed-form-open` anchor, so it carries no `ed-form--link`
     — that class is the two-field link dialog's layout modifier (column
     direction, and the action-row normalization in `editor-floating.css`).
     The compact width rules are keyed on `--compact`, the axis the width
     actually depends on; writing them `.ed-form--link.ed-form--compact`
     forces this form to wear the link modifier for no reason. -->
<FormShell errId={errorId} class="ed-form--compact" {onclose} onsubmit={apply} {error}>
	<!-- `onEscape` is `FormShell`'s, handed to the field row — the same handler
	     its buttons get. Rebuilding it inline here from the
	     `escapeToClose` import makes the shell own the rule for one row and this
	     file own it for the other. Escape inside the field must not also reach
	     `PanelShell`'s panel keydown, and that guarantee has one
	     implementation. -->
	{#snippet children(onEscape)}
		<TextField
			id={inputId}
			label={controlName('altLabel')}
			bind:input
			value={alt}
			placeholder={controlName('altPlaceholder')}
			attrs={PROSE_INPUT_ATTRS}
			maxlength={MAX_ALT_LENGTH}
			invalid={!!error}
			{describedBy}
			oninput={(value) => {
				alt = value;
				error = null;
			}}
			onkeydown={onEscape}
		/>
		<!-- `aria-describedby` joins the error id, so the hint and the failure are
		     read as one description rather than the hint replacing it.

		     Deliberately NO role, and the reasoning is what that buys: this is the state
		     of a field the user is already editing, not an event. A `<p>` reached
		     through `aria-describedby` on the input is announced when focus lands and
		     re-read on demand; an `aria-live` region here would re-announce the hint on
		     every keystroke as the field empties and refills. -->
		{#if altIsEmpty}
			<p id={hintId} class="ed-form-hint">{controlName('emptyAltHint')}</p>
		{/if}
	{/snippet}
	{#snippet actions(onEscape)}
		<!-- A TEXT Cancel, the same control `LinkForm` renders inside this same bubble:
		     one dismissive action in two forms must not be two different controls.
		     `onkeydown` is the load-bearing half either way; see `FormShell`. -->
		<button type="button" class={BUTTON_CLASS.outlineSm} onclick={onclose} onkeydown={onEscape}>
			{controlName('cancel')}
		</button>
		<button type="submit" class={BUTTON_CLASS.primarySm} onkeydown={onEscape}>
			<Check class="ed-ic" aria-hidden="true"></Check>
			{controlName('save')}
		</button>
	{/snippet}
</FormShell>
