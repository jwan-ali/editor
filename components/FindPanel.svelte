<script lang="ts">
	import type { Component } from 'svelte';
	import {
		ArrowDown,
		ArrowUp,
		CaseSensitive,
		ChevronDown,
		ChevronUp,
		Regex,
		Replace as ReplaceIcon,
		Search,
		WholeWord,
		X
	} from '@lucide/svelte';
	import type { FindState } from '../state/find.svelte';
	import type { PanelState } from '../state/panel.svelte';
	import { createFormIds } from '../state/form-ids.svelte';
	import TextField from './TextField.svelte';
	import { PLAIN_TEXT_INPUT_ATTRS } from '../constants';
	import LiveRegion from './LiveRegion.svelte';
	import PanelShell from './PanelShell.svelte';
	import TipWrap from './TipWrap.svelte';
	import IconToggle from './IconToggle.svelte';

	let {
		panel,
		find,
		readonly,
		closeFindBar
	}: {
		panel: PanelState;
		find: FindState;
		readonly: boolean;
		closeFindBar: () => void;
	} = $props();
	// Hydration-safety rationale lives with the helper. The factory is created
	// at component scope, NOT inside the `$derived`: it is not pure (it
	// allocates `$state` and registers an `onMount`), so a derived that called
	// it re-ran `createFormIds` on every evaluation, re-registered the mount
	// hook each time, and read a FRESH ids object whose `uid` is still null —
	// `errorId` was therefore permanently `undefined` and the input's
	// `aria-describedby` never wired. `LinkForm` and `ImageForm` both get this
	// right; the find bar was the odd one out.
	const formIds = createFormIds('ed-find');
	// Two ids, not one: `TextField` renders the `<label for>` that pairs with
	// them, so each field needs its own. They come from THIS panel's allocator,
	// beside the `errorId` its `aria-describedby` names — so a label, a field and
	// a description can never come from two different generators.
	const inputId = $derived(formIds.id('input'));
	const replaceInputId = $derived(formIds.id('replace-input'));
	const errorId = $derived(formIds.id('error'));

	// Navigation/replace buttons share one disabled state (no results).
	const navDisabled = $derived(find.findTotal === 0 || find.findPatternError);
	/**
	 * ONE expression for the counter's text AND its styling.
	 *
	 * These were separate derivations of the same question — "is there anything to
	 * say?" — and they disagreed. The text distinguished four states (hits /
	 * no-results-for-what-you-typed / idle / pattern-error) while the class knew
	 * only `findTotal === 0`, so the empty counter carried `.ed-miss` — amber,
	 * medium weight — in exactly the two states the text expression had gone to
	 * the trouble of leaving silent.
	 *
	 * Invisible today only because the span happens to be EMPTY in both, and it
	 * was invisible precisely because the rendering agrees today: a future
	 * non-empty idle state would ship amber styling on a counter that reports
	 * nothing. One expression makes that unreachable rather than merely absent,
	 * and `countIsMiss` below reads it rather than re-deriving "which state".
	 */
	const countLabel = $derived(
		find.findPatternError
			? ''
			: find.findTotal > 0
				? `${find.findIndex + 1}/${find.findTotal}`
				: find.findTerm
					? 'No results'
					: ''
	);
	// Reads the label rather than the state, so the two answers cannot diverge:
	// if the message changes, the styling follows it in the same expression.
	const countIsMiss = $derived(countLabel === 'No results');
	// The icon-button chrome, named once: four copies is four chances to differ.
	const GHOST_BTN = 'ed-btn ed-btn--icon ed-btn--ghost';

	function findInputKeys(e: KeyboardEvent, replace: boolean) {
		if (e.key === 'Enter') {
			e.preventDefault();
			// Shift+Enter is "previous match" in BOTH fields. The shift test
			// has to come before the `replace` split — otherwise Shift+Enter
			// in the replace field falls through and replaces instead.
			if (e.shiftKey) find.stepFind(-1);
			else if (replace) find.replaceCurrent();
			else find.stepFind(1);
		} else if (e.key === 'Escape') {
			e.stopPropagation();
			closeFindBar();
		}
	}
</script>

{#snippet findToggle(
	Icon: Component,
	label: string,
	active: boolean,
	disabled: boolean,
	action: () => void,
	// The REASON a control is unavailable rides in the tip (which TipWrap
	// exposes via `aria-describedby`), never in the accessible name — naming a
	// button "Whole word (unavailable with regex)" breaks voice control ("click
	// Whole word" no longer matches) and announces a label with no visible
	// counterpart. Same split `ContextBubble` and `LinkForm` already use, so
	// this is the third site that had to be taught it separately.
	reason?: string
)}
	<!-- The shared wrapper — see `IconToggle`, which is where the proxy, the
	     `pressed` mirror and the reason-in-the-tip rule live. This snippet was a
	     second copy of the toolbar's `toolButton` and had DROPPED the mirror:
	     "Whole word" disables as soon as "Use regular expression" is on, so the
	     proxy becomes the only element AT can see and a disabled toggle's state
	     was announced by nothing. The toolbar's comment recorded the divergence
	     rather than the cause. -->
	<IconToggle
		class="ed-ftgl"
		{label}
		pressed={active}
		{disabled}
		{reason}
		icon={Icon}
		iconClass="ed-ic-s"
		onclick={action}
	/>
{/snippet}

<!-- The two match steppers: identical chrome, differing only in icon, label,
     kbd and direction. They are wrapped in TipWrap (not bare buttons) so a
     disabled stepper still exposes its tip and label to the keyboard. -->
{#snippet stepper(label: string, kbd: string, Icon: Component, action: () => void)}
	<!-- `IconToggle` with NO `pressed`, which is how it says "not a toggle" —
	     no `aria-pressed`, no `is-on`, per the component's contract. The bare
	     `TipWrap` + button this replaces carried the same pair by hand, and a
	     stepper is not a toggle, so the pair had to be *omitted* correctly at
	     every site rather than mirrored. The wrapper stays (not a bare button) so
	     a disabled stepper still exposes its tip and label to the keyboard. -->
	<IconToggle class={GHOST_BTN} {label} {kbd} icon={Icon} onclick={action} disabled={navDisabled} />
{/snippet}

<PanelShell {panel} role="dialog" label="Find and replace" extraClass="ed-panel--find">
	<div class="ed-row ed-gap">
		<span class="ed-lead" aria-hidden="true"><Search class="ed-ic ed-dim"></Search></span>
		<div class="ed-findbox ed-grow">
			<!-- `TextField`, and the reason it is worth routing both inputs
			     through it: the hand-written pair this replaced applied
			     `{...PLAIN_TEXT_INPUT_ATTRS}` + `class="ed-in"` by hand twice and
			     carried NO `<label for>` at all, so both fields were named by
			     `aria-label` alone — which is the pre-mount fallback, correct only
			     until the id exists. The visible `<label>` is what takes over after
			     mount, so without it there was no label element for either field.

			     That is the same shape of gap `TextField`'s own docstring records
			     for the three forms that DID route through it: the field ids come
			     from this panel's `createFormIds('ed-find')`, so the label and the
			     `aria-describedby` target cannot come from two allocators. -->
			<TextField
				id={inputId}
				label="Find"
				bind:input={find.findInput}
				bind:value={find.findTerm}
				placeholder="Find…"
				attrs={PLAIN_TEXT_INPUT_ATTRS}
				invalid={find.findPatternError}
				describedBy={find.findPatternError ? errorId : undefined}
				oninput={(value) => {
					// This handler and `bind:value` BOTH write `find.findTerm`;
					// neither of them owns "state → DOM" on its own, and neither
					// is `TextField`'s business to reconcile. They are not "TWO
					// writers, two directions": `bind:value` is bidirectional, so it
					// writes the
					// store on every keystroke as well as seeding the DOM from it.
					//
					// What this handler adds is the EXTENSION SYNC — dropping it
					// leaves the store and the FindAndReplace plugin disagreeing
					// with no error anywhere, because both writes succeed. The
					// duplicate write itself is free (`$state` compares, so the
					// second one is a no-op); it is kept because removing it would
					// mean dropping the `bind:value` that seeds the input from the
					// selection on open, and that seeding is load-bearing.
					//
					// Reading the EVENT value is the load-bearing half and is the
					// parameter's whole job: `TextField`'s `oninput` hands over
					// `e.currentTarget.value`, because the binding flushes async
					// and the bound state can still be the previous keystroke.
					// Debounced — a large document must not pay a full scan per
					// keystroke.
					find.findTerm = value;
					find.applyFindTermDebounced();
				}}
				onkeydown={(e) => findInputKeys(e, false)}
			/>
			<span class="ed-row ed-findopts">
				{@render findToggle(CaseSensitive, 'Match case', find.findCaseSensitive, false, () =>
					find.toggleFindOption('case')
				)}
				{@render findToggle(
					WholeWord,
					'Whole word',
					find.findWholeWord,
					find.findRegex,
					() => find.toggleFindOption('word'),
					find.findRegex ? 'Whole word (unavailable with regex)' : undefined
				)}
				{@render findToggle(Regex, 'Use regular expression', find.findRegex, false, () =>
					find.toggleFindOption('regex')
				)}
			</span>
		</div>
		<!-- One always-present live region (the TableGrid label's pattern):
		     a span that mounts per keystroke is announced unreliably. The
		     invalid-regex hint below owns its own role="alert", so this
		     region stays empty on pattern errors to avoid a double
		     announcement. Empty (not &nbsp;) when idle — layout holds via
		     min-width on .ed-count.

		     `LiveRegion` with `srOnly={false}`: this region is VISIBLE (it is
		     the match counter). Hand-writing
		     `aria-live="polite" aria-atomic="true"` because the component's
		     `ed-sr-only` is unconditional puts that copy outside
		     `a11y.test.ts`'s class fence — which covers the classes a SHARED
		     component emits, so a hand-written sibling escapes it entirely —
		     and the message had to move to a `message` prop, since a component
		     cannot take `class:`. Hence `ed-miss` composed into the `class`
		     string rather than a `class:ed-miss` directive on this tag. -->
		<LiveRegion
			srOnly={false}
			class="ed-count{countIsMiss ? ' ed-miss' : ''}"
			message={countLabel}
		/>
	</div>
	<!-- No id (two editors on one page could co-mount): announced via its own
	     role="alert", not the count live region above. -->
	{#if find.findPatternError}
		<p id={errorId} class="ed-form-err" role="alert">
			That pattern is not a valid regular expression.
		</p>
	{/if}
	<!-- The replace-all outcome, under the count.

	     `role="status"` on a paragraph that MOUNTS with the message, which is the
	     one exception to the module's always-mounted live-region rule — the same
	     exception `FormShell`'s error row documents, and for the same reason: the
	     message is the direct result of a press the user just made, so the
	     announcement and the action are the same interaction. The rule exists for
	     regions whose text arrives on someone else's schedule (a keystroke, a
	     scroll frame), not for one the user just triggered.

	     It is NOT folded into the count region above, which is `aria-atomic` and
	     re-announces its whole string on every keystroke: a replace-all outcome
	     living there would be read out again on the next character typed. -->
	{#if find.replaceOutcome}
		<p class="ed-form-hint ed-findoutcome" role="status">{find.replaceOutcome}</p>
	{/if}
	<!-- Match navigation is mode-agnostic (readonly users step through
	     results with Enter too); only the replace fold is edit-only. -->
	<div class="ed-row ed-gap">
		{#if !readonly}
			{@const replaceLabel = 'Toggle replace'}
			<span class="ed-lead">
				<!-- `IconToggle` with the glyph as an `iconContent` swap, so the
				     mirror (`class:is-on` ↔ `aria-pressed`) stays structural. This
				     button was one of the three that shipped `aria-pressed` with no
				     `is-on` at all — the pairing fence in `a11y.test.ts` now covers
				     it because the pair is written once, here. -->
				<IconToggle
					class={GHOST_BTN}
					label={replaceLabel}
					pressed={find.findReplaceOpen}
					onclick={() => (find.findReplaceOpen = !find.findReplaceOpen)}
				>
					{#snippet iconContent()}
						{#if find.findReplaceOpen}
							<ChevronUp class="ed-ic" aria-hidden="true"></ChevronUp>
						{:else}
							<ChevronDown class="ed-ic" aria-hidden="true"></ChevronDown>
						{/if}
					{/snippet}
				</IconToggle>
			</span>
		{/if}
		<span class="ed-grow" aria-hidden="true"></span>
		<!-- No aria-keyshortcuts here: Enter/Shift+Enter step only while focus
		     is in the find inputs (findInputKeys) — advertising them as button
		     shortcuts would imply they work globally. -->
		{@render stepper('Previous match', 'Shift+Enter', ArrowUp, () => find.stepFind(-1))}
		{@render stepper('Next match', 'Enter', ArrowDown, () => find.stepFind(1))}
		<span aria-hidden="true" class="ed-sep ed-sep--tight"></span>
		<!-- The close control, on `IconToggle` like every other tipped icon button in
		     this bar. It was a hand-written button carrying `GHOST_BTN`,
		     `aria-label`, `data-tip` and `data-kbd` forty lines below the
		     `stepper` snippet that is the same shape — which made it the only
		     `data-kbd` in the module not produced by `TipWrap` and the only
		     `aria-keyshortcuts` not produced by `ariaShortcut`.

		     `IconToggle`'s docstring declines to absorb "every `TipWrap`-wrapped
		     button", on the grounds that a text-child site with no pressed state
		     is a different contract rather than a variant. That reasoning is
		     about `pressed`, and this button has none — `pressed` defaults to
		     `undefined`, which is exactly how it says "not a toggle". -->
		<IconToggle
			class={GHOST_BTN}
			label="Close find and replace"
			tip="Close"
			kbd="Esc"
			ariaKeyShortcuts="Escape"
			icon={X}
			iconClass="ed-ic"
			onclick={closeFindBar}
		/>
	</div>
	{#if !readonly && find.findReplaceOpen}
		<!--
			ONE `{@const}` per control, for THREE attributes each — the rule
			`docs/details/editor-accessibility.md` states as "an accessible name
			and the tip that describes it are ONE value, never two writes of one
			string". Each sentence below used to be written out three times (`tip`,
			TipWrap's `label`, and the button's own `aria-label`), and a rename that
			missed one leaves a control whose announced name and description
			describe something that is not there, with the suite green:
			`a11y.test.ts` reads `<button>`/`<a>` tags, and when the button is
			disabled the tip lives on the `<span class="ed-tbc">` wrapper, so the
			fence cannot see the string at all.

			It is worse than a rename hazard while DISABLED: `TipWrap` renders the
			tip as `data-tip` and `aria-label={label ?? tip}` on the SAME element,
			so a byte-identical name and description is what ships — exactly what
			`IconToggle`'s and `PanelTrigger`'s WCAG 2.5.3 notes exist to avoid.

			Declared here rather than beside the buttons because `{@const}` must be
			the IMMEDIATE child of the block — inside the `.ed-row` div they are not,
			and Svelte rejects the placement.
		-->
		{@const replaceOneLabel = 'Replace current match'}
		{@const replaceAllLabel = 'Replace all matches'}
		<div class="ed-row ed-gap">
			<span class="ed-lead" aria-hidden="true"
				><ReplaceIcon class="ed-ic ed-dim"></ReplaceIcon></span
			>
			<!-- The replace half, same component and the same two-writer split:
			     `bind:value` owns state → DOM, `oninput` owns DOM → state. `ed-grow`
			     rides on the `class` prop because the field is the flexible one in
			     this row, and `TextField`'s default is `ed-in` alone. -->
			<TextField
				id={replaceInputId}
				label="Replace with"
				bind:value={find.findReplaceTerm}
				placeholder="Replace…"
				attrs={PLAIN_TEXT_INPUT_ATTRS}
				class="ed-in ed-grow"
				oninput={(value) => find.setReplaceTerm(value)}
				onkeydown={(e) => findInputKeys(e, true)}
			/>
			<TipWrap tip={replaceOneLabel} kbd="Enter" disabled={navDisabled} label={replaceOneLabel}>
				<button
					type="button"
					class="ed-btn ed-btn--find"
					disabled={navDisabled}
					aria-label={replaceOneLabel}
					onclick={() => find.replaceCurrent()}
				>
					Replace
				</button>
			</TipWrap>
			<TipWrap tip={replaceAllLabel} disabled={navDisabled} label={replaceAllLabel}>
				<button
					type="button"
					class="ed-btn ed-btn--find"
					disabled={navDisabled}
					aria-label={replaceAllLabel}
					onclick={() => find.replaceAll()}
				>
					Replace all
				</button>
			</TipWrap>
		</div>
	{/if}
</PanelShell>
