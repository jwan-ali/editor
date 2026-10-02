<script lang="ts">
	import { Check } from '@lucide/svelte';
	import type { Component } from 'svelte';
	import TipWrap from './TipWrap.svelte';

	/**
	 * The link preview card: the URL first, then the labeled actions.
	 *
	 * It was a `{#snippet}` inside `ContextBubble.svelte` — 60 lines in an
	 * already-830-line file — and it was extractable without inventing a single
	 * new decision, because all four things it needs were already members of the
	 * parent: `safeLiveHref`, `actions`, `isActionDisabled` and `copiedFor` for
	 * the answers, `runBubbleAction` for the one verb. What stayed behind is the
	 * parent's job alone: resolving the editor and building `actions`.
	 *
	 * Two policies travel with the markup, and both are the reason this is a
	 * component rather than a snippet someone re-derives:
	 *
	 *  - **WCAG 2.5.3, Label in Name.** The reason a button is disabled rides in
	 *    the TipWrap tip (and therefore `aria-describedby`), never in the
	 *    accessible NAME. Naming it "Unsafe link — not opened" breaks voice
	 *    control ("click Open") and leaves AT announcing a label with no visible
	 *    counterpart. The visible label stays `action.label` in both states.
	 *  - **A stable name across the copy flash.** `runBubbleAction` announces the
	 *    copy through the editor-owned polite live region, so flipping the
	 *    accessible name to "… — copied" would announce twice: the name change,
	 *    then the region. The visual confirmation is the Check icon alone.
	 */
	let {
		href,
		/** Whether `href` may be opened at all — the parent's `safeLiveHref`. */
		safe,
		actions,
		/** The parent's disabled predicate, so the button's `disabled` and the
		 * click guard cannot disagree about the same action. */
		disabled,
		/** The parent's copy-flash predicate for a given action id. */
		copied,
		onaction
	}: {
		href: string;
		safe: boolean;
		actions: readonly { id: string; label: string; danger?: boolean; icon?: Component }[];
		disabled: (id: string) => boolean;
		copied: (id: string) => boolean;
		onaction: (action: { id: string; label: string; danger?: boolean }) => void;
	} = $props();
</script>

<!-- Preview card: the URL first (the information you hover for), then labeled
     actions. The full href sits in `title` so an ellipsis-truncated URL still
     reveals itself on hover. -->
<div class="ed-linkcard">
	<div class="ed-linkcard-url">
		<!-- `href` and not the parent's `liveTargetUrl`: the card is the LINK's own
		     preview, and the two coincide here because `setMenu` seeds `linkHref`
		     from the anchor's href. They are not interchangeable in general —
		     `liveTargetUrl` falls back to `src` for an image target, and a card
		     never shows for one. -->
		{#if safe}
			<a {href} target="_blank" rel="noopener noreferrer" title={href}>{href}</a>
		{:else}
			<span title={href}>{href}</span>
		{/if}
	</div>
	<div class="ed-linkcard-actions">
		{#each actions as action (action.id)}
			<!-- PER ACTION. This used to read `isActionDisabled('open')`, which does
			     not reference `action` — so it was loop-invariant and every button on
			     the card inherited it, disabling `editLink` and `removeLink` (the
			     only in-place ways to fix or delete an unsafe link) and giving all
			     four the same tip. Same predicate as the click guard, so the
			     attribute and the guard cannot disagree. -->
			{@const actionDisabled = disabled(action.id)}
			{@const cardTip = actionDisabled ? 'Unsafe link — not opened' : action.label}
			<TipWrap tip={cardTip} disabled={actionDisabled} label={action.label}>
				<button
					type="button"
					class="ed-linkcard-act"
					class:ed-danger={action.danger}
					disabled={actionDisabled}
					aria-label={action.label}
					onclick={() => onaction(action)}
				>
					{#if action.icon}<action.icon class="ed-ic" aria-hidden="true"></action.icon>{/if}
					<span>{action.label}</span>
					{#if copied(action.id)}<Check class="ed-ic ed-copy-check" aria-hidden="true" />{/if}
				</button>
			</TipWrap>
		{/each}
	</div>
</div>
