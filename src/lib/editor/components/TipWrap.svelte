<script lang="ts">
	import type { Snippet } from 'svelte';

	// Tooltip wrapper shared by every disabled-action affordance. `disabled`
	// suppresses pointer events, so the wrapper IS the control in that state
	// (`tabindex`/`role`/name/state), with the inner button `aria-hidden`. ONE DOM
	// tree for both states, so flipping `disabled` never destroys focus.
	// See docs/details/editor-accessibility.md §"TipWrap's proxy contract".
	let {
		tip,
		kbd = null,
		disabled = false,
		label,
		/** The unavailable REASON, announced as a description — the tooltip's
		 * `aria-describedby` exists only while the pill shows. */
		description,
		/** Toggle state, mirrored onto the proxy: the inner button leaves the tab
		 * order, so without it the proxy is a bare labelled note. */
		pressed,
		/** A disclosure's state, mirrored with `ariaControls` for the same reason. */
		expanded,
		/**
		 * `aria-keyshortcuts`, mirrored for the same reason `pressed` is: in the
		 * disabled state the inner control is `aria-hidden`, so a shortcut left on
		 * it is announced for a control nothing can reach — and the disabled
		 * controls are exactly the ones whose shortcut a user needs to know.
		 */
		ariaKeyShortcuts,
		/** The region a disclosure owns. `undefined` renders no attribute. */
		ariaControls,
		/**
		 * `aria-busy` for a control disabled by work IN PROGRESS. Must be
		 * `undefined`, never `false`: the attribute renders verbatim, so a `false`
		 * default would put `aria-busy="false"` on every proxy in the module.
		 */
		busy,
		/**
		 * Bound to the WRAPPER, not the inner control: the two states have
		 * different controls, and a handler on the button would not fire in the
		 * disabled state — the one where the proxy is still a tab stop.
		 */
		onkeydown,
		children
	}: {
		/** Optional: a caller with a DESCRIPTION and no separate tip text passes
		 * `label` alone (`tip` and `label` are one value by contract — see
		 * `a11y.dom.test.ts`). */
		tip?: string | undefined;
		kbd?: string | null;
		disabled?: boolean;
		/** Accessible name for the disabled proxy (defaults to the tip). */
		label?: string;
		/** The unavailable reason, announced as a DESCRIPTION on the proxy. */
		description?: string;
		pressed?: boolean;
		expanded?: boolean;
		/** `aria-keyshortcuts` for the DISABLED proxy; enabled state keeps it on
		 * the real control. */
		ariaKeyShortcuts?: string | undefined;
		ariaControls?: string | undefined;
		busy?: boolean;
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
		// The portable sibling of the line above: unevenly supported, so the same
		// sentence is also referenced by id. `aria-describedby` wins where both
		// exist, which keeps the tooltip path from reading it twice.
		'aria-describedby': proxyDescription ? proxyDescriptionId : undefined
	});
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<!-- The proxy's role/tabindex/label appear only in the disabled state, where
     this span IS the control. Enabled, every one of them is `undefined`, so the
     attributes are omitted and the inner button owns the semantics. -->

<!-- `role="none"` when enabled is load-bearing: a `generic` box between a group
     and its members stops composite-widget enumeration. See
     docs/details/editor-accessibility.md §"`role="none"` exists for the wrapper
     between a group and its members". -->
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
	aria-keyshortcuts={disabled ? ariaKeyShortcuts : undefined}
	aria-controls={disabled ? ariaControls : undefined}
	aria-busy={disabled ? busy : undefined}
	{onkeydown}
>
	<!-- The static description node: OUTSIDE `ed-tbc-inner`, which is
	     `aria-hidden` in the disabled state and would hide the text the proxy
	     points at. -->
	{#if proxyDescription}
		<span id={proxyDescriptionId} class="ed-sr-only">{proxyDescription}</span>
	{/if}
	<!-- The inner wrapper is `display: contents` (editor-chrome.css), so it
	     contributes no box: the enabled markup is unchanged apart from the
	     element. `aria-hidden` only in the DISABLED state: `disabled` is a STATE,
	     not `display:none`, so leaving the button exposed meant the control was
	     announced twice and Voice Control had two matching targets. It goes on
	     THIS wrapper, not the proxy — hiding the proxy would take the role, the
	     name and the mirrored state out of the tree with it. `role` is computed
	     because `role="none"` does not support `aria-hidden`; in the disabled
	     state the subtree is excluded either way. -->
	<span
		class="ed-tbc-inner"
		role={disabled ? undefined : 'none'}
		aria-hidden={disabled ? 'true' : undefined}
	>
		{@render children()}
	</span>
</span>
