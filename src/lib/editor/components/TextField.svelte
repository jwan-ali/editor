<script lang="ts">
	import { Input } from '@ja/ui';
	import type { HTMLInputAttributes } from 'svelte/elements';

	/**
	 * A text field with a hidden label, set up for what is typed into it. The attribute set is
	 * spread FIRST, so that a prop wins over it.
	 */
	let {
		/** The field's id, from the caller's `$props.id()`. */
		id,
		/** The visible-to-AT label, and the placeholder's default. */
		label,
		/**
		 * The text, ONE-WAY: `oninput` reports an edit. No `bind:value` below: it would go past
		 * what the caller does with one.
		 */
		value = '',
		/** Bound element, for the focus targets (`apply`, cancel-on-abort). */
		input = $bindable(null),
		placeholder = undefined,
		/** The shared input-attribute sets — `PLAIN_TEXT_INPUT_ATTRS` or
		 * `PROSE_INPUT_ATTRS`. A parameter rather than a guess, because they are
		 * not interchangeable and the choice is the form's. */
		attrs = {},
		inputmode = undefined,
		class: className = 'ed-in',
		/** Renders `aria-invalid` — the form owns WHEN it is invalid. */
		invalid = false,
		/** `aria-describedby`, derived from the same uid as `id`. */
		describedBy = undefined,
		/** The input's `maxlength`. */
		maxlength = undefined,
		/** Reports an edit. Not optional in spirit: a caller that ignores it gets a
		 * read-only field, which is what a one-way `value` means. */
		oninput = undefined,
		onkeydown = undefined
	}: {
		id: string;
		label: string;
		value?: string;
		input?: HTMLInputElement | null;
		placeholder?: string;
		attrs?: Omit<HTMLInputAttributes, 'size'>;
		inputmode?: HTMLInputAttributes['inputmode'];
		class?: string;
		invalid?: boolean;
		describedBy?: string | undefined;
		maxlength?: number | undefined;
		oninput?: (value: string) => void;
		onkeydown?: (e: KeyboardEvent) => void;
	} = $props();
</script>

<label class="ed-sr-only" for={id}>{label}</label>
<Input
	bind:inputElement={() => input ?? undefined, (el) => (input = el ?? null)}
	{...attrs}
	{id}
	{value}
	type="text"
	{inputmode}
	placeholder={placeholder ?? label}
	{maxlength}
	class={className}
	aria-invalid={invalid ? true : undefined}
	aria-describedby={describedBy}
	oninput={(e) => oninput?.(e.currentTarget.value)}
	{onkeydown}
/>
