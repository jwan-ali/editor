<script lang="ts">
	/**
	 * The floating-bubble CONTAINER, shared by the two surfaces that paint one:
	 * `ContextBubble` (the selection / link / image bubble) and `TableHandles` (the
	 * table action bubble). One element, one keyboard contract, one focus latch.
	 *
	 * ## Why it exists
	 *
	 * Both surfaces had written the container out themselves: the `ed-bubble` class
	 * and its `is-below` flip, the `role` / `aria-label` / `aria-orientation` trio,
	 * the `onkeydown` bridge into `handleBubbleKeys`, the `onfocusin` /
	 * `onfocusout` latch pair, and a ~10-line `bubbleKeys` wrapper whose only
	 * difference was `itemSelector`. That is ~30 shared lines across two files, and
	 * it had ALREADY diverged: the table bubble is `aria-hidden` + `inert` +
	 * `visibility: hidden` until it has been measured, while `ContextBubble` paints
	 * an unclamped first frame — one shared class, two first-frame behaviours, and
	 * nothing that stops the next attribute joining only one of them. This is the
	 * same argument `BubbleButton.svelte` makes for the button half, and the
	 * duplication there "had already cost the module once".
	 *
	 * ## What stays with the caller
	 *
	 * The POSITION MATH and the BODY. `ContextBubble` clamps against the viewport
	 * and swaps between four bodies (image form, link form, card, action row);
	 * `TableHandles` positions from a handle rect and renders a band list. Neither
	 * is shared, and pretending otherwise is how a shared component turns into a
	 * component with eleven boolean props.
	 *
	 * The existing selectors are unchanged (`.ed-bubble`, `.is-below`, the
	 * `tbl-bubble` modifier), so `ContextBubble.test.ts`, `TableHandles.test.ts`
	 * and `media-queries.test.ts` all keep reading the same DOM.
	 */
	import { handleBubbleKeys, CONTENTEDITABLE_SELECTOR, TEXT_FIELD_SELECTOR } from '../roving';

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
		/**
		 * `'horizontal'` for an action row, `undefined` for a `dialog` — which has
		 * no orientation. REQUIRED and with NO default, because a default would
		 * silently swallow the `undefined` a dialog passes: a defaulted prop cannot
		 * be told apart from an omitted one, so `orientation={isFormSurface ?
		 * undefined : 'horizontal'}` renders `aria-orientation="horizontal"` on the
		 * dialog too, which is a false claim about the widget. Making both callers
		 * state it is the only way the distinction survives.
		 */
		orientation,
		below = false,
		left,
		top,
		/**
		 * Hide until measured. `TableHandles` passes it because its first paint has
		 * no width to clamp against; `ContextBubble` does not, and that difference is
		 * a decision rather than an omission — but it is a decision that belongs
		 * HERE, next to the class both of them share, not in one of two files.
		 */
		unmeasured = false,
		/**
		 * `prevent` keeps editor focus when a control is pressed (the action rows);
		 * `stop` only keeps the press off the module's WINDOW-level pointer gates
		 * (the hover tracker's and `TableHandles`' own).
		 *
		 * **What `stop` does and does not stop, measured rather than assumed.** Svelte
		 * 5 DELEGATES `pointerdown` — it is in the framework's `DELEGATED_EVENTS`
		 * alongside `focusin`/`focusout`/`keydown` — so this handler is invoked from
		 * one root listener rather than from the element. `stopPropagation()`
		 * therefore cannot retract native propagation that has already reached that
		 * root: the event still reaches `document.body`, and does not reach `document`
		 * or `window`. That is nevertheless exactly the level this needs, because
		 * both window-level gates live on `window`, and the table bubble still stops
		 * the hover tracker closing under a press inside itself.
		 *
		 * A bare `e.stopPropagation()` with no such note is the failure mode, since
		 * read as "nothing above this element sees the press" — stronger than what
		 * the framework can deliver. `BubbleShell.test.ts` pins the real boundary.
		 */
		pointer = 'prevent' as 'prevent' | 'stop',
		/**
		 * The focus latch, BOTH halves as callbacks.
		 *
		 * This started as a `$bindable` prop plus an `onfocusout` callback, which
		 * was one half in and one half out and needed two justifications to survive:
		 * a `bind:` to a DEFAULTED prop is rejected by Svelte, and one to a prop whose
		 * value is never read is rejected by `no-useless-assignment` — both correct,
		 * both about the same thing. The asymmetry was the actual smell: this
		 * component only ever wrote the latch, so a callback is what it wanted, and
		 * `bubbleFocusLatch` already takes the readable half the same way. The caller
		 * keeps the state and the two functions it owns.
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
		orientation: 'horizontal' | undefined;
		below?: boolean;
		left: number;
		top: number;
		unmeasured?: boolean;
		pointer?: 'prevent' | 'stop';
		onfocus?: () => void;
		onfocusout?: (e: FocusEvent) => void;
		/**
		 * `handleBubbleKeys`' options, read off the FUNCTION rather than re-spelled.
		 *
		 * A hand-copied structural type for a shape `roving.ts` already
		 * declares, while the very function it describes was imported a few lines
		 * up — so a rename or a new option on either side would leave the prop
		 * silently out of date with the value it is passed straight to, and a
		 * caller's `{ container, close, focusDocument }` would still typecheck.
		 *
		 * `roving.ts` deliberately does not export the named options interface (its
		 * own comment records refusing it), so `Parameters<typeof …>[1]` is the route
		 * that respects that decision rather than reopening it — index 1 because
		 * the signature is `(event, opts)`, and reaching for `[0]` would type this
		 * prop as a `KeyboardEvent` and fail at every call site rather than quietly.
		 */
		keys: Parameters<typeof handleBubbleKeys>[1];
		children?: import('svelte').Snippet;
	} = $props();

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
	const roveArrows = $derived<Parameters<typeof handleBubbleKeys>[1]['arrows']>(
		orientation === undefined ? 'both' : 'horizontal'
	);

	function onKeydown(e: KeyboardEvent) {
		handleBubbleKeys(e, { ...keys, arrows: keys.arrows ?? roveArrows });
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
	class="ed-bubble {extraClass}"
	class:is-below={below}
	class:ed-bubble--unmeasured={unmeasured}
	style={`left:${left}px;top:${top}px;`}
	{id}
	{tabindex}
	{role}
	aria-label={label}
	aria-orientation={orientation}
	aria-hidden={unmeasured ? true : undefined}
	inert={unmeasured ? true : undefined}
	onpointerdown={(e) => {
		// Buttons preventDefault to keep editor focus; links/inputs keep
		// native behaviour (drag, selection, AT focus).
		//
		// The editable half is NOT `isTypingTarget`: it uses the SHARED selector
		// list (`roving.ts`) rather than a bare `[contenteditable]`, which would
		// also match `[contenteditable="false"]` and any flavor the list does not
		// know about. Being too WIDE here only means one more press keeps its
		// native behaviour, so there is no failure either way — but the list is
		// single-sourced, and `roving.test.ts` derives its allowance from these very
		// lists, so hand-restating the field half inline is how it drifts.
		if (pointer === 'stop') {
			e.stopPropagation();
			return;
		}
		const t = e.target as HTMLElement | null;
		if (t?.closest?.(`a, ${TEXT_FIELD_SELECTOR}, ${CONTENTEDITABLE_SELECTOR}`)) return;
		e.preventDefault();
	}}
	onkeydown={onKeydown}
	onfocusin={onfocus}
	{onfocusout}
>
	{@render children?.()}
</div>
