<script lang="ts">
	import { Button } from '@ja/ui';
	import { X } from '@lucide/svelte';
	import { onDestroy, untrack } from 'svelte';
	import { BUTTON_PROPS } from '../constants';
	import { composedElementFromEvent } from '../menu-dom';
	import { clampLeft, getViewport } from '../placement';
	import type { MarkdownOfferState } from '../state/markdown-offer.svelte';
	import { createRafCoalescer } from '../state/raf-coalesce';

	// "Looks like Markdown · Convert · ✕", over the top right corner of the text, under the
	// toolbar: one place however long the paste is, and no row that would push the text
	// down and pull it back. A view; the store decides.
	let {
		offer,
		getContainerEl,
		getToolbarEl
	}: {
		offer: MarkdownOfferState;
		getContainerEl: () => HTMLElement | null | undefined;
		/** The sticky toolbar, which covers the top of a page that scrolls. */
		getToolbarEl: () => HTMLElement | null | undefined;
	} = $props();

	let el = $state<HTMLDivElement | null>(null);
	/** `null` while the editor itself is scrolled out of view. */
	let position = $state.raw<{ x: number; y: number } | null>(null);
	const frame = createRafCoalescer();
	onDestroy(() => frame.destroy());

	const GAP = 4;
	/** Below this editor width the box would hide much of a line, so it drops its label. */
	const NARROW_EDITOR = 480;

	function place() {
		const container = getContainerEl();
		if (!offer.current || !el || !container) return;
		const viewport = getViewport();
		// The part of the editor on screen.
		const rect = container.getBoundingClientRect();
		// On the element, so that the width read below already has it.
		el.toggleAttribute('data-narrow', rect.width < NARROW_EDITOR);
		const top = Math.max(rect.top, getToolbarEl()?.getBoundingClientRect().bottom ?? 0, 0);
		const bottom = Math.min(rect.bottom, viewport.height);
		if (
			bottom - top < el.offsetHeight + GAP * 2 ||
			rect.right <= 0 ||
			rect.left >= viewport.width
		) {
			position = null;
			return;
		}
		// Beside the scrollbar, not over it.
		const right = container.clientWidth ? rect.left + container.clientWidth : rect.right;
		position = {
			x: clampLeft(right - GAP * 2 - el.offsetWidth, el.offsetWidth, viewport.width),
			y: top + GAP
		};
	}

	$effect(() => {
		offer.setElement(el);
		if (offer.current && el) untrack(place);
	});

	function reposition() {
		if (offer.current) frame.schedule(place);
	}

	/** A press or a focus move anywhere else withdraws the offer. */
	function onClickElsewhere(event: Event) {
		if (offer.current && !offer.contains(composedElementFromEvent(event))) offer.dismiss();
	}

	/** Scrolling to look over a long paste must not withdraw it: a swipe starts as a
	 * press (a tap still ends in a click), and so does a drag on a scrollbar. */
	function onPressElsewhere(event: PointerEvent) {
		if (event.pointerType === 'touch') return;
		const target = composedElementFromEvent(event);
		const onScrollbar =
			!!target &&
			((target.clientHeight > 0 &&
				target.scrollHeight > target.clientHeight &&
				event.offsetX >= target.clientWidth) ||
				(target.clientWidth > 0 &&
					target.scrollWidth > target.clientWidth &&
					event.offsetY >= target.clientHeight));
		if (!onScrollbar) onClickElsewhere(event);
	}

	function onFocusElsewhere(event: Event) {
		const target = composedElementFromEvent(event);
		const container = getContainerEl();
		if (!offer.current || offer.contains(target) || container?.contains(target)) return;
		// A drag on the scrollbar focuses what is around the editor, which is not elsewhere.
		if (container && target?.contains(container)) return;
		offer.dismiss();
	}

	/** The press keeps the caret in the text. */
	const keepCaret = (event: MouseEvent) => event.preventDefault();
</script>

<svelte:document
	onpointerdowncapture={onPressElsewhere}
	onclickcapture={onClickElsewhere}
	onfocusincapture={onFocusElsewhere}
/>
<svelte:window onscrollcapture={reposition} onresize={reposition} />

{#if offer.current}
	{const message = $derived(offer.name(offer.current.failed ? 'failed' : 'message'))}
	<div
		bind:this={el}
		class={['ed-bubble ed-mdoffer', !position && 'ed-bubble--unmeasured']}
		role="group"
		aria-label={message}
		data-failed={offer.current.failed || undefined}
		style:left={`${position?.x ?? 0}px`}
		style:top={`${position?.y ?? 0}px`}
	>
		<span class="ed-mdoffer-text">{message}</span>
		{#if !offer.current.failed}
			<Button {...BUTTON_PROPS.compact} type="button" onmousedown={keepCaret} onclick={offer.convert}>
				{offer.name('convert')}
			</Button>
		{/if}
		<Button
			{...BUTTON_PROPS.compact}
			type="button"
			aria-label={offer.name('dismiss')}
			onmousedown={keepCaret}
			onclick={offer.dismissAndRefocus}
		>
			<X class="ed-ic ed-ic--sm" aria-hidden="true"></X>
		</Button>
	</div>
{/if}
