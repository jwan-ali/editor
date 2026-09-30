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
	//   disabled branch only. See the comment in the markup below, which is
	//   where the reasoning lives.
	//
	// When enabled it is a plain span and the inner button owns focus. The
	// disabled proxy is intentionally focusable (keyboard path to the tip) —
	// hence the ignore comment in the template, not a missing role.
	// Two static branches (not dynamic attrs) so static a11y analysis stays
	// clean otherwise.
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
		 * with no busy state. `undefined` (the default) renders no attribute.
		 */
		busy?: boolean;
		children: Snippet;
	} = $props();
</script>

{#if disabled}
	<!-- Disabled-action tooltip proxy: focusable by design (keyboard path to the
	     tip). `role="button"` makes it an interactive element, so the tabindex
	     needs no a11y escape hatch. -->
	<span
		class="ed-tbc"
		data-tip={tip}
		data-kbd={kbd}
		tabindex="0"
		role="button"
		aria-disabled="true"
		aria-label={label ?? tip}
		aria-pressed={pressed}
		aria-busy={busy}
	>
		<!-- The wrapped control is `aria-hidden` in THIS branch only, and the
		     reason is the difference between the tab order and the accessibility
		     tree. The header used to argue the two were the same thing — "the
		     inner button is disabled and out of the tab order, so nothing
		     interactive is actually nested inside the proxy" — and for the tab
		     order that is true. `disabled` is a STATE, not
		     `display:none`/`aria-hidden`, so the button stays fully exposed: in
		     browse mode this control is announced twice ("Whole word, toggle
		     button, pressed, unavailable" then the same again from the child),
		     Voice Control has two matching targets, and the mirrored
		     `aria-pressed` is duplicated, so the two can even be reported out of
		     step. Reachable in the default config: turning on "Use regular
		     expression" disables "Whole word".

		     `ed-tbc-inner` is `display: contents` (editor-chrome.css, same
		     treatment `.ed-tgrid-row` gets for the same reason) so the wrapper
		     contributes no box of its own — the proxy's `inline-flex` must still
		     lay its child out exactly as it did unwrapped, or every disabled
		     control in the module shifts by one element.

		     The attribute is on this WRAPPER, not on the proxy above it: hiding
		     the proxy would take `role="button"`, the name and the mirrored
		     state out of the tree with it, which is worse than the double
		     announcement. `TipWrap.test.ts` asserts both directions, because a
		     fence that only bans the double-exposure also bans this fix.

		     Safe against the roving/panel machinery, both of which already treat
		     the inner button as absent: `roving.ts` skips it via
		     `hasAttribute('disabled')` (and `isTipProxy` selects the SPAN), and
		     the panel keydown's roving selector is matched against the proxy. The
		     enabled branch below is untouched — there the inner button IS the
		     control and must stay exposed. -->
		<span class="ed-tbc-inner" aria-hidden="true">
			{@render children()}
		</span>
	</span>
{:else}
	<span class="ed-tbc" data-tip={tip} data-kbd={kbd}>
		{@render children()}
	</span>
{/if}
