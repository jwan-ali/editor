<script lang="ts">
	import { Button } from '@ja/ui';
	import type { Snippet } from 'svelte';
	import { on } from 'svelte/events';
	import { BUTTON_PROPS } from '../constants';
	import { escapeToClose } from '../panel-focus';

	/**
	 * The skeleton of the module's two inline forms: the fields, the error paragraphs and the action
	 * row, which starts with Cancel. Escape on any control closes the form.
	 *
	 * An error paragraph mounts WITH its message: the always-mounted rule is about text on someone
	 * ELSE's schedule. See docs/details/editor-announcements.md.
	 */
	let {
		errId,
		actionErrId,
		class: className = '',
		cancelLabel,
		onclose,
		onsubmit,
		error = null,
		actionError = null,
		children,
		actions
	}: {
		/** From the CALLER's `$props.id()`, the call that made the ids its fields point here with. */
		errId: string;
		actionErrId?: string;
		/** The layout modifier: `ed-form--link` or `ed-form--compact`. */
		class?: string;
		cancelLabel: string;
		/** Escape and Cancel. A FAILED submit keeps the form open instead. */
		onclose: () => void;
		onsubmit: () => void;
		/** About the field, which points at it with `aria-describedby`. */
		error?: string | null;
		/**
		 * About the ACTION, and attached to no field: a failed write announced as an invalid value
		 * would tell the user that the URL needs fixing.
		 */
		actionError?: string | null;
		children: Snippet;
		/** What follows Cancel: extra controls, then submit. */
		actions: Snippet;
	} = $props();

	/** On the form, so that no control can miss it: Escape that got past would also close the bubble
	 * or the panel around the form. An attachment, because Svelte's a11y rule takes no `onkeydown`
	 * on a `<form>`. */
	const closeOnEscape = (form: HTMLFormElement) =>
		on(form, 'keydown', escapeToClose(() => onclose()));
</script>

<form
	novalidate
	class="ed-form {className}"
	{@attach closeOnEscape}
	onsubmit={(e) => {
		e.preventDefault();
		// The editor sits inside the host's own `<form>`, whose submit handler must not run for
		// this one. See docs/details/editor-shell-lifecycle.md §"The form boundary".
		e.stopPropagation();
		onsubmit();
	}}
>
	{@render children()}
	{#if error}
		<p id={errId} class="ed-form-err" role="alert">{error}</p>
	{/if}
	{#if actionError}
		<p id={actionErrId} class="ed-form-err" role="alert">{actionError}</p>
	{/if}
	<div class="ed-form-row">
		<!-- In every form: a floating surface needs one dismissal that can be SEEN. -->
		<Button {...BUTTON_PROPS.secondary} type="button" onclick={onclose}>{cancelLabel}</Button>
		{@render actions()}
	</div>
</form>
