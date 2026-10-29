<script lang="ts">
	import type { Snippet } from 'svelte';
	import { escapeToClose } from '../panel-focus';

	/**
	 * The form skeleton both of the module's inline forms share: a `novalidate`
	 * form, a `role="alert"` error paragraph mounted with its message, and two
	 * snippets (fields, action row) that each RECEIVE the shared Escape handler.
	 *
	 * The submit handler, the labels and the action row's contents stay with each
	 * form; `errId` comes from the caller's `createFormIds`, so `aria-describedby`
	 * and the paragraph's `id` cannot come from two calls.
	 *
	 * The error paragraph mounts WITH its message — the always-mounted rule is
	 * about text on someone ELSE's schedule. See docs/details/editor-accessibility.md.
	 */
	let {
		/** The id of the error paragraph, from the CALLER's `createFormIds` — the
		 * same call that produced the field ids its `aria-describedby` names. */
		errId,
		/** The id of the SECOND error paragraph, for an error that belongs to no
		 * field — a failed ACTION rather than an invalid value. Optional, and
		 * absent when the caller has no such error. */
		actionErrId,
		/** Extra classes: the layouts differ (`.ed-form--link` is the two-field
		 * dialog's column modifier, `--compact` the single-field one). */
		class: className = '',
		/** Escape, and the cancel button. Closes the form — distinct from a FAILED
		 * submit, which keeps the form open and focuses the field to fix. */
		onclose,
		/** Submit handler, called from the form's own `onsubmit`. */
		onsubmit,
		/** The inline error message, or null. Mounts and unmounts with it. */
		error = null,
		/** An error about the ACTION rather than the field, or null. It gets its
		 * own paragraph beside the action row and is attached to no field, so a
		 * failed action is never announced as an invalid value. */
		actionError = null,
		/** The form's fields. */
		children,
		/**
		 * The form's action row — cancel, extra controls, submit.
		 *
		 * It RECEIVES the shared Escape handler rather than each button binding it
		 * again, and that is the whole reason it is a parameter: the submit button
		 * has to carry it. Escape on a control inside a bubble reaches the bubble's
		 * own keydown, whose `isTypingTarget` guard does not cover a button — so
		 * without a handler on the SUBMIT button, closing the form also closed the
		 * bubble, and a user who dismissed a dialog lost the selection bubble with
		 * it. Putting `onkeydown={closeOnEscape}` on every button is exactly the
		 * kind of load-bearing line a copied skeleton loses — the submit button is
		 * the one that matters.
		 */
		actions
	}: {
		errId: string | undefined;
		/** The id of the action-error paragraph, from the caller's `createFormIds`. */
		actionErrId?: string | undefined;
		class?: string;
		onclose: () => void;
		onsubmit: () => void;
		error?: string | null;
		/**
		 * An error about the ACTION rather than the field, or null.
		 *
		 * Its own channel, because the field error is the URL's: `aria-invalid`
		 * and `aria-describedby` point at THAT one, and a failed action
		 * announced through it told the user the URL was what needed fixing.
		 */
		actionError?: string | null;
		/**
		 * The FIELD row, handed the same Escape handler the action row gets.
		 *
		 * It is handed rather than left to each form because both field-owning
		 * forms were rebuilding it from the `escapeToClose` import, so the shell
		 * owned the rule for its buttons and each form owned it for its own inputs.
		 * The `stopPropagation` half is the part that matters: Escape inside a field
		 * must not ALSO reach `PanelShell`'s panel keydown and close the whole
		 * panel behind the form, and a handler built at the call site is a place
		 * that can quietly lose it.
		 *
		 * `Snippet<[onEscape]>` rather than plain `Snippet`, so the parameter is
		 * required by the type — a form that ignored it still works, but cannot
		 * do so without the signature saying there is something to bind.
		 */
		children: Snippet<[onEscape: (e: KeyboardEvent) => void]>;
		actions: Snippet<[onEscape: (e: KeyboardEvent) => void]>;
	} = $props();

	// Per-control rather than one handler on the `<form>`: Svelte's a11y rule
	// rejects a keydown listener on a non-interactive element, and keydown
	// bubbles anyway — so the observable behaviour is identical either way. The
	// thunk form reads `onclose` at press time, so a parent that swaps the
	// callback is honoured.
	//
	// ONE handler for both rows, so no identity shim is needed:
	// `{@render children(closeOnEscape)}` and `{@render actions(closeOnEscape)}`
	// hand the same function to both.
	const closeOnEscape = escapeToClose(() => onclose());
</script>

<form
	novalidate
	class="ed-form {className}"
	onsubmit={(e) => {
		e.preventDefault();
		// …and the event must not LEAVE this element. The form lives inside the
		// host's own `<form>` (WebLARS wraps the editor in one), so a nested
		// form's submit bubbles into the host's handler: `use:enhance`'s fires
		// with an inner submitter and `new FormData(hostForm, submitter)` throws,
		// and a hand-written handler would run the host's save on a dialog
		// press. The module's own boundary, stated once here and once in
		// `TableGrid.svelte`; see docs/details/editor-shell.md §"The form
		// boundary".
		e.stopPropagation();
		onsubmit();
	}}
>
	{@render children(closeOnEscape)}
	{#if error}
		<p id={errId} class="ed-form-err" role="alert">{error}</p>
	{/if}
	<!-- The ACTION error, beside the action row it belongs to. It is a separate
	     paragraph and a separate channel: the field error is the URL's, and
	     `aria-describedby`/`aria-invalid` point at THAT one. A failed action
	     announced as an invalid field told the user the URL was wrong when
	     nothing about the URL was. -->
	{#if actionError}
		<p id={actionErrId} class="ed-form-err" role="alert">{actionError}</p>
	{/if}
	<div class="ed-form-row">
		{@render actions(closeOnEscape)}
	</div>
</form>
