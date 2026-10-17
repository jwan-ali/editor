<script lang="ts">
	import { UPLOADING_IMAGE_MESSAGE, UPLOADING_IMAGE_ROW_LABEL } from './constants';
	import { isImageUploadingRow } from './slash-command.svelte.ts';
	import { scrollItemIntoContainer } from './placement';
	import { nextFormUid } from './state/form-ids.svelte';
	import LiveRegion from './components/LiveRegion.svelte';
	import type { SlashCommandPopupState } from './slash-command.svelte.ts';
	// tokens.css only: all styling here is scoped; the editor's shared
	// chrome (editor.css) is imported by Editor.svelte, not this popup.
	import './tokens.css';

	let { state }: { state: SlashCommandPopupState } = $props();

	// Per-instance id prefix for the row descriptions. Needed because the
	// uploading row's message lives on the row itself (see the live region's
	// comment) and is only announced if it is programmatically associated — a
	// visually-present `<span>` inside a button is not part of that button's
	// accessible description. Two editors on one page can both mount this popup,
	// so the ids cannot be bare indices.
	//
	// It was a MODULE-SCOPE counter incremented at component init, which is the
	// shape `form-ids.svelte.ts` exists to end: an init-time counter drifts
	// across SSR requests, so a server render and the client's first render
	// disagree on the id. Safe here only because the popup is mounted
	// imperatively from a tiptap plugin and so never exists during SSR — a fact
	// about the CALLER, not about the mechanism, and a ported host rendering this
	// surface through a normal component tree would hit it. `nextFormUid` takes
	// the id from the module that owns the sequence, so the safety is a property
	// of the allocation rather than of where it was called.
	//
	// `nextFormUid` and not `createFormIds` for a second reason: this component
	// is mounted by `mount()` and never through a Svelte template, so there is no
	// `onMount` for `createFormIds` to hang on — see that helper's note on
	// imperative surfaces.
	const rowIdBase = nextFormUid('sc-desc');

	// The popup is a fixed-height list (max-height + overflow-y-auto); without
	// this, arrow keys can move the active item out of view on short viewports.
	// Container scroll math (not `scrollIntoView`): the latter can scroll the
	// page, which the editor never does for floating surfaces.
	// Plain `let` (not `$state`): this component already owns a `state` prop, and
	// `$state` compiles to the `$`+`state` store subscription instead of the
	// rune when a `state` binding is in scope — hence the `svelte-ignore` below,
	// which this rewrite moved onto the exact line that needs it rather than
	// leaving it to cover the whole block. The effect tracks the selection index,
	// not the binding; the menu mounts before it first runs.
	// svelte-ignore non_reactive_update
	let listEl: HTMLDivElement | undefined;
	$effect(() => {
		// The index is the tracked dependency: scroll on every selection
		// change (the query itself is what keeps the active row in view).
		// Indexed lookup (not `.is-on`): the class lags the state by a
		// frame during filtering, while the index is always current.
		const idx = state.selectedIndex;
		const active = listEl?.querySelectorAll('.sc-item')[idx] as HTMLElement | undefined;
		if (listEl && active) scrollItemIntoContainer(listEl, active);
	});

	/**
	 * What the popup's live region says, as ONE derived string.
	 *
	 * It was two `{#if}` blocks inside the region's markup, which is the shape
	 * that makes a component's "conditional BODY, always-mounted node" contract
	 * impossible to read: the two branches interleaved with the element and had
	 * to be understood as a single string. Returning the whole message keeps
	 * that property — and `LiveRegion` renders `{message}`, so the node is
	 * still mounted across every change including the empty one.
	 *
	 * `state.uploading` is deliberately absent here; see the region's comment
	 * below for why it must not reach this string.
	 */
	function slashLiveMessage(s: SlashCommandPopupState): string {
		if (s.items.length === 0) return 'No matching commands — press Esc to dismiss';
		const ai = s.announcedIndex ?? s.selectedIndex;
		return `${s.items[ai]?.title ?? ''}, ${ai + 1} of ${s.items.length}`;
	}
</script>

<!-- `onmousedown` preventDefault keeps focus in the editor so the suggestion
 stays active while the user clicks through the list. -->
<!-- menu semantics (not listbox): DOM focus stays in the editor while
     arrowing (aria-activedescendant pattern would need container focus), so
     rows are menuitems and the active item is announced via the live region.
     Options are tabindex="-1" so Tab never lands inside the popup and breaks
     the editor-owned Tab-select. -->
<!-- Live region and empty state sit OUTSIDE role="menu" (a menu may only
     contain menuitems) but inside the same wrapper so the popup chrome and
     the visually-hidden utility (.sc-pop-wrap .sc-live, see tokens.css)
     still apply. Rows key by OBJECT IDENTITY, not title: filtering returns the
     same catalog objects every keystroke (`filterCommands` sorts and maps, it
     does not clone), so identity reuses rows exactly as well — and it cannot
     throw. Keying by title made the popup a hard Svelte `each_key_duplicate`
     crash for a host whose catalog carries two rows with one label, which
     `addOptions` and `internals`' exported `slashCommands` both invite. -->
<div class="sc-pop-wrap">
	<!-- One always-mounted live region carries the keyboard selection and the
	     empty state. The empty state must NOT be its own `role="status"`
	     inside an `{#if}`: that mounts and unmounts once per keystroke of the
	     slash query, and a region that re-mounts is announced unreliably — the
	     opposite of what the empty state is for. Same pattern as the find bar's
	     `.ed-count` and the editor's load status.
	     It reads `announcedIndex` (not `selectedIndex`): hover highlights rows
	     visually without spamming announcements, and falls back to
	     `selectedIndex` for test-constructed states without the field.

	     `state.uploading` is deliberately NOT in here. The region is
	     `aria-atomic`, so the whole string is re-announced on every arrow press
	     AND on every keystroke of the query — and the upload is global to the
	     popup while the selection is not. Every arrow press deliberately SKIPS
	     the uploading row, so the pair read as "Uploading image… Divider, 1 of
	     13": the region told a screen-reader user the Divider row was uploading.
	     The upload state is already carried by the row that owns it — its
	     `aria-label` and `aria-describedby` below — so nothing is lost here. -->
	<LiveRegion srOnly={false} class="sc-live" message={slashLiveMessage(state)} />
	{#if state.items.length === 0}
		<div class="sc-pop">
			<div class="sc-empty" aria-hidden="true">No matching commands — press Esc to dismiss</div>
		</div>
	{:else}
		<div class="sc-pop" bind:this={listEl} role="menu" aria-label="Commands">
			{#each state.items as item, i (item)}
				<!-- Rows key by OBJECT IDENTITY, not title: filtering returns the same
				     catalog objects every keystroke (`filterCommands` sorts and maps, it
				     does not clone), so identity reuses rows exactly as well — and it
				     cannot throw. Keying by title made the popup a hard Svelte
				     `each_key_duplicate` crash for a host whose catalog carries two rows
				     with one label. That case is now handled at the RESOLVER
				     (`filterCommands` de-duplicates repeated objects), because a keyed
				     template can only crash on what it is handed and the resolver is the
				     one place that knows a repeated object is ONE command rather than
				     two. Two DISTINCT objects sharing a title are both kept — they are
				     two commands the host chose to offer, and identity keys them apart. -->
				<!-- `isImageUploadingRow` is the single guard, already used by every
				     keyboard path in `slash-command.svelte.ts`. Re-deriving it here
				     matched the human-facing catalog LABEL, so relabelling that
				     one command would silently drop the whole upload lock: the
				     spinner reverts, `aria-disabled` disappears, and hover lands
				     the selection on a row whose click is a no-op. -->
				{@const uploadingRow = isImageUploadingRow(state, i)}
				<!-- Hover highlights visually only (selectedIndex): the live region
				     follows announcedIndex (keyboard selection) so mouse
				     browsing never spams announcements. The uploading Image
				     row is hover-skipped like Enter/Tab skip it — otherwise
				     hover lands the selection on a dead row. -->
				<button
					type="button"
					role="menuitem"
					tabindex="-1"
					class="sc-item {i === state.selectedIndex ? 'is-on' : ''}"
					aria-disabled={uploadingRow || undefined}
					aria-label={uploadingRow ? UPLOADING_IMAGE_ROW_LABEL : undefined}
					aria-describedby={`${rowIdBase}-${i}`}
					onmouseenter={() => {
						if (!uploadingRow) state.selectedIndex = i;
					}}
					onmousedown={(e) => e.preventDefault()}
					onclick={() => {
						if (uploadingRow) return;
						state.onSelect(i);
					}}
				>
					{#if item.icon}
						<item.icon class="sc-ic {uploadingRow ? 'ed-spin' : ''}" aria-hidden="true"></item.icon>
					{/if}
					<span class="sc-txt">
						<span class="sc-title">{item.title}</span>
						<!-- The `id` is what `aria-describedby` on the button resolves.
						     The uploading message is here rather than in the popup's live
						     region precisely because the region is atomic and popup-global:
						     announcing it there told AT that whichever row the arrows were on was
						     uploading.

						     `aria-hidden` on the ordinary rows, and the reason is name-from-content.
						     `role="menuitem"` on a `<button>` takes its accessible NAME from its
						     contents, so `item.description` was ALREADY inside the name — and then
						     `aria-describedby` pointed at this same span, so every command's
						     description was spoken twice, on every row, forever.

						     The uploading row was the one that worked, and only because its
						     explicit `aria-label` (`UPLOADING_IMAGE_ROW_LABEL`) REPLACES
						     name-from-content. I.e. the single row that opts out of the mechanism is
						     the only one the mechanism was needed for. Hiding the span for every
						     other row leaves the description reachable and un-duplicated, and the
						     live region still speaks `item.title` on selection. -->
						<span
							id={`${rowIdBase}-${i}`}
							class="sc-desc"
							aria-hidden={uploadingRow ? undefined : 'true'}
							>{uploadingRow ? UPLOADING_IMAGE_MESSAGE : item.description}</span
						>
					</span>
				</button>
			{/each}
		</div>
	{/if}
</div>

<style>
	.sc-pop {
		/* The viewport gutter, read once. `--ed-viewport-margin` is the token and
		   the `8px` fallback restates `VIEWPORT_MARGIN_PX` (placement.ts) —
		   declaring it here and referencing it below keeps that ONE restatement
		   instead of four. It matters that it is here: this is a Svelte-scoped
		   stylesheet, so it sits outside both fences that police the token's
		   other uses — `placement.test.ts` reads `tokens.css` and
		   `media-queries.test.ts` reads `editor-floating.css` — and a hand-written
		   four-literal list is exactly the kind of copy that rots unwatched.
		   `placement.test.ts` reads this file too. */
		--ed-sc-gutter: var(--ed-viewport-margin, 8px);
		position: relative;
		width: 16rem;
		max-width: calc(100vw - (var(--ed-sc-gutter) * 2));
		max-width: calc(100dvw - (var(--ed-sc-gutter) * 2));
		max-height: 24rem;
		max-height: min(24rem, calc(100vh - (var(--ed-sc-gutter) * 2)));
		max-height: min(24rem, calc(100dvh - (var(--ed-sc-gutter) * 2)));
		box-shadow: var(
			--ed-shadow-pop,
			0 10px 15px -3px rgb(0 0 0 / 0.1),
			0 4px 6px -4px rgb(0 0 0 / 0.1)
		);
		padding: 0.25rem;
		/* Background, ink, border, radius, `overflow-y`, `overscroll-behavior` and
		   the entrance animation are declared ONCE in `tokens.css`, paired with
		   `.ed-panel` — this popup imports only tokens.css and cannot reuse the
		   editor.css class, so restating the seven shared declarations
		   here is duplication. `padding` and the viewport clamp stay local: they are the two that
		   genuinely differ from the panel's. */
	}
	@media (pointer: coarse) {
		.sc-item {
			min-height: 2.5rem;
			padding: 0.5rem;
		}
	}
	.sc-item {
		display: flex;
		width: 100%;
		align-items: center;
		gap: 0.625rem;
		border-radius: var(--ed-radius-md, 0.375rem);
		padding: 0.375rem 0.5rem;
		text-align: left;
		/* `font` reset FIRST: the shorthand would otherwise re-reset font-size
		   after the line below. The popup mounts on `document.body` under
		   `.sc-portal`, OUTSIDE `.tiptap-wrap`, so the wrap's
		   `:where(button) { font: inherit }` preflight
		   (`editor-chrome.css`) never reaches these rows — and `tokens.css` sets
		   no `font-family` on `.sc-pop` / `.sc-portal` either. Without this every
		   command row renders in the UA default `<button>` typeface while the rest
		   of the editor renders in the host's, which is visible as a one-typeface-
		   off popup. Same fix, same reason, as `editor-prose.css`'s
		   `.code-lang-opt`, the sibling body-portalled menu. */
		font: inherit;
		font-size: var(--ed-fs-sm);
		color: inherit;
		background: transparent;
		border: none;
		cursor: pointer;
		transition: var(--ed-transition-quick);
	}
	.sc-item.is-on {
		background: var(--ed-accent-bg, #f5f5f5);
		color: var(--ed-accent-fg, #171717);
	}
	/* The uploading row sets `aria-disabled`, not `disabled` — a menu row that
	   can still be dismissed must stay focusable, and `:disabled` would also
	   drop it out of the roving order. So the selector is the attribute, and
	   only that — a `:disabled` half would never match. */
	.sc-item[aria-disabled='true'] {
		opacity: var(--ed-disabled-opacity, 0.4);
		cursor: progress;
	}
	.sc-item:focus-visible {
		outline: var(--ed-ring-outline, 2px solid var(--ed-ring, #525252));
		outline-offset: -2px;
	}
	/* Spinner lives in tokens.css (.ed-spin, shared with the toolbar) — no
	   local duplicate. */
	/* Icon size is :global under the popup: the class sits on a lucide <svg>
	   root, which never receives this component's scope class. */
	.sc-pop :global(.sc-ic) {
		width: 1rem;
		height: 1rem;
		flex-shrink: 0;
		color: var(--ed-muted-fg);
	}
	.sc-empty {
		padding: 0.375rem 0.5rem;
		font-size: var(--ed-fs-sm);
		color: var(--ed-muted-fg, #666666);
	}
	/* (Visually-hidden live region shares tokens.css with .ed-sr-only.) */
	.sc-txt {
		min-width: 0;
		display: block;
	}
	.sc-title {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-weight: var(--ed-fw-medium);
	}
	.sc-desc {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: var(--ed-fs-xs);
		color: var(--ed-muted-fg, #666666);
	}
</style>
