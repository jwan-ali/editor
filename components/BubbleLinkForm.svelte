<script lang="ts">
	import type { WithEditor } from '../actions';
	import type { ContextMenuState } from '../state/context-menu.svelte';
	import LinkForm from './LinkForm.svelte';

	/**
	 * The ONE place the shared link form is bound to the bubble state.
	 *
	 * `LinkForm` is rendered in two places — the toolbar's `link` panel in
	 * `Editor.svelte` and the bubble's Edit form in `ContextBubble.svelte` — and
	 * each used to write the same eight lines, including FOUR two-way `bind:`
	 * targets that have to stay in step with `LinkForm`'s `$bindable`
	 * destructuring. Only two things actually differ between them (`href`'s
	 * expression and the bubble-only `variant`/`onclose`), so the six identical
	 * lines were pure duplication with a failure mode: add a fifth bindable to
	 * `LinkForm`, wire it in one caller, and the other surface's draft is
	 * permanently stale — no type error, because every one of the four defaults
	 * to `''`/`null`.
	 *
	 * That is not hypothetical. `contextLinkTextInput` is bound in BOTH callers,
	 * and it was missing from `createContextMenuState`'s teardown list — the
	 * list was written from the components rather than from the `bind:` sites,
	 * which is the axis that hid it. One wrapper makes the list one line, and
	 * the store's `destroy()` release is then in step with it by construction.
	 */
	let {
		bubble,
		withEditor,
		/** The current href for the "test before applying" link — panel variant only. */
		href = bubble.linkHref,
		/** Which surface this form is on; selects behaviour, not layout. See `LinkForm`. */
		variant,
		/** Collapse the edit form (bubble) or close the slot (panel). */
		onclose
	}: {
		bubble: ContextMenuState;
		withEditor: WithEditor;
		href?: string;
		variant: 'panel' | 'bubble';
		onclose: () => void;
	} = $props();
</script>

<!--
	No `panel` here any more: `LinkForm` read it for exactly one thing, a
	`panel.closeMenu()` fallback behind `onclose`, and both callers already hold a
	close — so it was a pass-through riding two components for nothing.
-->
<LinkForm
	bind:linkUrl={bubble.contextLinkUrl}
	bind:linkInput={bubble.contextLinkInput}
	bind:linkText={bubble.contextLinkText}
	bind:linkTextInput={bubble.contextLinkTextInput}
	hasLink={bubble.contextLinkHasLink}
	{href}
	{withEditor}
	{variant}
	{onclose}
/>
