<script lang="ts">
	/**
	 * The floating-bubble CONTAINER, shared by the two surfaces that paint one:
	 * `ContextBubble` (the selection / link / image bubble) and `TableHandles` (the
	 * table action bubble). One element, one keyboard contract, one focus latch.
	 *
	 * The POSITION MATH and the BODY stay with the caller: neither is shared.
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
		/**
		 * The table bubble needs an `id` for `aria-controls` on its trigger; the
		 * selection bubble has no trigger relationship to express. Optional because
		 * "one surface has it and one does not" is the real shape here, not an
		 * oversight to be tidied away.
		 */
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
		 * `prevent` keeps editor focus when a control is pressed (the action rows);
		 * `stop` only keeps the press off the module's WINDOW-level pointer gates
		 * (the hover tracker's and `TableHandles`' own).
		 *
		 * Svelte delegates `pointerdown`, so `stop` acts at the framework's root listener: the press
		 * still reaches `document.body`, and not `document` or `window`, which is where both gates
		 * are. `BubbleShell.dom.test.ts` pins that boundary.
		 */
		pointer = 'prevent' as 'prevent' | 'stop',
		/**
		 * The focus latch, BOTH halves as callbacks.
		 *
		 * This component only ever WROTE the latch, so a callback is what it
		 * wanted: the caller keeps the state and the two functions it owns.
		 */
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

	/**
	 * `'horizontal'` for an action row, `undefined` for a `dialog` — which has
	 * no orientation. DERIVED from `role` rather than passed: the two are one
	 * fact, and as two props a caller could state `role="dialog"` with
	 * `orientation="horizontal"`, which is a false claim about the widget that
	 * no test of the real call sites would ever catch. The axis the surface
	 * CONSUMES is derived from the same value, so markup and handler cannot
	 * disagree either.
	 */
	const orientation = $derived(role === 'dialog' ? undefined : 'horizontal');

	/**
	 * The roving axis, DERIVED from the same `orientation` the markup renders.
	 *
	 * `docs/details/editor-keyboard.md`'s rule is that the axis a surface consumes
	 * is the axis it declares, and both halves live in different files — so nothing
	 * in a single-file fence can assert the pair. Deriving is what closes it: with
	 * `orientation` as the only input, a bubble cannot declare `horizontal` and
	 * consume all four arrows.
	 *
	 * `undefined` orientation is the FORM surface (`role="dialog"`), where the row
	 * wraps and the buttons genuinely stack, so all four arrows are its own.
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

<!-- `aria-hidden` + `inert` rather than `visibility` alone: `inert` is what
     actually removes the controls from the focus order and the a11y tree, and
     `aria-hidden` alone does not stop a Tab from landing on a child.

     The `a11y_no_noninteractive_tabindex` ignore is a FALSE POSITIVE: the value
     is always `-1` (the table bubble's only case), which is what makes a floating
     container programmatically focusable without adding a tab stop. Svelte's rule
     fires because `{tabindex}` is an expression and it cannot see the value, so
     it assumes "nonnegative". Suppressing it here rather than dropping the
     attribute, because the attribute is the behaviour: `closeBubble`'s reclaim
     and the roving focus both address this element directly. -->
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
		// Buttons preventDefault to keep editor focus; links/inputs keep
		// native behaviour (drag, selection, AT focus).
		//
		// The editable half is NOT `isTypingTarget`: it uses the SHARED selector
		// list (`roving.ts`) rather than a bare `[contenteditable]`, which would
		// also match `[contenteditable="false"]` and any flavor the list does not
		// know about. Being too WIDE here only means one more press keeps its
		// native behaviour, so there is no failure either way — but the list is
		// single-sourced, and `roving.dom.test.ts` derives its allowance from these very
		// lists, so hand-restating the field half inline is how it drifts.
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
