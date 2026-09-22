<script lang="ts">
	import type { Editor } from '@tiptap/core';
	import { Highlighter, Palette } from '@lucide/svelte';
	import { onDestroy, type Component } from 'svelte';
	import type { ContextMenuStore } from '../state/context-menu.svelte';
	import type { PanelState } from '../state/panel.svelte';
	import { editorMenus, resolveMenuActions, type EditorMenusConfig } from '../editor-menus';
	import { isSafeHref } from '../link-url';
	import { roveFocus } from '../roving';
	import {
		BUBBLE_GAP_PX,
		COPY_FLASH_MS,
		VIEWPORT_MARGIN_PX,
		clampLeft,
		getViewport
	} from '../placement';
	import LinkForm from './LinkForm.svelte';
	import TipWrap from './TipWrap.svelte';
	import { mergeOrSplitEnabled } from '../table-handles';

	let {
		bubble,
		panel,
		readonly,
		withEditor,
		getEditor,
		menus = editorMenus
	}: {
		/** The selection/link/image bubble store. */
		bubble: ContextMenuStore;
		panel: PanelState;
		readonly: boolean;
		/** Returns whether an editor was ready (mirrors `actions.withEditor`). */
		withEditor: (fn: (editor: Editor) => void) => boolean;
		/** Editor accessor for the in-table check (keyboard table section). */
		getEditor: () => Editor | null;
		menus?: EditorMenusConfig;
	} = $props();

	/** Gap between the bubble and its anchor, both above and below.
	 * Single home: placement.ts. */

	// Derived at component scope (not {@const} in the {#if}) so the
	// top-level snippets below can read them; $derived caches per change.
	const actions = $derived(
		bubble.contextMenu ? resolveMenuActions(bubble.contextMenu.type, readonly, menus) : []
	);
	const isLink = $derived(bubble.contextMenu?.type === 'link');

	// Viewport clamping for the centered bubble: the template anchors it at
	// the midpoint and centers via translate(-50%), so an edge anchor would
	// push half the bubble off-screen. Panels solve this by measuring in
	// positionPanel; the bubble measures its own width after render and
	// clamps the center through the same clampLeft primitive. A
	// ResizeObserver keeps the width current across content swaps the
	// width-affecting inputs don't track (e.g. the keyboard table section
	// appearing when the caret moves into a table); the manual voids cover
	// jsdom/no-RO. Unmeasured (first frame, jsdom) falls back to the raw
	// anchor. The viewport width is reactive state (not a getViewport()
	// read): a resize with the bubble open must re-clamp, and a derived
	// value cannot track a plain function call.
	let bubbleW = $state(0);
	let bubbleH = $state(0);
	let viewportW = $state(getViewport().width);
	let viewportH = $state(getViewport().height);
	// Measurement reads (offsetWidth/Height force layout) are coalesced to
	// one rAF per burst: content swaps (card ↔ form ↔ action row) and the
	// ResizeObserver can otherwise fire several synchronous reads per frame.
	// Same trailing-frame idiom as doc-listeners' scroll/resize coalescing.
	let measureRaf: ReturnType<typeof requestAnimationFrame> | undefined;
	function scheduleMeasure(el: HTMLDivElement) {
		if (measureRaf !== undefined) return;
		measureRaf = requestAnimationFrame(() => {
			measureRaf = undefined;
			if (bubble.contextMenuEl === el) {
				bubbleW = el.offsetWidth;
				bubbleH = el.offsetHeight;
			}
		});
	}
	$effect(() => {
		void actions.length;
		void isLink;
		void bubble.contextLinkOpen;
		const el = bubble.contextMenuEl;
		// Sync on open (one read — first paint must clamp correctly), rAF
		// for the resize bursts after it.
		if (el) {
			bubbleW = el.offsetWidth;
			bubbleH = el.offsetHeight;
		}
		if (!el || typeof ResizeObserver === 'undefined') return;
		const ro = new ResizeObserver(() => {
			if (bubble.contextMenuEl === el) scheduleMeasure(el);
		});
		ro.observe(el);
		return () => {
			ro.disconnect();
			if (measureRaf !== undefined) {
				cancelAnimationFrame(measureRaf);
				measureRaf = undefined;
			}
		};
	});
	// iOS keyboards resize visualViewport without a window.resize: re-clamp
	// X and re-evaluate the flip (the keyboard can cover a below-flipped
	// bubble).
	$effect(() => {
		const vv = typeof window !== 'undefined' ? window.visualViewport : null;
		if (!vv) return;
		const onResize = () => {
			// Prefer the visual viewport (iOS keyboards resize it without a
			// window resize); fall back to the layout viewport.
			viewportW = Math.round(vv.width || window.innerWidth);
			viewportH = Math.round(vv.height || window.innerHeight);
			bubble.repositionContextMenu();
		};
		vv.addEventListener('resize', onResize);
		return () => vv.removeEventListener('resize', onResize);
	});
	const clampedX = $derived.by(() => {
		const menu = bubble.contextMenu;
		if (!menu || bubbleW <= 0) return menu?.x ?? 0;
		return clampLeft(menu.x - bubbleW / 2, bubbleW, viewportW) + bubbleW / 2;
	});
	// Y-clamp for tall surfaces (link card + edit form): the flip decides
	// above/below, but a tall bubble near the edge would still overflow.
	// Above occupies [top-H, top], below occupies [top, top+H] — clamp the
	// edge so the whole pill stays inside the viewport margin. Unmeasured
	// (first frame, jsdom) falls back to the raw anchor.
	const clampedY = $derived.by(() => {
		const menu = bubble.contextMenu;
		if (!menu) return 0;
		const raw = menu.y + (menu.below ? BUBBLE_GAP_PX : -BUBBLE_GAP_PX);
		if (bubbleH <= 0) return raw;
		if (menu.below) {
			return Math.min(Math.max(raw, VIEWPORT_MARGIN_PX), viewportH - bubbleH - VIEWPORT_MARGIN_PX);
		}
		return Math.min(Math.max(raw, VIEWPORT_MARGIN_PX + bubbleH), viewportH - VIEWPORT_MARGIN_PX);
	});

	// Preview card, link branch: shows where a link goes before you act on it.
	// Guarded on readonly — the Edit affordance exists only in edit mode.
	// 'accumulate': a draft already typed into the form survives re-opening
	// (falls back to the hovered link's href), matching the other paths.
	function openEditForm() {
		if (readonly) return;
		void bubble.openLinkForm(bubble.contextMenu?.href ?? '', 'accumulate');
	}

	// LinkForm's Escape/Cancel/Apply routes here instead of panel.closeMenu,
	// which does not apply to the bubble.
	function closeEditForm() {
		bubble.contextLinkOpen = false;
		withEditor((ed) => ed.chain().focus().run());
	}

	// role="toolbar" implies arrow-key navigation (roving.ts is the single
	// source): arrows move among the bubble buttons (horizontal toolbar, so
	// Up/Down mirror Left/Right), Home/End jump to first/last, Escape closes
	// and refocuses the document. Link-card actions use .ed-linkcard-act, so
	// both selectors rove (roveFocus skips disabled/hidden itself).
	const BUBBLE_ROVE_SELECTOR = '.ed-cmb, .ed-linkcard-act';
	function bubbleKeys(e: KeyboardEvent) {
		const el = bubble.contextMenuEl;
		if (!el) return;
		if (e.key === 'Escape') {
			e.preventDefault();
			bubble.close();
			withEditor((ed) => ed.chain().focus().run());
			return;
		}
		// Tab dismisses without preventDefault: the browser moves focus out
		// naturally (same contract as handleMenuKeys — trapping Tab would
		// break keyboard flow and leave the bubble floating after tab-out).
		if (e.key === 'Tab') {
			bubble.close();
			return;
		}
		if (e.key === 'Home' || e.key === 'End') {
			e.preventDefault();
			const items = [...el.querySelectorAll<HTMLElement>(BUBBLE_ROVE_SELECTOR)];
			if (!items.length) return;
			items[e.key === 'Home' ? 0 : items.length - 1]?.focus();
			return;
		}
		if (
			e.key !== 'ArrowRight' &&
			e.key !== 'ArrowLeft' &&
			e.key !== 'ArrowDown' &&
			e.key !== 'ArrowUp'
		) {
			return;
		}
		e.preventDefault();
		const dir = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
		roveFocus(el, BUBBLE_ROVE_SELECTOR, document.activeElement, dir as 1 | -1);
	}

	// Mark toggles mirror the toolbar's aria-pressed (toolbar.tb.* equivalent
	// via isActive — the bubble has no tb snapshot, so probe directly; a dead
	// editor reads as unpressed).
	function bubblePressed(id: string): boolean | undefined {
		if (id !== 'bold' && id !== 'italic' && id !== 'strike' && id !== 'code') return undefined;
		try {
			return getEditor()?.isActive(id) ?? false;
		} catch {
			return false;
		}
	}

	// Inline copy confirmation: the registry keeps the bubble open for
	// copy/copyText so this can flash without a toast system. Keyed by action
	// + anchor element + anchor-specific extra (href/src for link/image, the
	// selection range for text): the URL string alone collides when two
	// anchors share one href, and the container element alone collides across
	// text selections — a stale timer must not confirm the wrong row.
	// Element + range are stable across scroll-repositions (which only move
	// x/y), so a legit flash survives scrolling but never leaks onto a new
	// anchor: a new anchor is a different element (or a different range).
	let copiedAction: string | null = $state(null);
	let copiedEl: HTMLElement | null = $state(null);
	let copiedExtra: string | null = $state(null);
	let copiedTimer: ReturnType<typeof setTimeout> | undefined;
	function anchorExtra(): string {
		const anchor = bubble.contextMenu;
		if (!anchor) return '';
		if (anchor.href ?? anchor.src) return anchor.href ?? anchor.src ?? '';
		try {
			const sel = getEditor()?.state.selection;
			return sel ? `${sel.from}:${sel.to}` : anchor.type;
		} catch {
			return anchor.type;
		}
	}
	onDestroy(() => {
		clearTimeout(copiedTimer);
		copiedTimer = undefined;
	});
	function flashCopied(actionId: string) {
		copiedAction = actionId;
		copiedEl = bubble.contextMenu?.el ?? null;
		copiedExtra = anchorExtra();
		clearTimeout(copiedTimer);
		copiedTimer = setTimeout(() => {
			copiedAction = null;
			copiedEl = null;
			copiedExtra = null;
			copiedTimer = undefined;
		}, COPY_FLASH_MS);
	}
	function copiedFor(actionId: string): boolean {
		const anchor = bubble.contextMenu;
		if (!anchor || copiedAction !== actionId || copiedEl !== anchor.el) return false;
		return copiedExtra === anchorExtra();
	}
	// Always-mounted live region reads this (not the per-button label swap).
	const copiedActive = $derived(copiedAction !== null);
	function isCopyAction(id: string): boolean {
		return id === 'copy' || id === 'copyText';
	}
	// The smart merge/split action no-ops over a text selection inside one
	// cell — disable it there instead of swallowing the click. Live: the
	// bubble re-renders per selection refresh, so the button tracks the caret.
	// (The tooltip lives on the wrapper span in bubbleButton, so it stays
	// discoverable while disabled — `disabled` suppresses pointer events on
	// the button itself.)
	function isActionDisabled(id: string): boolean {
		if (id !== 'mergeOrSplit') return false;
		try {
			const ed = getEditor();
			return !ed || !mergeOrSplitEnabled(ed);
		} catch {
			return true;
		}
	}
	async function runBubbleAction(action: { id: string }) {
		// Unsafe Open never dispatches (openInNewTab gates the same way) —
		// the button renders disabled with an explanatory tip instead.
		if (action.id === 'open' && !isSafeHref(bubble.contextMenu?.href ?? bubble.contextMenu?.src))
			return;
		const result = bubble.runMenuAction(action as Parameters<typeof bubble.runMenuAction>[0]);
		// Copy confirms only on clipboard success — a denied permission or
		// empty selection must not flash "Copied".
		if (isCopyAction(action.id)) {
			const ok = result instanceof Promise ? await result : result;
			if (ok) flashCopied(action.id);
		}
	}
</script>

{#snippet editForm()}
	<!-- stopPropagation keeps the bubble's pointerdown-preventDefault
	     from stealing focus while typing in the shared form. -->
	<div
		class="ed-bubble-form"
		role="group"
		aria-label="Edit link"
		onpointerdown={(e) => e.stopPropagation()}
	>
		<LinkForm
			{panel}
			bind:linkUrl={bubble.contextLinkUrl}
			bind:linkInput={bubble.contextLinkInput}
			bind:linkText={bubble.contextLinkText}
			bind:linkTextInput={bubble.contextLinkTextInput}
			hasLink={isLink}
			href={bubble.contextMenu?.href ?? ''}
			compact
			{withEditor}
			onclose={closeEditForm}
		/>
	</div>
{/snippet}

{#snippet linkPreviewCard()}
	<!-- Preview card: the URL first (the information you hover for), then
	     labeled actions. The full href sits in `title` so an ellipsis-truncated
	     URL still reveals itself on hover. -->
	<div class="ed-linkcard">
		<div class="ed-linkcard-url">
			{#if isSafeHref(bubble.contextMenu?.href)}
				<a
					href={bubble.contextMenu?.href ?? '#'}
					target="_blank"
					rel="noopener"
					title={bubble.contextMenu?.href ?? ''}
				>
					{bubble.contextMenu?.href}
				</a>
			{:else}
				<span title={bubble.contextMenu?.href ?? ''}>{bubble.contextMenu?.href}</span>
			{/if}
		</div>
		<div class="ed-linkcard-actions">
			{#each actions as action (action.id)}
				{#if action.id !== 'editLink'}
					{@const unsafeOpen =
						action.id === 'open' &&
						!isSafeHref(bubble.contextMenu?.href ?? bubble.contextMenu?.src)}
					{@const copied = isCopyAction(action.id) && copiedFor(action.id)}
					{@const cardTip = unsafeOpen ? 'Unsafe link — not opened' : action.label}
					<!-- Shared wrapper (see TipWrap): the copy confirmation
					     announces via the live region — the accessible name
					     keeps the action (`Copy URL — copied`) instead of
					     flipping to bare "Copied". -->
					<TipWrap tip={cardTip} disabled={unsafeOpen} label={cardTip}>
						<button
							type="button"
							class="ed-linkcard-act"
							class:ed-danger={action.danger}
							disabled={unsafeOpen}
							aria-label={copied ? `${action.label} — copied` : cardTip}
							onclick={() => runBubbleAction(action)}
						>
							{#if action.icon}<action.icon class="ed-ic" aria-hidden="true"></action.icon>{/if}
							<span>{copied ? 'Copied' : action.label}</span>
						</button>
					</TipWrap>
				{/if}
			{/each}
			{#if !readonly}
				<button
					type="button"
					class="ed-linkcard-act"
					aria-label="Edit link"
					data-tip="Edit link"
					onclick={openEditForm}
				>
					<span>Edit</span>
				</button>
			{/if}
		</div>
	</div>
{/snippet}

{#snippet paletteTrigger(menuId: 'ctxColor' | 'ctxHighlight', label: string, Icon: typeof Palette)}
	<button
		type="button"
		use:panel.triggerAction={menuId}
		class="ed-cmb"
		class:is-active={panel.openMenu === menuId}
		aria-label={label}
		aria-expanded={panel.openMenu === menuId}
		aria-haspopup="dialog"
		data-tip={label}
		onclick={(e) => panel.toggleMenu(menuId, e.currentTarget)}
	>
		<Icon class="ed-ic" aria-hidden="true"></Icon>
	</button>
{/snippet}

{#snippet bubbleButton(
	action: { id: string; label: string; danger?: boolean; icon?: Component },
	tip: string,
	pressed: boolean | undefined
)}
	<!-- Shared wrapper (see TipWrap) so disabled actions stay keyboard-reachable. -->
	{@const disabled = isActionDisabled(action.id)}
	<TipWrap {tip} {disabled} label={tip}>
		<button
			type="button"
			class="ed-cmb"
			class:ed-danger={action.danger}
			aria-label={tip}
			aria-pressed={pressed}
			{disabled}
			onclick={() => runBubbleAction(action)}
		>
			{#if action.icon}<action.icon class="ed-ic" aria-hidden="true"></action.icon>{/if}
		</button>
	</TipWrap>
{/snippet}

{#snippet actionRow()}
	<!-- Keyboard table section: the handle bubbles are pointer-only, so when
	     the selection sits inside a table the configured table actions render
	     here too. They are caret-scoped (act on the caret's row/column), so
	     the registry dispatch needs no handle anchor. Edit mode only. -->
	{@const tableActions =
		!readonly && bubble.contextMenu?.type === 'text' && (getEditor()?.isActive('table') ?? false)
			? resolveMenuActions('table', false, menus)
			: []}
	<div class="ed-row">
		{#each actions as action (action.id)}
			{#if action.danger}
				<span aria-hidden="true" class="ed-sep ed-sep--tight"></span>
			{/if}
			{#if action.palette === 'color'}
				{@render paletteTrigger('ctxColor', 'Text color', Palette)}
			{:else if action.palette === 'highlight'}
				{@render paletteTrigger('ctxHighlight', 'Highlight', Highlighter)}
			{:else}
				{@render bubbleButton(
					action,
					isCopyAction(action.id) && copiedFor(action.id)
						? `${action.label} — copied`
						: action.label,
					bubblePressed(action.id)
				)}
			{/if}
		{/each}
		{#if tableActions.length > 0}
			<span aria-hidden="true" class="ed-sep ed-sep--tight"></span>
			{#each tableActions as action (action.id)}
				{#if action.danger}
					<span aria-hidden="true" class="ed-sep ed-sep--tight"></span>
				{/if}
				{@render bubbleButton(action, action.label, bubblePressed(action.id))}
			{/each}
		{/if}
	</div>
{/snippet}

<svelte:window
	onresize={() => {
		viewportW = window.innerWidth;
		viewportH = window.innerHeight;
	}}
/>
{#if bubble.contextMenu && actions.length > 0}
	{@const showCard = isLink && !bubble.contextLinkOpen}
	{@const showForm =
		(bubble.contextMenu.type === 'text' || bubble.contextMenu.type === 'link') &&
		bubble.contextLinkOpen}
	<div
		bind:this={bubble.contextMenuEl}
		class="ed-bubble"
		class:below={bubble.contextMenu.below}
		class:ed-bubble--card={showCard}
		style="left: {clampedX}px; top: {clampedY}px;"
		role="toolbar"
		aria-label={showCard ? 'Link preview' : showForm ? 'Edit link' : 'Editor actions'}
		aria-orientation="horizontal"
		tabindex="-1"
		onpointerdown={(e) => {
			// Buttons preventDefault to keep editor focus; links/inputs keep
			// native behavior (drag, selection, AT focus).
			const t = e.target as HTMLElement | null;
			if (t?.closest?.('a, input, textarea, [contenteditable]')) return;
			e.preventDefault();
		}}
		onkeydown={bubbleKeys}
	>
		{#if showForm}
			{@render editForm()}
		{:else if showCard}
			{@render linkPreviewCard()}
		{:else}
			{@render actionRow()}
		{/if}
	</div>
{/if}
<!-- Live region outside the conditional: the bubble unmounts on close, which
     would drop a "Copied" announcement mid-flight. Always mounted (find-bar
     pattern) so the confirmation survives the bubble closing. -->
<span class="ed-sr-only" aria-live="polite">{copiedActive ? 'Copied' : ''}</span>
