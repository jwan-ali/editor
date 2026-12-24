<script lang="ts">
	import type { WithEditor } from '../actions';
	import type { ContextMenuState } from '../state/context-menu.svelte';
	import type { EditorLabels } from '../types';
	import LinkForm from './LinkForm.svelte';

	/**
	 * The ONE place the shared link form is bound to the bubble state.
	 *
	 * `LinkForm` is rendered in two places — the toolbar's `link` panel in
	 * `Editor.svelte` and the bubble's Edit form in `ContextBubble.svelte` — and
	 * each needs the same FOUR two-way `bind:` targets, which have to stay in step
	 * with `LinkForm`'s `$bindable` destructuring. One wrapper makes the list one
	 * line, and the store's `destroy()` release is then in step with it by
	 * construction. `contextLinkTextInput` is bound in BOTH callers, and a list
	 * written from the COMPONENTS rather than from the `bind:` sites misses it.
	 */
	let {
		bubble,
		withEditor,
		/**
		 * The current href for the "test before applying" link — panel variant only.
		 *
		 * REQUIRED, and not defaulted: a prop default is read once, at component
		 * init, so the panel-slot form would resolve the document's current link
		 * from a value frozen when the form mounted, while the bubble's form —
		 * which passes its own `liveHref` derived — tracked it. A required prop
		 * makes each caller name its own tracked expression, so the divergence
		 * cannot be reintroduced by forgetting an argument.
		 */
		href,
		/** Which surface this form is on; selects behaviour, not layout. See `LinkForm`. */
		variant,
		/** The form's control names (`EditorProps.labels.linkFormControls`). */
		labels,
		/** Collapse the edit form (bubble) or close the slot (panel). */
		onclose
	}: {
		bubble: ContextMenuState;
		withEditor: WithEditor;
		href: string;
		variant: 'panel' | 'bubble';
		labels?: EditorLabels;
		onclose: () => void;
	} = $props();
</script>

<!-- `LinkForm` takes no `panel` prop: the close is `onclose`, and both callers
     already hold one. -->
<LinkForm
	bind:linkUrl={bubble.contextLinkUrl}
	bind:linkInput={bubble.contextLinkInput}
	bind:linkText={bubble.contextLinkText}
	bind:linkTextInput={bubble.contextLinkTextInput}
	hasLink={bubble.contextLinkHasLink}
	{href}
	{withEditor}
	{variant}
	{labels}
	{onclose}
/>
