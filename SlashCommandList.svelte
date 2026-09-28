<script lang="ts">
	import { UPLOADING_IMAGE_MESSAGE, UPLOADING_IMAGE_ROW_LABEL } from './constants';
	import { isImageUploadingRow } from './slash-command.svelte.ts';
	import { scrollItemIntoContainer } from './placement';
	import type { SlashCommandPopupState } from './slash-command.svelte.ts';
	// tokens.css only: all styling here is scoped; the editor's shared
	// chrome (editor.css) is imported by Editor.svelte, not this popup.
	import './tokens.css';

	let { state }: { state: SlashCommandPopupState } = $props();

	// The popup is a fixed-height list (max-height + overflow-y-auto); without
	// this, arrow keys can move the active item out of view on short viewports.
	// Container scroll math (not scrollIntoView): the latter can scroll the
	// page, which the editor never does for floating surfaces.
	// Plain let (not $state): this component already owns a `state` prop, and
	// `$state` compiles to the `$`+`state` store subscription instead of the
	// rune when a `state` binding is in scope. The effect below tracks the
	// selection index, not the binding — the menu mounts before it first runs.
	// svelte-ignore non_reactive_update
	let listEl: HTMLDivElement | undefined;
	$effect(() => {
		// The index is the tracked dependency: scroll on every selection
		// change (the query itself is what keeps the active row in view).
		// Indexed lookup (not `.is-active`): the class lags the state by a
		// frame during filtering, while the index is always current.
		const idx = state.selectedIndex;
		const active = listEl?.querySelectorAll('.sc-item')[idx] as HTMLElement | undefined;
		if (listEl && active) scrollItemIntoContainer(listEl, active);
	});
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
     still apply. Rows key by title (stable across keystrokes) instead of
     object identity so filtering reuses rows instead of recreating them. -->
<div class="sc-pop-wrap">
	<!-- Always-mounted live region (find-bar pattern): DOM focus stays in the
	     editor while arrowing, so the keyboard selection is announced politely.
	     Reads announcedIndex (not selectedIndex): hover highlights rows
	     visually without spamming announcements. Falls back to selectedIndex
	     for test-constructed states without the field. -->
	<!-- One always-mounted live region carries EVERY dynamic message, including
	     the empty state. The empty state used to be its own `role="status"`
	     inside an `{#if}`, so it mounted and unmounted once per keystroke of
	     the slash query — and a region that re-mounts is announced
	     unreliably, which is the opposite of what the empty state is for. -->
	<span class="sc-live" aria-live="polite" aria-atomic="true">
		{#if state.uploading}{UPLOADING_IMAGE_MESSAGE}{/if}
		{#if state.items.length === 0}No matching commands — press Esc to dismiss{/if}
		{#if state.items.length > 0}{@const ai = state.announcedIndex ?? state.selectedIndex}{state
				.items[ai]?.title ?? ''},
			{ai + 1} of {state.items.length}{/if}
	</span>
	{#if state.items.length === 0}
		<div class="sc-pop">
			<div class="sc-empty" aria-hidden="true">No matching commands — press Esc to dismiss</div>
		</div>
	{:else}
		<div class="sc-pop" bind:this={listEl} role="menu" aria-label="Commands">
			{#each state.items as item, i (item.title)}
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
					class="sc-item {i === state.selectedIndex ? 'is-active' : ''}"
					aria-disabled={uploadingRow || undefined}
					aria-label={uploadingRow ? UPLOADING_IMAGE_ROW_LABEL : undefined}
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
						<span class="sc-desc">{uploadingRow ? UPLOADING_IMAGE_MESSAGE : item.description}</span>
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
		   `media-queries.test.ts` reads `editor-floating.css` — and the old
		   four-literal form was exactly the kind of copy that rots unwatched.
		   `placement.test.ts` now reads this file too. */
		--ed-sc-gutter: var(--ed-viewport-margin, 8px);
		position: relative;
		width: 16rem;
		max-width: calc(100vw - (var(--ed-sc-gutter) * 2));
		max-width: calc(100dvw - (var(--ed-sc-gutter) * 2));
		max-height: 24rem;
		max-height: min(24rem, calc(100vh - (var(--ed-sc-gutter) * 2)));
		max-height: min(24rem, calc(100dvh - (var(--ed-sc-gutter) * 2)));
		overflow-y: auto;
		overscroll-behavior: contain;
		border-radius: var(--ed-radius-lg, 0.5rem);
		border: 1px solid var(--ed-border, #e5e5e5);
		background: var(--ed-popover-bg, #ffffff);
		color: var(--ed-popover-fg, #0a0a0a);
		box-shadow: var(
			--ed-shadow-pop,
			0 10px 15px -3px rgb(0 0 0 / 0.1),
			0 4px 6px -4px rgb(0 0 0 / 0.1)
		);
		padding: 0.25rem;
		/* Shared entrance with panels/bubbles (@keyframes ed-pop-in lives in
		   tokens.css — this popup imports only tokens.css, not editor.css). */
		animation: ed-pop-in var(--ed-dur-pop) ease-out;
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
		font-size: 0.875rem;
		color: inherit;
		background: transparent;
		border: none;
		cursor: pointer;
		transition: var(--ed-transition-quick);
	}
	.sc-item.is-active {
		background: var(--ed-accent-bg, #f5f5f5);
		color: var(--ed-accent-fg, #171717);
	}
	/* The uploading row sets `aria-disabled`, not `disabled` — a menu row that
	   can still be dismissed must stay focusable, and `:disabled` would also
	   drop it out of the roving order. So the selector is the attribute, and
	   only that. (The `:disabled` half that used to be here never matched.) */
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
		font-size: 0.875rem;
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
		font-weight: 500;
	}
	.sc-desc {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 0.75rem;
		color: var(--ed-muted-fg, #666666);
	}
</style>
