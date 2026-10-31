<script lang="ts">
	import type { Component, ComponentProps } from 'svelte';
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
	import { isComposing } from '../roving';
	import { createFormIds } from '../state/form-ids.svelte';
	import TextField from './TextField.svelte';
	import { PLAIN_TEXT_INPUT_ATTRS } from '../constants';
	import LiveRegion from './LiveRegion.svelte';
	import PanelShell from './PanelShell.svelte';
	import IconToggle from './IconToggle.svelte';

	let {
		panel,
		find,
		readonly,
		closeFindBar,
		label = 'Find and replace'
	}: {
		panel: PanelState;
		find: FindState;
		readonly: boolean;
		closeFindBar: () => void;
		/** The dialog's accessible name (`HostProps.labels.find`). */
		label?: string;
	} = $props();
	// Hydration-safety rationale lives with the helper. The factory is created
	// at component scope, NOT inside the `$derived`: it is not pure (it
	// allocates `$state` and registers an `onMount`), so a derived that called
	// it re-ran `createFormIds` on every evaluation, re-registered the mount
	// hook each time, and read a FRESH ids object whose `uid` is still null —
	// `errorId` was therefore permanently `undefined` and the input's
	// `aria-describedby` never wired. `LinkForm` and `ImageForm` both get this
	// right; the find bar is the odd one out.
	const formIds = createFormIds('ed-find');
	// Two ids, not one: `TextField` renders the `<label for>` that pairs with
	// them, so each field needs its own. They come from THIS panel's allocator,
	// beside the `errorId` its `aria-describedby` names — so a label, a field and
	// a description can never come from two different generators.
	const inputId = $derived(formIds.id('input'));
	const replaceInputId = $derived(formIds.id('replace-input'));
	const errorId = $derived(formIds.id('error'));
	// The disclosure's TARGET, from the same allocator as the two fields and the
	// error row — so the chevron's `aria-controls` cannot point at an id another
	// generator owns, and two co-mounted find bars cannot share one.
	const replaceRowId = $derived(formIds.id('replace-row'));

	// Two disabled states, because the two families answer different questions —
	// and both answers, plus the counter's, now live with the rule they explain in
	// `state/find.svelte.ts` (`findStepDisabled`, `findReplaceDisabled`,
	// `findCountState`). The panel only reads them, so it cannot re-combine the
	// four flags into a fifth answer that disagrees with the bar's own one.
	//
	// Stepping is gated on the PATTERN ERROR alone: `findTotal` is 0 for the
	// frame between a keystroke and the extension's storage read, and gating the
	// steppers on it made Previous/Next dead buttons for that window while Enter
	// and Shift+Enter still stepped — the rule `withFindCommand` argues for
	// ("stepping must NOT be gated on `findTotal`" — `state/find.svelte.ts`).
	//
	// `findPatternInvalid`, not `findPatternError`: the committed verdict is up
	// to one debounce behind the box, so the latter left the steppers disabled
	// for a pattern the user had already fixed (`state/find.svelte.ts`).
	// An EMPTY box is the other honest refusal: a fact about the TERM, not a
	// result set, so it cannot reopen the debounce window the exemption covers.
	// Read where they live, not through an alias: a `$derived` copy of a store
	// getter restates the store's answer one layer further from the rule.
	// Replacing DOES need a match to act on (`replaceCurrent`) and a count to
	// report (`replaceAll`), and both read it AFTER the flush — so "no results
	// yet" is a real refusal here rather than a stale mirror of the debounce.
	//
	// A press flushes the pending term before it acts, so Replace/Enter are
	// correct during the debounce window — disabling them would cost the user
	// the press the flush exists to serve. Only the COUNTER has to decline to
	// speak (see `findCountState`).
	//
	// So the stale count may not disable them either: `findTotal` describes the
	// last COMMITTED term, and `findTotal === 0` during the window made Replace a
	// dead button for a term that DOES match whenever the previous term did not
	// (the same one-keystroke window the steppers above are exempt from — the
	// two families now answer it the same way). The count is read only when it
	// describes the box's term.
	/**
	 * ONE derivation for the counter's text AND its styling.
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
	 * and `countMiss` below reads it rather than re-deriving "which state".
	 */
	//
	// **The STATE is the source, and the label is rendered from it.** Deriving
	// `miss` by comparing the rendered label to `'No results'` would put a
	// user-facing string in load-bearing position for a CSS class.
	//
	// **`pending` is the term half of the same rule.** `findTotal`/`findIndex`
	// mirror the EXTENSION (the last COMMITTED term) while `findTerm` is the live
	// box, so `findPending` blanks the counter instead of letting it lie.
	// Two primitives, not one object: the label and the miss styling are read
	// separately below, and an object derived only to be destructured allocated a
	// fresh value on every call to `findCountLabel`.
	const countMiss = $derived(find.findCountState === 'miss');
	// The two button chromes, named once each: four copies of the first is four
	// chances to differ.
	//
	// They are TWO constants rather than one because they are two controls, not
	// two spellings of one: `GHOST_BTN` is the icon square, and `REPLACE_BTN` is
	// the outlined text button sized to the replace field beside it
	// (`button.ed-btn--find` in `editor-chrome.css`). The pair is the ONLY place
	// in this bar where a control is not an icon, so the name carries that — a
	// bare `'ed-btn ed-btn--find'` in the factory below read as a variant of the
	// ghost buttons rather than as the exception it is.
	const GHOST_BTN = 'ed-btn ed-btn--icon ed-btn--ghost';
	const REPLACE_BTN = 'ed-btn ed-btn--find';

	function findInputKeys(e: KeyboardEvent, replace: boolean) {
		// An IME owns Enter and Escape while it is composing. Enter commits the
		// candidate, so stepping the search on that keydown compares against a
		// query the field does not contain yet — and the guard is the same one
		// every other raw keydown handler in the module opens with
		// (`roving.ts#isComposing`), rather than a per-site reading of it.
		if (isComposing(e)) return;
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

<!--
	ONE NAMED OBJECT, for the same reason `Toolbar.svelte`'s `toolButton` took
	one: `active` and `disabled` are BOTH booleans sitting next to each other,
	so a positional call site can swap them — and the failure is a toggle that
	renders as `aria-pressed="false"` AND `disabled`, which nothing catches.

	The object does not make the mistake impossible, but it makes the INTENT
	legible at the call site.
-->
{#snippet findToggle({
	Icon,
	label,
	active,
	// Defaulted like `toolButton`'s pair: the two option toggles were the only
	// place a `disabled: false` proved they are always live.
	disabled = false,
	action,
	reason
}: {
	Icon: Component;
	label: string;
	active: boolean;
	disabled?: boolean;
	action: () => void;
	// The REASON a control is unavailable rides in the tip (which TipWrap
	// exposes via `aria-describedby`), never in the accessible name — naming a
	// button "Whole word (unavailable with regex)" breaks voice control ("click
	// Whole word" no longer matches) and announces a label with no visible
	// counterpart. Same split `ContextBubble` and `LinkForm` already use.
	reason?: string;
})}
	<!-- The shared wrapper — see `IconToggle`, which is where the proxy, the
	     `pressed` mirror and the reason-in-the-tip rule live. -->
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

<!-- The two match steppers: identical chrome, differing only in icon, label
     and direction. They are wrapped in TipWrap (not bare buttons) so a
     disabled stepper still exposes its tip and label to the keyboard.

     The `kbd` parameter is absent rather than passed as `undefined`: the
     steppers genuinely have no shortcut — the find input owns Enter and
     Shift+Enter — so the honest snippet is one without the parameter. -->
{#snippet stepper(label: string, Icon: Component, action: () => void)}
	<!-- `IconToggle` with NO `pressed`, which is how it says "not a toggle" —
	     no `aria-pressed`, no `is-on`, per the component's contract. The wrapper
	     stays (not a bare button) so a disabled stepper still exposes its tip
	     and label to the keyboard. -->
	<IconToggle
		class={GHOST_BTN}
		{label}
		icon={Icon}
		onclick={action}
		disabled={find.findStepDisabled}
	/>
{/snippet}

<PanelShell {panel} role="dialog" {label} extraClass="ed-panel--find">
	<div class="ed-row ed-gap">
		<span class="ed-lead" aria-hidden="true"><Search class="ed-ic ed-dim"></Search></span>
		<div class="ed-findbox ed-grow">
			<!-- `TextField`, and the reason it is worth routing both inputs
			     through it: the field ids come from this panel's
			     `createFormIds('ed-find')`, so the label and the
			     `aria-describedby` target cannot come from two allocators. -->
			<TextField
				id={inputId}
				label="Find"
				bind:input={find.findInput}
				value={find.findTerm}
				placeholder="Find…"
				attrs={PLAIN_TEXT_INPUT_ATTRS}
				invalid={find.findPatternInvalid}
				describedBy={find.findPatternInvalid ? errorId : undefined}
				oninput={(value) => {
					// ONE writer: the store is written here and nowhere else, and the
					// one-way `value` above seeds the input (a selection seed on open,
					// a programmatic term from the `internals` seam).
					//
					// The EVENT value, not the bound one: `TextField` hands over
					// `e.currentTarget.value`, which is this keystroke even when a
					// state flush is still in flight. Debounced — a large document
					// must not pay a full scan per keystroke.
					find.findTerm = value;
					find.applyFindTermDebounced();
				}}
				onkeydown={(e) => findInputKeys(e, false)}
			/>
			<span class="ed-row ed-findopts">
				{@render findToggle({
					Icon: CaseSensitive,
					label: 'Match case',
					active: find.findCaseSensitive,
					action: () => find.toggleFindOption('case')
				})}
				{@render findToggle({
					Icon: WholeWord,
					label: 'Whole word',
					active: find.findWholeWord,
					disabled: find.findRegex,
					action: () => find.toggleFindOption('word'),
					reason: find.findRegex ? 'Whole word (unavailable with regex)' : undefined
				})}
				{@render findToggle({
					Icon: Regex,
					label: 'Use regular expression',
					active: find.findRegex,
					action: () => find.toggleFindOption('regex')
				})}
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
			class="ed-count{countMiss ? ' ed-miss' : ''}"
			message={find.findCountLabel}
		/>
	</div>
	<!-- Per-instance id from `createFormIds`; the alert names it, the count region stays empty. -->
	{#if find.findPatternInvalid}
		<!-- TWO sentences: a pattern over the ceiling is never compiled, so calling
		     it invalid was a false claim about input the user can see. -->
		<p id={errorId} class="ed-form-err" role="alert">
			{find.findPatternTooLong
				? 'That pattern is too long to use as a regular expression.'
				: 'That pattern is not a valid regular expression.'}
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
	<!-- The way BACK from the batch, and it is deliberately a separate row rather
	     than a button inside the outcome paragraph.

	     Inside it, the control would sit in a `role="status"` region — interactive
	     content in a live region is announced as part of the message and is a
	     moving target for `aria-atomic` — and the paragraph is `flex-basis: 100%`
	     under a full-width hint rule, so a sibling button in the same flex row
	     would have nowhere to go.

	     Gated on `canUndoReplaceAll`, NOT on the sentence: the sentence is a fact
	     about a past action, and the button is a promise about the history stack
	     (`find` withdraws it the moment the document changes under it — see
	     `undoReplaceAll`). A bar that offered Undo on the strength of the
	     sentence alone would undo whatever the user typed next. -->
	{#if find.canUndoReplaceAll}
		<div class="ed-row ed-gap ed-findoutcome">
			<button
				type="button"
				class="ed-btn ed-btn--xs ed-btn--outline"
				data-tip="Undo replace all"
				onclick={() => find.undoReplaceAll()}
			>
				Undo
			</button>
		</div>
	{/if}
	<!-- Match navigation is mode-agnostic (readonly users step through
	     results with Enter too); only the replace fold is edit-only. -->
	<div class="ed-row ed-gap">
		{#if !readonly}
			{@const replaceLabel = 'Toggle replace'}
			<span class="ed-lead">
				<!-- `IconToggle` as a DISCLOSURE: `expanded` renders `aria-expanded`
				     INSTEAD of `aria-pressed` and takes `is-on` with it, so the pixel
				     state and the promise are one value. `aria-pressed` would
				     announce "toggle button, pressed" about a control that shows and
				     hides the replace row — and neither side carried an id, so a reader
				     was told there was something behind it and given no way to get
				     there. Every other popup in the module wires the pair centrally
				     through `PanelShell`/`setAriaControls`; this one is not a panel
				     slot, so the id is written here, from this panel's own allocator.

				     The glyph is an `iconContent` swap, and it is what makes the fold
				     readable without the tooltip: up when open, down when closed.

				     `aria-controls` is UNCONDITIONAL, and it resolves at every
				     moment: the region it names is mounted whether the fold is open
				     or closed (see the wrapper further down), so there is no
				     dangling IDREF and the id is stable across the toggle — which
				     is what makes the pairing meaningful rather than a value that
				     appears and disappears. -->
				<IconToggle
					class={GHOST_BTN}
					label={replaceLabel}
					expanded={find.findReplaceOpen}
					ariaControls={replaceRowId}
					onclick={() => find.toggleReplaceRow()}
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
		<!-- Neither `aria-keyshortcuts` NOR the `kbd` chip. Enter/Shift+Enter step
		     only while focus is in the find inputs (`findInputKeys`), so
		     advertising them as button shortcuts would imply they work globally —
		     true, but it is the same implication the chip makes through `TipWrap` →
		     `data-kbd` → the visible tooltip, so withholding only the attribute
		     would leave the channel that was NOT fenced doing the advertising.
		     Contrast the Close button below, which declares both, correctly: Escape
		     really does work from anywhere in the panel. -->
		{@render stepper('Previous match', ArrowUp, () => find.stepFind(-1))}
		{@render stepper('Next match', ArrowDown, () => find.stepFind(1))}
		<span aria-hidden="true" class="ed-sep ed-sep--tight"></span>
		<!-- The close control, on `IconToggle` like every other tipped icon button in
		     this bar, so the `data-kbd` and the `aria-keyshortcuts` come from the
		     same seams as every other one.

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
	{#if !readonly}
		<!--
			The CONTROLLED REGION, and it is mounted whether the fold is open or
			closed — which is what makes the chevron's `aria-controls` a valid
			IDREF at every moment rather than only while the fold is open. The
			disclosure pairing is the pattern the module's own test asserts ("the
			fold names what it controls"), and half of it is worse than none.

			**The inputs stay CONDITIONAL**, and that is why the region is a
			wrapper rather than the row itself: a mounted input is a SUBMITTED
			input, and the find bar lives inside the host's own form — so a
			mounted-but-hidden replace field would put the user's replace term in
			the host's POST body. The wrapper is always there (so the IDREF
			resolves) and the row, with its fields, only exists while the fold is
			open.

			`hidden` rather than a class, and on a plain `div` rather than on
			`.ed-row`: the row's own rule is `display: flex`, and an author
			`display` beats the UA's `[hidden] { display: none }` — so `hidden`
			there would hide nothing at all.
		-->
		<div id={replaceRowId} hidden={!find.findReplaceOpen}>
			{#if find.findReplaceOpen}
				<!--
			ONE `{@const}` per control, for THREE attributes each — the rule
			`docs/details/editor-accessibility.md` states as "an accessible name
			and the tip that describes it are ONE value, never two writes of one
			string". Writing each sentence out three times (`tip`, TipWrap's
			`label`, and the button's own `aria-label`) leaves a control whose
			announced name and description describe something that is not there,
			with the suite green: `a11y.test.ts` reads `<button>`/`<a>` tags, and
			when the button is disabled the tip lives on the
			`<span class="ed-tbc">` wrapper, so the fence cannot see the string at
			all.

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
				<!-- The two replace controls, ONE prop factory.
			     The pair differed in exactly three things — the label, the
			     `kbd` chip and the action — and duplicated everything else
			     (the class, the disabled predicate, the snippet shape), so a
			     change to one had to be remembered by the other. The `kbd`
			     chip is the visible symptom: it is present on one and
			     absent on the other, and the difference is REAL (the single
			     match has a binding to advertise, the other two steppers
			     above deliberately withhold theirs because their binding is
			     scoped to the inputs).

			     Declared here, beside the labels, because `{@const}` must be
			     the IMMEDIATE child of the block — inside the `.ed-row` div it
			     is not, and Svelte rejects the placement. -->
				{@const replaceButton = (
					label: string,
					kbd: string | null,
					action: () => void
				): ComponentProps<typeof IconToggle> => ({
					class: REPLACE_BTN,
					label,
					kbd,
					disabled: find.findReplaceDisabled,
					onclick: action
				})}
				<!-- The ROW. The id rides on the wrapper above, which is what the
		     chevron's `aria-controls` names. -->
				<div class="ed-row ed-gap">
					<span class="ed-lead" aria-hidden="true"
						><ReplaceIcon class="ed-ic ed-dim"></ReplaceIcon></span
					>
					<!-- The replace half, same component and the same single channel as
			     the find field above: one-way `value` seeds the input, `oninput`
			     is the only writer. `bind:value` here would write
			     `find.findReplaceTerm` a second time and skip `setReplaceTerm`'s
			     latch guard and its push into the extension, leaving the store
			     and the search plugin to agree only because the two writes happen
			     to carry the same string. `ed-grow` rides on the `class` prop
			     because the field is the flexible one in this row, and
			     `TextField`'s default is `ed-in` alone. -->
					<TextField
						id={replaceInputId}
						label="Replace with"
						value={find.findReplaceTerm}
						placeholder="Replace…"
						attrs={PLAIN_TEXT_INPUT_ATTRS}
						class="ed-in ed-grow"
						oninput={(value) => find.setReplaceTerm(value)}
						onkeydown={(e) => findInputKeys(e, true)}
					/>
					<!-- `IconToggle` with an `iconContent` snippet and NO `pressed` — the
			     component's documented "not a toggle" mode, so `aria-pressed` and
			     `class:is-on` are both correctly absent.

			     **NO `onkeydown`, and that is the invariant the `kbd="Enter"`
			     chip depends on.** Enter's activation of a `<button>` is the
			     DEFAULT ACTION of the keydown, so cancelling the keydown
			     cancels the click — and a handler meant to keep
			     `findInputKeys` out of it guarded nothing, because the
			     replace FIELD is a SIBLING and could never have seen that
			     keydown. It made the advertised shortcut the one way to
			     reach a control that Space still activated. The rule for
			     every button in the module: to take Enter away from a
			     button, take it out of the tab order — `disabled`, which
			     this button already models. -->
					<IconToggle {...replaceButton(replaceOneLabel, 'Enter', () => find.replaceCurrent())}>
						{#snippet iconContent()}Replace{/snippet}
					</IconToggle>
					<IconToggle {...replaceButton(replaceAllLabel, null, () => find.replaceAll())}>
						{#snippet iconContent()}Replace all{/snippet}
					</IconToggle>
				</div>
			{/if}
		</div>
	{/if}
</PanelShell>
