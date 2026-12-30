<script lang="ts">
	import { Input } from '@ja/ui';
	import type { HTMLInputAttributes } from 'svelte/elements';

	/**
	 * One labelled text field, and the reason it is its own component.
	 *
	 * `FormShell` covers the error row and the action row and says, in its own
	 * docstring, that the FIELD LABELS stay with each form because "the labels and
	 * the field ids belong to the form that knows what its fields are MEANT to
	 * be". That is right about the STRINGS and wrong about the SHAPE: what the
	 * forms share is not the label text but four facts about how a field is
	 * built, and they were each re-spelled:
	 *
	 *  - a visually-hidden `<label for>`, plus
	 *  - the `{...PLAIN_TEXT_INPUT_ATTRS} / {...PROSE_INPUT_ATTRS}` spread beside
	 *    `class="ed-in"`, which is the module's rule for a text field (see
	 *    `constants.ts`), applied or forgotten per site — spread FIRST, so an
	 *    `inputmode` added to those sets cannot out-rank the caller's prop.
	 *
	 * So the component takes the label AS the name and derives the fallback from
	 * it, rather than taking a name and a label that can disagree. The strings
	 * stay with the caller — `label` is a prop — which is the part `FormShell`'s
	 * reasoning was actually about.
	 */
	let {
		/** The field's id, from the caller's `$props.id()`. */
		id,
		/** The visible-to-AT label, and the placeholder's default. */
		label,
		/** The field's text. ONE-WAY: the caller owns the value and `oninput` is the
		 * ONLY channel that reports an edit.
		 *
		 * Do not add `bind:value` to the input below. It writes this prop straight
		 * from the DOM, so the field keeps a string the caller never accepted
		 * whenever the caller's `oninput` does more than assign — the find bar's
		 * replace field goes through `setReplaceTerm`, which is latch-guarded and
		 * pushes the term into the extension, and a binding beside it bypasses both. */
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
		/** Forwarded to the `<input>`'s `maxlength`.
		 *
		 * Exists so a field with a CEILING can express it at the input rather than
		 * only in its submit handler. `ImageForm`'s alt text is the case: every
		 * INSERT path clamps it through `sanitizeImageAlt`/`MAX_ALT_LENGTH`, and the
		 * one write path that does not — a human typing into this field — could not,
		 * because the attribute had nowhere to be written. */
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
