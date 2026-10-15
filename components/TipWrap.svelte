<script lang="ts">
	import type { Snippet } from 'svelte';

	// Tooltip wrapper shared by every disabled-action affordance (toolbar,
	// bubble, find toggles, link form): `disabled` suppresses pointer events
	// on the inner button, so `data-tip` must live on the wrapper to stay
	// discoverable. When disabled the wrapper becomes the focusable proxy
	// (`tabindex="0"` + `role="button"` + `aria-disabled="true"` + the name):
	//
	// - `role="button"`, not a role-less span, so the name survives into the
	//   a11y tree, and so a toggle's `aria-pressed` is a legal attribute
	//   (it was `role="note"`, which does not support `aria-pressed` — a
	//   disabled toggle's state was announced by nothing).
	// - `aria-disabled="true"`, not a real `disabled`, because a disabled
	//   element is not focusable and this span must be reachable by keyboard.
	//   It promises no activation: AT announces it as unavailable, and
	//   `roving.ts` already skips `aria-disabled` items when roving.
	// - The inner button is disabled and out of the TAB ORDER — and that is
	//   only what it is out of. `disabled` is a STATE, not `display:none`, so
	//   the button stays fully exposed in the ACCESSIBILITY TREE and announces
	//   twice; the wrapper therefore hides it with `aria-hidden` in the
	//   disabled state only. See the comment on the inner wrapper below, which
	//   is where the reasoning lives.
	//
	// When enabled it is a plain span and the inner button owns focus. The
	// disabled proxy is intentionally focusable (keyboard path to the tip) —
	// hence the ignore comments in the template, not a missing role.
	//
	// ONE DOM TREE for both states, which is the whole point of the shape.
	// NEVER `{#if disabled}` / `{:else}` over two sets of static
	// attributes, so flipping `disabled` DESTROYED the wrapper and the button
	// inside it and created the other pair — a focused control silently lost
	// to `<body>` with no reclaim. Six sites flip it on a value the user can
	// change under the cursor: the find bar's `navDisabled` (Replace all on the
	// last match drops `findTotal` to 0 under the focused button), the link
	// form's `!canOpen` while a URL is typed, the link card's
	// `isActionDisabled`, and every `IconToggle` — the toolbar's Image button
	// among them, whose `busy` flips the moment the file picker returns.
	// The two branches were byte-identical apart from the attributes, so the
	// fix is not a behaviour change: it is the same attributes, computed.
	// The reason it was ever two branches is in the deleted comment — "two
	// static branches (not dynamic attrs) so static a11y analysis stays clean
	// otherwise" — and the a11y warnings it bought are suppressed by ignore
	// comments below, next to the markup they are about.
	let {
		tip,
		kbd = null,
		disabled = false,
		label,
		pressed,
		busy,
		children
	}: {
		tip: string | undefined;
		kbd?: string | null;
		disabled?: boolean;
		/** Accessible name for the disabled proxy (defaults to the tip). */
		label?: string;
		/**
		 * Toggle state of the wrapped control, mirrored onto the disabled
		 * proxy. Without it a disabled toggle is announced as a bare
		 * labelled note: the inner button carries `aria-pressed` but has left
		 * the tab order, so the ONLY focusable element is this span — and a
		 * state the component tracks was unreachable. `undefined` (the
		 * default) means "not a toggle" and renders no attribute.
		 */
		pressed?: boolean;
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
		children: Snippet;
	} = $props();
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<!-- The proxy's role/tabindex/label appear only in the disabled state, where
     this span IS the control (a focusable, named, unavailable button). In the
     enabled state every one of them is `undefined`, so the attributes are
     omitted and the inner button owns the semantics. The warnings are about
     static markup; these are computed, which is the same reason `svelte-ignore`
     appears beside `matches(':focus-visible')` in `panel-focus.ts`.

     **…except `role`, which is `'none'` when enabled, and that is load-bearing.**
     A `TipWrap` is on nearly every control in the module, including the ones a
     `role="toolbar"` owns, and this span is a real box in the accessibility tree
     (`inline-flex`) — so an enabled control shipped as
     `toolbar` → `ed-row` → `ed-tbc` → `ed-tbc-inner` → `button`, with two
     unnamed boxes in the path. Composite-widget navigation (TalkBack/VoiceOver
     toolbar mode, the JAWS virtual cursor) enumerates a container's OWNED
     widgets, and a generic box in the path stops that enumeration — the same
     hole `Swatches.svelte` was fixed for with `role="none"`, and the same hole
     `ContextBubble`'s action row had.

     `role="none"` rather than an omitted attribute is the point: an element with
     NO role is `generic`, which is precisely the thing being removed. And it
     cannot disturb the disabled state, where this span IS the control and takes
     `role="button"` instead. -->
<span
	class="ed-tbc"
	data-tip={tip}
	data-kbd={kbd}
	tabindex={disabled ? 0 : undefined}
	role={disabled ? 'button' : 'none'}
	aria-disabled={disabled ? 'true' : undefined}
	aria-label={disabled ? (label ?? tip) : undefined}
	aria-pressed={disabled ? pressed : undefined}
	aria-busy={disabled ? busy : undefined}
>
	<!-- The wrapped control is `aria-hidden` in the DISABLED state only, and
	     the reason is the difference between the tab order and the accessibility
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
