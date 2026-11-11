<script lang="ts">
	import {
		SLASH_EMPTY_MESSAGE,
		SLASH_MENU_LABEL,
		UPLOADING_IMAGE_MESSAGE,
		UPLOADING_IMAGE_ROW_LABEL
	} from './constants';
	import { isImageUploadingRow } from './slash-command.svelte';
	import { scrollItemIntoContainer } from './placement';
	import { createTimeout } from './state/defer';
	import { createFormIds } from './state/form-ids.svelte';
	import LiveRegion from './components/LiveRegion.svelte';
	import type { SlashCommandPopupState } from './slash-command.svelte';
	// tokens.css only: all styling here is scoped; the editor's shared
	// chrome (editor.css) is imported by Editor.svelte, not this popup.
	//
	// A JS-side import, deliberately: `editor.css` used to reach the tokens
	// through a CSS-native `@import`, and the CSS pipeline INLINES that — so
	// the two could not be deduplicated and the built client carried the whole
	// token block twice, with this chunk's copy landing after chrome/prose/
	// floating. Two JS-side imports of the same file do deduplicate, so the
	// token block is emitted once and stays first.
	import './tokens.css';

	// The prop is named `popup`, NOT `state`: a prop called `state` makes
	// `$state` in this component's script parse as the legacy store subscription
	// on it (`svelte-check` rejects the file), which is what forced `listEl`
	// below to be a non-reactive `let` with a `svelte-ignore`.
	let { popup }: { popup: SlashCommandPopupState } = $props();

	// Per-instance id prefix for the row descriptions. Needed because the
	// uploading row's message lives on the row itself (see the live region's
	// comment) and is only announced if it is programmatically associated — a
	// visually-present `<span>` inside a button is not part of that button's
	// accessible description. Two editors on one page can both mount this popup,
	// so the ids cannot be bare indices.
	//
	// `createFormIds`, like every other component in the module: being mounted
	// with `mount()` instead of from a template does not remove this component's
	// lifecycle — `onMount` still runs — and the helper is what makes the ids
	// SSR/first-render safe (null until mount) rather than allocating at init.
	// `nextFormUid` stays for the surfaces that are NOT components
	// (`code-block-highlight.ts`).
	const rowIds = createFormIds('sc-desc');

	// The popup is a fixed-height list (max-height + overflow-y-auto); without
	// this, arrow keys can move the active item out of view on short viewports.
	// Container scroll math (not `scrollIntoView`): the latter can scroll the
	// page, which the editor never does for floating surfaces.
	//
	// `$state`, like `Editor.svelte`'s `bind:this` fields: the list lives in an
	// `{:else}` branch, so it mounts and unmounts WHILE THIS EFFECT IS ALIVE, and
	// a plain `let` gives the effect no way to hear either. Relying on
	// `popup.items` as a stand-in for "the node mounted" was a guess about
	// render order; the element's own reactivity says it directly, so the
	// empty→non-empty transition scrolls because `listEl` changed, not because a
	// list happened to change beside it.
	let listEl = $state<HTMLDivElement | undefined>();

	/** The row the KEYBOARD owns. `announcedIndex`, not `selectedIndex`: hover also
	 * writes the latter, so scrolling on it meant resting the pointer scrolled the
	 * list out from under the reader. Clamped for the reason `liveMessage` states. */
	const scrollIndex = $derived(
		popup.items.length === 0
			? -1
			: Math.min(popup.announcedIndex ?? popup.selectedIndex, popup.items.length - 1)
	);

	$effect(() => {
		const el = listEl;
		if (!el) return;
		// The ARRAY is read here, not only through `scrollIndex`: a filter change
		// can keep the count and reorder the rows, which moves the active row
		// without moving the number — and a `$derived` whose value is unchanged
		// re-runs no dependents, so the number alone leaves the effect asleep.
		const items = popup.items;
		const index = scrollIndex < 0 ? -1 : Math.min(scrollIndex, items.length - 1);
		if (index < 0) return;
		// Indexed lookup (not `.is-on`): the class lags the state by a frame
		// during filtering, while the index is always current.
		const active = el.querySelectorAll('.sc-item')[index] as HTMLElement | undefined;
		if (active) scrollItemIntoContainer(el, active);
	});

	/** Whether the region may say the empty sentence YET: a region that MOUNTS
	 * with its text announces nothing, and `.sc-empty` is `aria-hidden`, so a popup
	 * whose first settled result is empty used to say nothing at all. One non-empty
	 * list opens it at once, so a later transition still announces. The argument
	 * lives in docs/details/editor-accessibility.md. */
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

	/**
	 * What the popup's live region says, as ONE derived string: `LiveRegion`
	 * renders `{message}`, so the node stays mounted across every change
	 * including the empty one.
	 *
	 * `popup.uploading` is deliberately absent here; see the region's comment
	 * below for why it must not reach this string.
	 */
	const liveMessage = $derived.by(() => {
		// `emptyReady`, not the sentence directly: see its declaration.
		if (popup.items.length === 0) return emptyReady ? SLASH_EMPTY_MESSAGE : '';
		// Clamped AT THE READ, and not by `onUpdate`'s clamp: that one tests
		// `selectedIndex`, which a row's own hover writes, so a catalog that shrinks
		// under a resting pointer can leave `announcedIndex` past the end.
		const ai = Math.min(popup.announcedIndex ?? popup.selectedIndex, popup.items.length - 1);
		return `${popup.items[ai]?.title ?? ''}, ${ai + 1} of ${popup.items.length}`;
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
     still apply. -->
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

	     `popup.uploading` is deliberately NOT in here. The region is
	     `aria-atomic`, so the whole string is re-announced on every arrow press
	     AND on every keystroke of the query — and the upload is global to the
	     popup while the selection is not. Every arrow press deliberately SKIPS
	     the uploading row, so the pair read as "Uploading image… Divider, 1 of
	     13": the region told a screen-reader user the Divider row was uploading.
	     The upload state is already carried by the row that owns it — its
	     `aria-label` and `aria-describedby` below — so nothing is lost here. -->
	<LiveRegion srOnly={false} class="sc-live" message={liveMessage} />
	{#if popup.items.length === 0}
		<div class="sc-pop">
			<!-- `aria-hidden` removes the DUPLICATE, not the message: `.sc-live`
			     above is in this same wrapper and already holds this exact sentence,
			     so exposing the visible copy too would put it in the tree twice.
			     That makes the region the ONLY accessible copy — see `emptyReady`.
			     `MenuPanel`'s empty state is the mirror case — its region lives in
			     the shell, outside the panel, so the dialog keeps its own copy. -->
			<div class="sc-empty" aria-hidden="true">{SLASH_EMPTY_MESSAGE}</div>
		</div>
	{:else}
		<div class="sc-pop" bind:this={listEl} role="menu" aria-label={SLASH_MENU_LABEL}>
			<!-- Rows key by OBJECT IDENTITY, not `id`/`title`. Only one catalog
			     entry carries an `id` (`ed.image`), and `items` is host-overridable,
			     so a title-derived key collides the moment a host offers two
			     commands under one label — Svelte throws `each_key_duplicate` in
			     PRODUCTION too and unmounts the whole popup. `filterCommands` keeps
			     exactly those twins apart (two objects, two commands), so identity is
			     the only key the resolver's contract leaves room for: filtering sorts
			     and maps the catalog objects without cloning them, so a keystroke
			     returns the same identities and rows are reused.

			     A repeated OBJECT is collapsed at the RESOLVER, because a keyed
			     template can only crash on what it is handed and the resolver is the
			     one place that knows a repeated object is ONE command rather than
			     two. That pairing is fenced by `slash-command.test.ts` ("collapses a
			     repeated OBJECT" / "keeps two DISTINCT objects sharing a title"), so
			     the key here and the dedupe there have to move together. See
			     docs/details/editor-slash-commands.md §The filter. -->
			{#each popup.items as item, i (item)}
				<!-- `isImageUploadingRow` is the single guard, already used by every
				     keyboard path in `slash-command.svelte.ts`. Re-deriving it here
				     matched the human-facing catalog LABEL, so relabelling that
				     one command would silently drop the whole upload lock: the
				     spinner reverts, `aria-disabled` disappears, and hover lands
				     the selection on a row whose click is a no-op. -->
				{@const uploadingRow = isImageUploadingRow(popup, i)}
				<!-- ONE id per row, read by the attribute and the span both: the two
				     are the same value, and spelling the expression twice made that a
				     promise the two call sites have to keep. -->
				{@const rowId = rowIds.id(String(i))}
				<!-- Hover highlights visually only (selectedIndex): the live region
				     and the scroll effect follow announcedIndex (keyboard selection)
				     so mouse browsing never spams announcements. The uploading Image
				     row is hover-skipped like Enter/Tab skip it — otherwise
				     hover lands the selection on a dead row. -->
				<button
					type="button"
					role="menuitem"
					tabindex="-1"
					class="sc-item"
					class:is-on={i === popup.selectedIndex}
					aria-disabled={uploadingRow || undefined}
					aria-label={uploadingRow ? UPLOADING_IMAGE_ROW_LABEL : item.title}
					aria-describedby={rowId}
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
					{/if}
					<span class="sc-txt">
						<span class="sc-title">{item.title}</span>
						<!-- ONE described-by target per row, and a name that never contains it.
						     `role="menuitem"` on a `<button>` takes its accessible name from its
						     contents, so `item.description` sat inside every row's name while
						     `aria-describedby` pointed at this same span: the description was spoken
						     twice. The fix is the PAIRING, not hiding the span. Every row names itself
						     with `aria-label={item.title}`, which REPLACES name-from-content, so the
						     description is announced once, as the description. Hiding the span instead
						     took the description out of the accessible tree altogether — no name, no
						     description — and left the title as the only thing a screen-reader user
						     ever heard.
						     The uploading row is the same shape with a different name and message:
						     that state belongs to the row that owns it, not to the popup's atomic,
						     popup-global live region, which announced it against whichever row the
						     arrows were on (see that region's comment). -->
						<span id={rowId} class="sc-desc"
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
		position: relative;
		width: var(--ed-pop-w, 16rem);
		/* The viewport clamp is TWO declarations, one per axis, and each reads
		   a token rather than composing one: `.sc-pop` is one of the four
		   `tokens.css` roots, so `--ed-clamp` and `--ed-vh` are declared on
		   this very element. Each holds `100vw`/`100vh` unconditionally and is
		   redefined to `100dvw`/`100dvh` inside an `@supports` block, which is
		   the only mechanism that works — see the long note on `--ed-clamp` in
		   docs/details/editor-styling.md.

		   The fallbacks restate the token values so a host that loads this
		   component without `tokens.css` still gets both clamps —
		   `placement.test.ts` fences every such fallback against what
		   `tokens.css` declares. The HEIGHT axis's fallback is the one that is
		   easy to omit, and it is the one that hurts: `max-height` is a `max-`
		   property, so an invalid value at computed-value time hands it back its
		   initial (`none`) — a ~45-row list rendering at full height, off-screen,
		   with the width clamp still in force. */
		max-width: var(--ed-clamp, calc(100vw - (var(--ed-viewport-margin, 8px) * 2)));
		max-height: min(
			var(--ed-pop-max-h, 24rem),
			calc(var(--ed-vh, 100vh) - (var(--ed-viewport-margin, 8px) * 2))
		);
		box-shadow: var(
			--ed-shadow-pop,
			0 10px 15px -3px rgb(0 0 0 / 0.1),
			0 4px 6px -4px rgb(0 0 0 / 0.1)
		);
		padding: var(--ed-pad-2xs);
		/* Background, ink, border, radius, `overflow-y`, `overscroll-behavior` and
		   the entrance animation are declared ONCE in `tokens.css`, paired with
		   `.ed-panel` — this popup imports only tokens.css and cannot reuse the
		   editor.css class, so restating the seven shared declarations
		   here is duplication. `padding` stays local: it is the one that
		   genuinely differs from the panel's. */
	}
	.sc-item {
		display: flex;
		width: 100%;
		align-items: center;
		/* The GAP axis, not the padding axis: `--ed-gap-lg` is the top of the
		   gap scale, and the padding scale's `--ed-pad-md` (0.625rem) is a
		   different number for a different axis. A re-skin that moves either
		   axis leaves a cross-axis read behind. */
		gap: var(--ed-gap-lg, 0.5rem);
		border-radius: var(--ed-radius-md, 0.375rem);
		padding: var(--ed-pad-xs) var(--ed-pad-sm);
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
		/* No literal fallbacks on these: both are THEME-BRANCHED (`tokens.css`
		   declares a light and a dark value), and `tokens.css` is imported by this
		   component and declares them on `.sc-portal`, which is the only context
		   these rules can match — so a fallback only ever applies where it is
		   wrong. See the rule in `editor-chrome.css`. */
		background: var(--ed-accent-bg);
		color: var(--ed-accent-fg);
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
		outline: var(--ed-ring-outline);
		outline-offset: var(--ed-ring-inset, -2px);
	}
	/* Coarse pointers, and BELOW the base rule on purpose: a media query adds
	   no specificity, so a block placed above the base rule it overrides is
	   INERT — the later rule wins outright. Every touch user would get the
	   desktop row padding, which is the one thing the block exists to change.

	   It is placed after the base rule and its `:is-on`/`:focus-visible`/
	   `aria-disabled` siblings for the same reason `editor-floating.css` puts
	   the `.code-lang-opt` coarse arm after its base: this file's own "bare class
	   wins ties by order" ladder only works if the override is last. `min-height`
	   reads the shared touch target so it stays one number with the rest of the
	   module's controls. */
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
	/* The shared icon box, not a literal: `.sc-pop` is a `tokens.css` root, so
	   `--ed-icon` resolves here even though this sheet is scoped and the class
	   sits on a lucide `<svg>` root (which never receives the scope class —
	   hence `:global`). The BREADTH is the subject: `.sc-ic` is the class this
	   template puts on every row's icon, including a host catalog item's, and a
	   popup whose rows rendered at two icon sizes is the defect this prevents. */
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
	/* FORCED COLORS, and HERE rather than in the module's block in
	   `editor-floating.css`.

	   **An unscoped sheet cannot outrank a scoped one, and the difference is
	   exactly one class.** Svelte compiles `.sc-item:focus-visible` to
	   `.sc-item.svelte-<hash>:focus-visible` — (0,3,0) against the module
	   block's (0,2,0) — so the module's `outline: 2px solid Highlight` was
	   outranked by this file's own `--ed-ring-outline` rule and never applied:
	   the slash rows kept a CanvasText inset ring under Windows HCM, on the one
	   subject the module's block calls "the one whose fallback path is least
	   predictable".

	   So the arm lives BESIDE the rules it amends, in the same scoped sheet, and
	   AFTER them: a media query adds no specificity, so a block placed above
	   the base rule it overrides is INERT — the later rule wins outright. That
	   is the same reason the `(pointer: coarse)` arm above is placed where it
	   is, and the same shape `editor-floating.css` uses for `.code-lang-opt`
	   (the other portalled family, which is NOT scoped and therefore does
	   belong in the module block).

	   The module's `media-queries.test.ts` reads this sheet too, so the fence
	   over the popup's forced-colors coverage is not lost by the move. */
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
			outline-offset: var(--ed-ring-outset, 1px);
		}
		/* Focus, moved onto `Highlight` — the system colour HCM designs focus
		   indication around. */
		.sc-item:focus-visible {
			outline: 2px solid Highlight;
			outline-offset: var(--ed-ring-outset, 1px);
		}
		/* The selected row. `background` and `color` are both forced to system
		   values, so the row the arrows are on would be pixel-identical to every
		   unselected row while the screen reader still said "current". */
		.sc-item.is-on {
			outline: 2px solid Highlight;
			outline-offset: var(--ed-ring-outset, 1px);
		}
	}
</style>
