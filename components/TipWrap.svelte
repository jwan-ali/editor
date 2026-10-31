<script lang="ts">
	import type { Snippet } from 'svelte';

	// Tooltip wrapper shared by every disabled-action affordance (toolbar,
	// bubble, find toggles, link form): `disabled` suppresses pointer events on
	// the inner button, so `data-tip` must live on the wrapper to stay discoverable.
	//
	// When disabled the wrapper becomes the focusable proxy (`tabindex="0"` +
	// `role="button"` + `aria-disabled="true"` + the name), and the inner
	// button is hidden from the a11y tree — `disabled` is a STATE, not
	// `display:none`, so it would otherwise still be announced.
	//
	// ONE DOM TREE for both states: never branch over two sets of static
	// attributes, or flipping `disabled` destroys the focused control. See
	// docs/details/editor-accessibility.md §"TipWrap's proxy contract".
	let {
		tip,
		kbd = null,
		disabled = false,
		label,
		/**
		 * The REASON this control is unavailable, as a description rather than a
		 * name — `aria-description` on the disabled proxy.
		 *
		 * `tip` cannot carry it for a screen reader on its own: the tip is a
		 * TooltipOverlay node, and `aria-describedby` is attached only while that
		 * node is SHOWING — which is after the hover/focus delay. A keyboard user
		 * tabbing straight through a disabled control heard the name and
		 * "unavailable" and never the reason. The proxy is the only element AT can
		 * reach once the inner button leaves the tab order, so the static channel
		 * has to live here. `aria-describedby` wins over `aria-description` when
		 * both are present, so the tooltip path is not announced twice.
		 *
		 * A description that RESTATES the name is not a description
		 * (`tooltip.svelte.ts` states the rule), so a value equal to the name is
		 * dropped rather than rendered.
		 */
		description,
		pressed,
		expanded,
		ariaControls,
		busy,
		onkeydown,
		children
	}: {
		tip: string | undefined;
		kbd?: string | null;
		disabled?: boolean;
		/** Accessible name for the disabled proxy (defaults to the tip). */
		label?: string;
		/** The unavailable reason, announced as a DESCRIPTION on the proxy. */
		description?: string;
		/**
		 * Toggle state of the wrapped control, mirrored onto the disabled
		 * proxy. Without it a disabled toggle is announced as a bare
		 * labelled note: the inner button carries `aria-pressed` but has left
		 * the tab order, so the ONLY focusable element is this span — and a
		 * state the component tracks was unreachable. `undefined` (the
		 * default) means "not a toggle" and renders no attribute.
		 */
		pressed?: boolean;
		/** A DISCLOSURE's state, mirrored onto the disabled proxy beside
		 * `ariaControls` for the same reason `pressed` is — the proxy is the
		 * only element AT can reach once the inner button leaves the tab order.
		 * `undefined` (the default) renders no attribute. */
		expanded?: boolean;
		/** The region this disclosure owns, mirrored onto the proxy with
		 * `expanded`. `undefined` renders no attribute. */
		ariaControls?: string | undefined;
		/**
		 * `aria-busy` for the disabled proxy, for a control that is disabled
		 * because work is IN PROGRESS rather than because it is unavailable.
		 *
		 * Same problem `pressed` above solves, one attribute over: the inner
		 * button is `disabled`, so it has left the tab order and the proxy span
		 * is the only element AT can see. The Image button carried
		 * `aria-busy` on the inner button, where it described an element
		 * nothing can reach — the proxy announced "Uploading image…, dimmed"
		 * with no busy state. `undefined` (the default) renders no attribute,
		 * so a caller that has no busy notion must not pass `false`: the
		 * attribute would then be present on every proxy this component makes,
		 * which is the one thing the default is for.
		 */
		busy?: boolean;
		/**
		 * Keyboard handler for the WRAPPED control, bound to the wrapper — the
		 * element that IS the control in each state.
		 *
		 * It belongs HERE rather than on the inner control because the two
		 * states have different controls: the enabled state has a real
		 * `<button>`, and the disabled state has THIS span as a focusable
		 * proxy with the button `disabled` and `aria-hidden`. A handler bound
		 * to the button therefore fires in one state and not the other — and
		 * the state where it does not fire is the one where the control is
		 * still a TAB STOP.
		 *
		 * That is not hypothetical: the bubble's link form binds Escape to its
		 * "Open link" button so the key closes the FORM rather than the whole
		 * selection bubble. With an empty URL that button is disabled, so the
		 * proxy took the tab stop, the handler never ran, and Escape closed
		 * the bubble — the exact outcome the handler was there to prevent.
		 */
		onkeydown?: (e: KeyboardEvent) => void;
		children: Snippet;
	} = $props();

	/** Only in the disabled state, where this span IS the control — and only
	 * when it adds something to the name it would otherwise restate. */
	const proxyDescription = $derived(
		disabled && description && description !== (label ?? tip) ? description : undefined
	);
	/** Hydration-stable per-instance id for the description's static node. */
	const uid = $props.id();
	const proxyDescriptionId = $derived(`${uid}-desc`);
	/** Spread rather than a literal attribute: `aria-description` is ARIA 1.3 and
	 * is not in Svelte's `HTMLAttributes` yet, so the literal form fails
	 * `svelte-check` for a correct attribute. Kept to the ONE property so the
	 * rest of the proxy's attributes stay statically checked. */
	const proxyDescriptionAttr = $derived<Record<string, string | undefined>>({
		'aria-description': proxyDescription,
		// The portable sibling of the line above: `aria-description` is ARIA 1.3
		// and unevenly supported, so the same sentence is also referenced by id.
		// `aria-describedby` wins where both exist, which is what keeps the
		// tooltip path (which sets its own reference while showing) from reading
		// the sentence out twice.
		'aria-describedby': proxyDescription ? proxyDescriptionId : undefined
	});
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<!-- The proxy's role/tabindex/label appear only in the disabled state, where
     this span IS the control (a focusable, named, unavailable button). In the
     enabled state every one of them is `undefined`, so the attributes are
     omitted and the inner button owns the semantics. The warnings are about
     static markup; these are computed, which is the same reason `svelte-ignore`
     appears beside `matches(':focus-visible')` in `panel-focus.ts`.

     The `onkeydown` needs no warning: this span carries `role="button"` in the
     disabled state — the very state where the handler matters — so it is an
     interactive element by the compiler's own reckoning. -->

<!-- **…except `role`, which is `'none'` when enabled, and that is load-bearing.** A `TipWrap` is on
nearly every control in the module, including the ones a `role="toolbar"` owns, and this span is a
real box in the accessibility tree (`inline-flex`) — so an enabled control shipped as `toolbar` →
`ed-row` → `ed-tbc` → `ed-tbc-inner` → `button`, with two unnamed boxes in the path.
Composite-widget navigation (TalkBack/VoiceOver toolbar mode, the JAWS virtual cursor) enumerates a
container's OWNED widgets, and a generic box in the path stops that enumeration — the same hole
`Swatches.svelte` was fixed for with `role="none"`, and the same hole `ContextBubble`'s action row
had. `role="none"` rather than an omitted attribute is the point: an element with NO role is
`generic`, which is precisely the thing being removed. And it cannot disturb the disabled state,
where this span IS the control and takes `role="button"` instead. See
docs/details/editor-accessibility.md §"`role="none"` exists for the wrapper between a group and its
members". -->
<span
	class="ed-tbc"
	data-tip={tip}
	data-kbd={kbd}
	tabindex={disabled ? 0 : undefined}
	role={disabled ? 'button' : 'none'}
	aria-disabled={disabled ? 'true' : undefined}
	aria-label={disabled ? (label ?? tip) : undefined}
	{...proxyDescriptionAttr}
	aria-pressed={disabled ? pressed : undefined}
	aria-expanded={disabled ? expanded : undefined}
	aria-controls={disabled ? ariaControls : undefined}
	aria-busy={disabled ? busy : undefined}
	{onkeydown}
>
	<!-- The static description node: OUTSIDE `ed-tbc-inner`, which is
	     `aria-hidden` in the disabled state and would hide the text the proxy
	     points at. Visually hidden, so the proxy's layout is untouched. -->
	{#if proxyDescription}
		<span id={proxyDescriptionId} class="ed-sr-only">{proxyDescription}</span>
	{/if}
	<!-- The wrapped control is `aria-hidden` in the DISABLED state only, and the
	     reason is the difference between the tab order and the accessibility
	     tree. Do not argue the two are the same thing — "the inner
	     button is disabled and out of the tab order, so nothing interactive is
	     actually nested inside the proxy" — for the tab order that is true.
	     `disabled` is a STATE, not `display:none`/`aria-hidden`, so the button
	     stays fully exposed: in browse mode this control is announced twice
	     ("Whole word, toggle button, pressed, unavailable" then the same again
	     from the child), Voice Control has two matching targets, and the mirrored
	     `aria-pressed` is duplicated, so the two can even be reported out of
	     step. Reachable in the default config: turning on "Use regular
	     expression" disables "Whole word".

	     `ed-tbc-inner` is `display: contents` (editor-chrome.css, same
	     treatment `.ed-tgrid-row` gets for the same reason) so the wrapper
	     contributes no box of its own — the proxy's `inline-flex` must still lay
	     its child out exactly as it did unwrapped, or every disabled control in
	     the module shifts by one element. That is also what makes rendering it
	     in BOTH states free: it is not a box, so the enabled markup is
	     unchanged apart from the element.

	     The attribute is on THIS wrapper, not on the proxy above it: hiding
	     the proxy would take `role="button"`, the name and the mirrored state
	     out of the tree with it, which is worse than the double announcement.
	     `TipWrap.test.ts` asserts both directions, because a fence that only
	     bans the double-exposure also bans this fix.

	     `role="none"` on THIS wrapper too, for the same reason the proxy carries
	     it when enabled: this element is a `display: contents` passthrough, so it
	     contributes no box, and saying so in ARIA as well as in CSS is what keeps
	     `toolbar → ed-tbc → ed-tbc-inner → button` from reading as two unnamed
	     boxes. It is COMPUTED, not a literal, because in the disabled state this
	     element is `aria-hidden="true"` — removed from the accessibility tree
	     outright, so its role is moot, and `role="none"` does not support
	     `aria-hidden` (Svelte's compiler says so, and the warning is correct:
	     an `aria-hidden` subtree is excluded either way, so the two would be
	     redundant at best).

	     Safe against the roving/panel machinery, both of which already treat
	     the inner button as absent: `roving.ts` skips it via
	     `hasAttribute('disabled')` (and `isTipProxy` selects the SPAN), and
	     the panel keydown's roving selector is matched against the proxy. The
	     ENABLED state is the case where the inner button IS the control: it
	     carries no `aria-hidden` here and must stay exposed. -->
	<span
		class="ed-tbc-inner"
		role={disabled ? undefined : 'none'}
		aria-hidden={disabled ? 'true' : undefined}
	>
		{@render children()}
	</span>
</span>
