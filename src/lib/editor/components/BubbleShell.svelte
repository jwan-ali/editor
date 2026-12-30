<script lang="ts">
	/**
	 * The frame of a bubble: its element, keys and focus. For the text bubble and the table
	 * bubbles, which place it and fill it.
	 */
	import type { Snippet } from 'svelte';
	import {
		handleBubbleKeys,
		CONTENTEDITABLE_SELECTOR,
		isComposing,
		TEXT_FIELD_SELECTOR,
		type BubbleKeysOptions
	} from '../roving';
	import { fadeOnClose } from '../fade-on-close';
	import { asNode, composedElementFromEvent, isContainingShadowHost } from '../menu-dom';

	let {
		/** The element, for the callers that read geometry off it. */
		element = $bindable<HTMLElement | null>(null),
		/** Extra classes alongside `ed-bubble`. */
		extraClass = '',
		/** For the `aria-controls` of a trigger; the text bubble has none. */
		id,
		/** `-1` for a surface that is focusable only programmatically. */
		tabindex = undefined as number | undefined,
		label,
		/** A form-ish surface is a `dialog`; an action row is a `toolbar`. */
		role = 'toolbar',
		below = false,
		left,
		top,
		/** Hide until measured: the table bubble's first paint has no width to clamp against. */
		unmeasured = false,
		/**
		 * `prevent` keeps the focus in the text when a button is pressed. `stop` only keeps the
		 * press from the listeners on the document and the window. `BubbleShell.dom.test.ts` pins
		 * how far it gets.
		 */
		pointer = 'prevent' as 'prevent' | 'stop',
		/** The focus went into the bubble, and out of it. The state is the caller's. */
		onfocus,
		onfocusout,
		/** Passed straight to `handleBubbleKeys`. */
		keys,
		children
	}: {
		element?: HTMLElement | null;
		extraClass?: string;
		id?: string | undefined;
		tabindex?: number | undefined;
		label: string;
		role?: 'toolbar' | 'dialog';
		below?: boolean;
		left: number;
		top: number;
		unmeasured?: boolean;
		pointer?: 'prevent' | 'stop';
		onfocus?: () => void;
		onfocusout?: (e: FocusEvent) => void;
		keys: BubbleKeysOptions;
		children?: Snippet;
	} = $props();

	/** From `role`, so that the two cannot contradict each other. */
	const orientation = $derived(role === 'dialog' ? undefined : 'horizontal');

	/**
	 * What the arrows do, from the same `orientation`. A form's buttons wrap, so it takes all four.
	 */
	const roveArrows = $derived<BubbleKeysOptions['arrows']>(
		orientation === undefined ? 'both' : 'horizontal'
	);

	/** One merged object per change, not a spread per keydown. */
	const mergedKeys = $derived<BubbleKeysOptions>({
		...keys,
		arrows: keys.arrows ?? roveArrows,
		nativeTab: role === 'dialog'
	});

	// A dialog closes when a TAB takes focus out of it. Cancel, Apply and Escape
	// move focus out too, and must not. See docs/details/editor-keyboard.md.
	let tabbing = false;

	function onKeydown(e: KeyboardEvent) {
		tabbing = role === 'dialog' && e.key === 'Tab' && !isComposing(e);
		handleBubbleKeys(e, mergedKeys);
	}

	function onFocusOut(e: FocusEvent) {
		// The caller first: it releases the focus latch, so the close below does
		// not pull the caret back from wherever Tab went.
		onfocusout?.(e);
		const next = asNode(e.relatedTarget);
		if (!tabbing || !next || !element) return;
		if (element.contains(next) || isContainingShadowHost(next, element)) return;
		keys.close();
	}
</script>

<!-- `inert` while it is not measured, so that Tab cannot reach it. The ignored warning is wrong:
     `tabindex` is only ever `-1`. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
	bind:this={element}
	class={[
		'ed-bubble ui-raised-fields',
		extraClass,
		below && 'is-below',
		unmeasured && 'ed-bubble--unmeasured'
	]}
	style:left={`${left}px`}
	style:top={`${top}px`}
	{id}
	{tabindex}
	{role}
	aria-label={label}
	aria-orientation={orientation}
	aria-hidden={unmeasured ? true : undefined}
	inert={unmeasured ? true : undefined}
	{@attach fadeOnClose}
	onpointerdown={(e) => {
		// A button must not take the focus from the text. A link or a field keeps what it does.
		if (pointer === 'stop') {
			e.stopPropagation();
			return;
		}
		// COMPOSED: a delegated handler sees the retargeted shadow HOST, so every
		// press in the bubble was `preventDefault`ed — including the form fields'.
		const t = composedElementFromEvent(e);
		if (t?.closest?.(`a, ${TEXT_FIELD_SELECTOR}, ${CONTENTEDITABLE_SELECTOR}`)) return;
		e.preventDefault();
	}}
	onkeydown={onKeydown}
	onkeyup={() => (tabbing = false)}
	onfocusin={onfocus}
	onfocusout={onFocusOut}
>
	{@render children?.()}
</div>
