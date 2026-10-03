<script lang="ts">
	import { CircleCheck, Copy } from '@lucide/svelte';
	import { COPY_MARKDOWN_LABEL } from '../constants';

	/**
	 * The readonly view page's single affordance row: copy the article as
	 * Markdown.
	 *
	 * It was 25 lines of markup inline in `Editor.svelte` with one handler as its
	 * entire behaviour — the same shape `ImageStatusRow` was extracted from, and
	 * for the same reason: nothing could mount it in isolation, so `a11y.test.ts`
	 * and `media-queries.test.ts` could only reach these classes and these
	 * attributes by mounting the whole shell.
	 *
	 * ## What stayed with the caller
	 *
	 * The copy itself. `onCopy` is the shell's because reading the document and
	 * settling the flash are its own two stores' work; the component renders the
	 * outcome it is handed and nothing else.
	 *
	 * ## The live region is a FENCE, not a `<LiveRegion>`
	 *
	 * It is `role="status"` with a CONDITIONAL body, hand-written, and that is
	 * deliberate on both counts. `LiveRegion`'s own docstring records the reason
	 * it is not universal: a region inside a `role="toolbar"`-shaped row would be
	 * announced as part of that row rather than on its own change, so this one is
	 * a SIBLING of the button. And a `role="status"` is not interchangeable with
	 * `LiveRegion`'s `aria-live`/`aria-atomic` — the semantic ROLE is what a
	 * screen reader keys its announcement cadence off, and
	 * `components/a11y.test.ts` pins the two spellings apart. Moving it to
	 * `LiveRegion` would be a one-line edit that loses both.
	 */
	let {
		/** The live confirmation, or `null`. Empty (not `&nbsp;`) when idle. */
		status = null,
		oncopy
	}: {
		status?: string | null;
		oncopy: () => void;
	} = $props();
</script>

<!-- The button's own name is the ACTION, and the row is the OUTCOME, so the two
     never fight over one string: a screen reader hears the button and then the
     confirmation, and a sighted user sees the label flip to a check for a
     moment.

     It used to be `copyStatus ? COPY_MARKDOWN_DONE : COPY_MARKDOWN_LABEL`, which
     contradicted the policy above and is the shape `ContextBubble.svelte`
     documents as a bug it fixed: the name change is announced by the focused
     button, and then AGAIN by the live region below. `COPY_MARKDOWN_DONE` also
     does not contain `COPY_MARKDOWN_LABEL`, so for the whole 1.5s flash the
     accessible name stopped containing the visible label (WCAG 2.5.3) and Voice
     Control's "click Copy article as Markdown" stopped matching. The outcome
     belongs in the region, which is what it is for. -->
<div class="ed-viewbar">
	<button
		type="button"
		class="ed-btn ed-btn--sm ed-btn--outline"
		aria-label={COPY_MARKDOWN_LABEL}
		onclick={oncopy}
	>
		{#if status}
			<CircleCheck class="ed-ic-s" aria-hidden="true"></CircleCheck>
		{:else}
			<Copy class="ed-ic-s" aria-hidden="true"></Copy>
		{/if}
		{COPY_MARKDOWN_LABEL}
	</button>
	<span class="ed-sr-only" role="status" aria-atomic="true">{status ?? ''}</span>
</div>
