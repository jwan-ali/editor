<script lang="ts">
	import { isImageUploadingRow } from '../slash-command.svelte';
	import { scrollItemIntoContainer } from '../placement';
	import { createTimeout } from '../state/defer';
	import LiveRegion from './LiveRegion.svelte';
	import type { SlashCommandPopupState } from '../slash-command.svelte';
	// The tokens only; the rest is scoped here. Imported from JS, as in `Editor.svelte`, so that
	// the bundler emits them once.
	import '../tokens.css';
	import { useLabels } from '../labels-context';

	// Not named `state`: `$state` would then read as a store subscription.
	let { popup }: { popup: SlashCommandPopupState } = $props();
	const { messages } = useLabels();

	const uid = $props.id();

	// The list scrolls to the keyboard's row, by its own `scrollTop` and never the page's.
	// `$state`, because the element comes and goes while the effect lives.
	let listEl = $state<HTMLDivElement | undefined>();

	/** The KEYBOARD's row: following a hover would scroll the list away under the pointer. */
	const scrollIndex = $derived(
		popup.items.length === 0
			? -1
			: Math.min(popup.announcedIndex ?? popup.selectedIndex, popup.items.length - 1)
	);

	$effect(() => {
		const el = listEl;
		if (!el) return;
		// The array too: a filter can reorder the rows and leave the number the same.
		const items = popup.items;
		const index = scrollIndex < 0 ? -1 : Math.min(scrollIndex, items.length - 1);
		if (index < 0) return;
		// Indexed lookup (not `.is-on`): the class lags the state by a frame
		// during filtering, while the index is always current.
		const active = el.querySelectorAll('.sc-item')[index] as HTMLElement | undefined;
		if (active) scrollItemIntoContainer(el, active);
	});

	/**
	 * A region that mounts with its text announces nothing, so the empty sentence waits for the
	 * next frame. See docs/details/editor-accessibility.md.
	 */
	let emptyReady = $state(false);
	const emptyDelay = createTimeout();
	$effect(() => {
		if (popup.items.length > 0) {
			emptyDelay.clear();
			emptyReady = true;
			return;
		}
		emptyDelay.set(() => (emptyReady = true), 0);
		return () => emptyDelay.clear();
	});

	/** What the live region says. Not the upload: see the region below. */
	const liveMessage = $derived.by(() => {
		// `emptyReady`, not the sentence directly: see its declaration.
		if (popup.items.length === 0) return emptyReady ? messages.slashEmpty : '';
		// Clamped here, because the list can shrink while a resting pointer holds `selectedIndex`.
		const ai = Math.min(popup.announcedIndex ?? popup.selectedIndex, popup.items.length - 1);
		return messages.slashPosition(popup.items[ai]?.title ?? '', ai + 1, popup.items.length);
	});
</script>

<!-- `onmousedown` preventDefault keeps focus in the editor so the suggestion
     stays active while the user clicks through the list. -->
<!-- A menu whose focus stays in the editor: the rows are never in the tab order, and the live region
     announces the current one. -->
<!-- Outside the menu, which may only contain its items, and inside the wrapper that hides them. -->
<div class="sc-pop-wrap">
	<!-- One region for the current row and for the empty state, always mounted. Without the upload:
	     the region is read out as a whole, so every arrow press would call the CURRENT row uploading.
	     The Image row says that itself. -->
	<LiveRegion srOnly={false} class="sc-live" message={liveMessage} />
	{#if popup.items.length === 0}
		<div class="sc-pop">
			<!-- Hidden, because the region above says the same. -->
			<div class="sc-empty" aria-hidden="true">{messages.slashEmpty}</div>
		</div>
	{:else}
		<div class="sc-pop" bind:this={listEl} role="menu" aria-label={messages.slashMenu}>
			<!-- Keyed by the object: a host may give two commands the same title, and Svelte throws
			     on a repeated key. `filterCommands` removes a repeated OBJECT. See
			     docs/details/editor-slash-commands.md §The filter. -->
			{#each popup.items as item, i (item)}
				{const uploadingRow = $derived(isImageUploadingRow(popup, i))}
				{const rowId = $derived(`sc-desc-${uid}-${i}`)}
				{const description = $derived(uploadingRow ? messages.uploadingImage : item.description)}
				<!-- A hover only highlights, and skips the row that is uploading as the arrows do. -->
				<button
					type="button"
					role="menuitem"
					tabindex="-1"
					class={['sc-item', i === popup.selectedIndex && 'is-on']}
					aria-disabled={uploadingRow || undefined}
					aria-label={uploadingRow ? messages.slashUploadingRow : item.title}
					aria-describedby={description ? rowId : undefined}
					onmouseenter={() => {
						if (!uploadingRow) popup.selectedIndex = i;
					}}
					onmousedown={(e) => e.preventDefault()}
					onclick={() => {
						if (uploadingRow) return;
						popup.onSelect(i);
					}}
				>
					{#if item.icon}
						<item.icon class="sc-ic {uploadingRow ? 'ed-spin' : ''}" aria-hidden="true"></item.icon>
					{:else}
						<!-- Holds the icon's place, so every title lines up. -->
						<span class="sc-ic" aria-hidden="true"></span>
					{/if}
					<span class="sc-txt">
						<span class="sc-title">{item.title}</span>
						<!-- The title is the name and this the description, so each is read once.
						     Hence the row's `aria-label`: a button would otherwise take its whole
						     content as its name. -->
						{#if description}
							<span id={rowId} class="sc-desc">{description}</span>
						{/if}
					</span>
				</button>
			{/each}
		</div>
	{/if}
</div>

<style>
	.sc-pop {
		position: relative;
		width: var(--ed-pop-w, 16rem);
		/*
		 * The fallbacks are for a host without `tokens.css`; `placement.dom.test.ts` keeps them in
		 * step with it. Without the one on the height the list would run off the screen. See
		 * `--ed-clamp` in docs/details/editor-styling.md.
		 */
		max-width: var(--ed-clamp, calc(100vw - (var(--ed-viewport-margin, 8px) * 2)));
		max-height: min(
			var(--ed-pop-max-h, 24rem),
			calc(var(--ed-vh, 100vh) - (var(--ed-viewport-margin, 8px) * 2))
		);
		box-shadow: var(--ed-shadow-pop);
		padding: var(--ed-pad-2xs);
		/* The surface itself, shared with `.ed-panel`, is in `tokens.css`. */
	}
	.sc-item {
		/* The row's layout and button reset are shared with `.code-lang-opt` in
		   `tokens.css`; what stays here is this popup's own scale. */
		border-radius: var(--ed-radius-md);
		padding: var(--ed-pad-xs) var(--ed-pad-sm);
		font-size: var(--ed-fs-sm);
	}
	.sc-item.is-on {
		/* No fallbacks: these differ between light and dark, and the tokens are always here. */
		background: var(--ed-accent-bg);
		color: var(--ed-accent-fg);
		box-shadow: inset 0 0 0 1px var(--ed-ctl-border);
	}
	/* `aria-disabled` and not `disabled`, so that the row keeps its place among the others. */
	.sc-item[aria-disabled='true'] {
		opacity: var(--ed-disabled-opacity);
		cursor: progress;
	}
	.sc-item:focus-visible {
		outline: var(--ed-ring-outline);
		outline-offset: var(--ed-ring-inset);
	}
	/* After the rules it changes: a media query adds no specificity. */
	@media (pointer: coarse) {
		.sc-item {
			min-height: var(--ed-target-touch);
			padding: var(--ed-pad-sm);
		}
	}
	/* Spinner lives in tokens.css (.ed-spin, shared with the toolbar) — no
	   local duplicate. */
	/* Icon size is :global under the popup: the class sits on a lucide <svg>
	   root, which never receives this component's scope class. */
	/*
	 * The shared icon size, also for a host's icons. `:global`, because an icon's `<svg>` never
	 * gets the scope class.
	 */
	.sc-pop :global(.sc-ic) {
		width: var(--ed-icon, 0.875rem);
		height: var(--ed-icon, 0.875rem);
		flex-shrink: 0;
		color: var(--ed-muted-fg);
	}
	.sc-empty {
		padding: var(--ed-pad-xs) var(--ed-pad-sm);
		font-size: var(--ed-fs-sm);
		color: var(--ed-muted-fg);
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
		color: var(--ed-muted-fg);
	}
	/*
	 * Forced colours, here and not in `editor-floating.css`: a scoped rule has one class more, so
	 * the shared sheet would lose. After the rules it changes.
	 */
	@media (forced-colors: active) {
		/* The surface flatten, matching the module's `.ed-panel` / `.ed-bubble`
		   arm: a popover's shadow and border contrast do not survive. */
		.sc-pop {
			box-shadow: none;
			border: 1px solid CanvasText;
			animation: none;
		}
		/* Hover, which the module expresses as a background+color pair — and
		   BOTH are forced under HCM, so a pointer user got no feedback at all. */
		.sc-item:hover {
			outline: 1px solid Highlight;
			outline-offset: var(--ed-ring-outset);
		}
		/* Focus, moved onto `Highlight` — the system colour HCM designs focus
		   indication around. */
		.sc-item:focus-visible {
			outline: 2px solid Highlight;
			outline-offset: var(--ed-ring-outset);
		}
		/* Without this the current row would look like all the others. */
		.sc-item.is-on {
			outline: 2px solid Highlight;
			outline-offset: var(--ed-ring-outset);
		}
	}
</style>
