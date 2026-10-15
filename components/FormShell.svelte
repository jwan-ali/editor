<script lang="ts">
	import type { Snippet } from 'svelte';
	import { escapeToClose } from '../panel-focus';

	/**
	 * The form skeleton both of the module's inline forms shared, written out
	 * twice.
	 *
	 * `ImageForm` and `LinkForm` are the editor's two dialogs, and between them
	 * they carried the same ten lines: a `novalidate` form with a `preventDefault`
	 * submit, a per-control `escapeToClose`, a `role="alert"` error paragraph
	 * wired to an id the invalid control points `aria-describedby` at, a
	 * `.ed-form-row` holding a cancel and a primary action, and an `ed-sr-only`
	 * label per field paired with an `aria-label` that is the pre-mount fallback
	 * for when the id does not exist yet.
	 *
	 * The divergence was already visible and the cost was already being paid:
	 * `LinkForm` has TWO inputs so it wired its own `oninput` twice to clear the
	 * error, where `ImageForm`'s one field needed it once — the first sign the
	 * shape was being copied rather than shared.
	 *
	 * ## What is deliberately NOT here
	 *
	 * The submit handler, the field labels and the action row stay with each form.
	 * The first genuinely differs — `LinkForm` may fail to apply and must keep the
	 * form open with an inline error, `ImageForm` writes one attribute and closes —
	 * and collapsing that into a prop would mean a discriminated-union return,
	 * which is a worse shape than the duplication it removed. The labels and the
	 * field ids belong to the form that knows what its fields are MEANT to be; the
	 * error id is passed in for the same reason, so `aria-describedby` on a field
	 * and the `id` on the paragraph cannot come from two `createFormIds` calls.
	 *
	 * ## The error row
	 *
	 * `role="alert"` on a paragraph that mounts WITH the message. That is the one
	 * place the module's "a live region must already exist before its text
	 * arrives" rule does not apply, and it is safe here for a reason worth
	 * keeping in this file: the message is a consequence of a press the user just
	 * made, so the announcement and the action belong to the same interaction. The
	 * rule exists for regions whose content arrives on someone else's schedule — a
	 * keystroke, a scroll frame — not for one the user just triggered.
	 *
	 * `FindPanel`'s pattern error is the SAME exception, not a counter-example: it is
	 * its own `role="alert"` paragraph, which also mounts with its message. An
	 * earlier version of this paragraph called it the counter-example that "keeps its
	 * own always-mounted region", which was never true of the code and contradicted
	 * `docs/details/editor-accessibility.md`, which lists both paragraphs among the
	 * mount-with-message cases. A reader auditing against this file would have
	 * "corrected" `FindPanel` into a permanently-mounted live region — which either
	 * announces unreliably or double-announces against the count region the error row
	 * deliberately does not share.
	 */
	let {
		/** The id of the error paragraph, from the CALLER's `createFormIds` — the
		 * same call that produced the field ids its `aria-describedby` names. */
		errId,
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
		/** The form's fields. */
		children,
		/**
		 * The form's action row — cancel, extra controls, submit.
		 *
		 * It RECEIVES the shared Escape handler rather than each button binding it
		 * again, and that is the whole reason it is a parameter: the submit button
		 * has to carry it, and the test that says so is
		 * `ContextBubble.test.ts`'s "Escape on a form button closes only the form".
		 * Escape on a control inside a bubble reaches the bubble's own keydown,
		 * whose `isTypingTarget` guard does not cover a button — so without a
		 * handler on the SUBMIT button, closing the form also closed the bubble,
		 * and a user who dismissed a dialog lost the selection bubble with it.
		 * Putting `onkeydown={closeOnEscape}` on every button is exactly the kind
		 * of load-bearing line a copied skeleton loses — the submit button is the
		 * one that matters.
		 */
		actions
	}: {
		errId: string | undefined;
		class?: string;
		onclose: () => void;
		onsubmit: () => void;
		error?: string | null;
		/**
		 * The FIELD row, handed the same Escape handler the action row gets.
		 *
		 * It is handed rather than left to each form because both field-owning
		 * forms were rebuilding it from the `escapeToClose` import — `ImageForm`
		 * inline and `LinkForm` as a local `closeOnEscape` — so the shell owned
		 * the rule for its buttons and each form owned it for its own inputs. The
		 * `stopPropagation` half is the part that matters: Escape inside a field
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
		onsubmit();
	}}
>
	{@render children(closeOnEscape)}
	{#if error}
		<p id={errId} class="ed-form-err" role="alert">{error}</p>
	{/if}
	<div class="ed-form-row">
		{@render actions(closeOnEscape)}
	</div>
</form>
