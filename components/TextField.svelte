<script lang="ts">
	import type { HTMLInputAttributes } from 'svelte/elements';

	/**
	 * One labelled text field, and the reason it is its own component.
	 *
	 * `FormShell` covers the error row and the action row and says, in its own
	 * docstring, that the FIELD LABELS stay with each form because "the labels and
	 * the field ids belong to the form that knows what its fields are MEANT to
	 * be". That is right about the STRINGS and wrong about the SHAPE: what the
	 * three forms share is not the label text but four facts about how a field is
	 * built, and they were each re-spelled:
	 *
	 *  - a visually-hidden `<label for>`, plus
	 *  - a PRE-MOUNT `aria-label` fallback, because `createFormIds` allocates in
	 *    `onMount` and therefore returns `undefined` during SSR — so the attribute
	 *    is omitted and the field would ship with no accessible name at all. This
	 *    was written out in every text field the module had, byte-identical:
	 *    `LinkForm`'s URL and display-text fields and `ImageForm`'s alt field. A
	 *    fourth form was free to get it wrong and nothing would fail —
	 *    `Editor.ssr.test.ts` asserts no
	 *    `id="undefined"` reaches the server HTML, but nothing asserts the NAME
	 *    survives without it; and
	 *  - the `{...PLAIN_TEXT_INPUT_ATTRS} / {...PROSE_INPUT_ATTRS}` spread beside
	 *    `class="ed-in"`, which is the module's rule for a text field (see
	 *    `constants.ts`), applied or forgotten per site.
	 *
	 * So the component takes the label AS the name and derives the fallback from
	 * it, rather than taking a name and a label that can disagree. The strings
	 * stay with the caller — `label` is a prop — which is the part `FormShell`'s
	 * reasoning was actually about.
	 */
	let {
		/** The field's id, from the CALLER's `createFormIds` — the same call that
		 * produced the `errId` its `aria-describedby` names, so an id and a
		 * description cannot come from two different allocators. */
		id,
		/** The visible-to-AT label. Also the placeholder's default and the
		 * pre-mount `aria-label` fallback, which is why the fallback cannot drift
		 * from the label: there is nothing to keep in step. */
		label,
		/** Bound value. `$bindable` because two of the three callers bind it. */
		value = $bindable(''),
		/** Bound element, for the focus targets (`apply`, cancel-on-abort). */
		input = $bindable(null),
		placeholder = undefined,
		/** The shared input-attribute sets — `PLAIN_TEXT_INPUT_ATTRS` or
		 * `PROSE_INPUT_ATTRS`. A parameter rather than a guess, because they are
		 * not interchangeable and the choice is the form's. */
		attrs = {},
		type = 'text',
		inputmode = undefined,
		class: className = 'ed-in',
		/** Renders `aria-invalid` — the form owns WHEN it is invalid. */
		invalid = false,
		/** `aria-describedby`, from the same `createFormIds` as `id`. */
		describedBy = undefined,
		/** Forwarded to the `<input>`'s `maxlength`.
		 *
		 * Exists so a field with a CEILING can express it at the input rather than
		 * only in its submit handler. `ImageForm`'s alt text is the case: every
		 * INSERT path clamps it through `sanitizeImageAlt`/`MAX_ALT_LENGTH`, and the
		 * one write path that does not — a human typing into this field — could not,
		 * because the attribute had nowhere to be written. */
		maxlength = undefined,
		oninput = undefined,
		onkeydown = undefined
	}: {
		id?: string;
		label: string;
		value?: string;
		input?: HTMLInputElement | null;
		placeholder?: string;
		attrs?: HTMLInputAttributes;
		type?: HTMLInputAttributes['type'];
		inputmode?: HTMLInputAttributes['inputmode'];
		class?: string;
		invalid?: boolean;
		describedBy?: string | undefined;
		maxlength?: number | undefined;
		oninput?: (value: string) => void;
		onkeydown?: (e: KeyboardEvent) => void;
	} = $props();

	// The pre-mount fallback. `undefined` during SSR (see the docstring), so the
	// attribute is omitted and the `<label>` carries the name instead — which is
	// why the conditional is on the ID rather than on the label.
	const preMountLabel = $derived(id ? undefined : label);
</script>

<label class="ed-sr-only" for={id}>{label}</label>
<input
	bind:this={input}
	bind:value
	{id}
	aria-label={preMountLabel}
	{type}
	{inputmode}
	placeholder={placeholder ?? label}
	{maxlength}
	{...attrs}
	class={className}
	aria-invalid={invalid ? true : undefined}
	aria-describedby={describedBy}
	oninput={(e) => oninput?.(e.currentTarget.value)}
	{onkeydown}
/>
