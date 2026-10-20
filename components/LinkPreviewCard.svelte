<script lang="ts">
	import { Check } from '@lucide/svelte';
	import type { ContextMenuAction } from '../editor-menus';
	import { isSafeHref } from '../link-url';
	import TipWrap from './TipWrap.svelte';

	/**
	 * The link preview card: the URL first, then the labeled actions.
	 *
	 * It was a `{#snippet}` inside `ContextBubble.svelte` — 60 lines in an
	 * already-830-line file — and it was extractable without inventing a single
	 * new decision, because everything it needs was already a member of the
	 * parent: `actions`, `isActionDisabled` and `copiedFor` for the answers,
	 * `runBubbleAction` for the one verb. (The parent's `safeLiveHref` did NOT
	 * survive the move, and `safe` below says why.) What stayed behind is the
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
		actions,
		/** The parent's disabled predicate, so the button's `disabled` and the
		 * click guard cannot disagree about the same action. */
		disabled,
		/** The parent's REASON predicate — why the action is unavailable.
		 *
		 * A prop rather than a local literal, because the bubble's ACTION ROW
		 * renders the same reason for the same action, and two sentences for one
		 * fact is how they drift. The card was the surface that had the split
		 * (name vs reason); the row had no channel for it at all, and a disabled
		 * `Open` on an unsafe href announced *"Open, unavailable"* with no
		 * explanation while the card beside it said exactly why.
		 */
		disabledReason,
		/** The parent's copy-flash predicate for a given action id. */
		copied,
		onaction
	}: {
		href: string;
		actions: readonly Pick<ContextMenuAction, 'id' | 'label' | 'danger' | 'icon'>[];
		disabled: (id: string) => boolean;
		/** The reason the action is unavailable, or `null` for a live one. */
		disabledReason: (id: string) => string | null;
		copied: (id: string) => boolean;
		/** The full action, not a narrowed copy: this callback feeds `ContextBubble`'s
		 * dispatch, and narrowing here dropped `icon` from a parameter whose only job
		 * is to hand the action back.
		 */
		onaction: (action: ContextMenuAction) => void;
	} = $props();

	/**
	 * Whether `href` may be opened — DERIVED, and that is the whole point.
	 *
	 * It was a `safe` prop beside the `href` it is a pure function of, with the
	 * parent's answer passed in: two props that must agree, where nothing checked
	 * that they did, and the disagreement is an anchor with an arbitrary scheme
	 * (`href="javascript:…"`). A caller that computed `safe` from a frame earlier
	 * than the `href` it rendered beside it renders the unsafe anchor with nothing
	 * to notice.
	 *
	 * `isSafeHref` is imported rather than passed because the module already owns
	 * exactly one answer to "may this URL be opened" — `editor-menus.ts`'s `run`
	 * and `bubble-actions.ts`'s `disabled` read the same function, so a card that
	 * asked its parent instead could be told something the dispatch does not agree
	 * with. Making the unsafe combination UNREPRESENTABLE beats agreeing harder.
	 */
	const safe = $derived(isSafeHref(href));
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
			<!-- PER ACTION, and the id is what makes it so: `disabled(action.id)` reads
			     `action`, where a bare `isActionDisabled('open')` would be
			     loop-invariant — every button on the card inheriting one predicate,
			     which disabled `editLink` and `removeLink` (the only in-place ways
			     to fix or delete an unsafe link) and gave all four the same tip.
			     `docs/details/editor-audit-lessons.md` §3 records that defect; this
			     comment is here so the expression is not "simplified" back into it.

			     Same predicate as the click guard below, so the attribute and the
			     guard cannot disagree. -->
			{@const actionDisabled = disabled(action.id)}
			{@const cardTip = disabledReason(action.id) ?? action.label}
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
