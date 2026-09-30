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
	import { PLAIN_TEXT_INPUT_ATTRS } from '../constants';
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
	const errorId = $derived(formIds.id('error'));

	// Navigation/replace buttons share one disabled state (no results).
	const navDisabled = $derived(find.findTotal === 0 || find.findPatternError);
	// The icon-button chrome, named once: it was written out four times.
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
	<TipWrap tip={label} {kbd} disabled={navDisabled} {label}>
		<button
			type="button"
			class={GHOST_BTN}
			aria-label={label}
			disabled={navDisabled}
			onclick={action}
		>
			<Icon class="ed-ic" aria-hidden="true"></Icon>
		</button>
	</TipWrap>
{/snippet}

<PanelShell {panel} role="dialog" label="Find and replace" extraClass="ed-panel--find">
	<div class="ed-row ed-gap">
		<span class="ed-lead" aria-hidden="true"><Search class="ed-ic ed-dim"></Search></span>
		<div class="ed-findbox ed-grow">
			<input
				bind:this={find.findInput}
				bind:value={find.findTerm}
				placeholder="Find…"
				aria-label="Find"
				aria-invalid={find.findPatternError ? true : undefined}
				aria-describedby={find.findPatternError ? errorId : undefined}
				{...PLAIN_TEXT_INPUT_ATTRS}
				class="ed-in"
				oninput={(e) => {
					// Two writers, two directions — both required:
					// `bind:value` above owns state → DOM (seeding the term from
					// the selection on open, clearing it on close), and this
					// handler owns DOM → state + the extension sync. The bound
					// setter is a bare state write (see `find.svelte.ts`), so
					// dropping this would silently desync the extension with no
					// error. Read `e.currentTarget.value`, not the bound state:
					// the binding flushes async, so the state can still be the
					// previous keystroke. Debounced — a large document must not
					// pay a full scan per keystroke.
					find.findTerm = e.currentTarget.value;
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
		     min-width on .ed-count. -->
		<span
			class="ed-count"
			class:ed-miss={find.findTotal === 0}
			aria-live="polite"
			aria-atomic="true"
		>
			{#if find.findPatternError}{:else if find.findTotal > 0}{find.findIndex +
					1}/{find.findTotal}{:else if find.findTerm}No results{/if}
		</span>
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
				<button
					type="button"
					class={GHOST_BTN}
					class:is-on={find.findReplaceOpen}
					aria-label={replaceLabel}
					aria-pressed={find.findReplaceOpen}
					data-tip={replaceLabel}
					onclick={() => (find.findReplaceOpen = !find.findReplaceOpen)}
				>
					{#if find.findReplaceOpen}
						<ChevronUp class="ed-ic" aria-hidden="true"></ChevronUp>
					{:else}
						<ChevronDown class="ed-ic" aria-hidden="true"></ChevronDown>
					{/if}
				</button>
			</span>
		{/if}
		<span class="ed-grow" aria-hidden="true"></span>
		<!-- No aria-keyshortcuts here: Enter/Shift+Enter step only while focus
		     is in the find inputs (findInputKeys) — advertising them as button
		     shortcuts would imply they work globally. -->
		{@render stepper('Previous match', 'Shift+Enter', ArrowUp, () => find.stepFind(-1))}
		{@render stepper('Next match', 'Enter', ArrowDown, () => find.stepFind(1))}
		<span aria-hidden="true" class="ed-sep ed-sep--tight"></span>
		<button
			type="button"
			class={GHOST_BTN}
			aria-label="Close find and replace"
			aria-keyshortcuts="Escape"
			data-tip="Close"
			data-kbd="Esc"
			onclick={closeFindBar}
		>
			<X class="ed-ic" aria-hidden="true"></X>
		</button>
	</div>
	{#if !readonly && find.findReplaceOpen}
		<div class="ed-row ed-gap">
			<span class="ed-lead" aria-hidden="true"
				><ReplaceIcon class="ed-ic ed-dim"></ReplaceIcon></span
			>
			<input
				bind:value={find.findReplaceTerm}
				placeholder="Replace…"
				aria-label="Replace with"
				{...PLAIN_TEXT_INPUT_ATTRS}
				class="ed-in ed-grow"
				oninput={(e) => {
					// Same two-writer split as the find input above:
					// `bind:value` owns state → DOM, this owns DOM → state +
					// the extension sync, and reads the event value because the
					// binding flush is async.
					find.setReplaceTerm(e.currentTarget.value);
				}}
				onkeydown={(e) => findInputKeys(e, true)}
			/>
			<TipWrap
				tip="Replace current match"
				kbd="Enter"
				disabled={navDisabled}
				label="Replace current match"
			>
				<button
					type="button"
					class="ed-btn ed-btn--find"
					disabled={navDisabled}
					aria-label="Replace current match"
					onclick={() => find.replaceCurrent()}
				>
					Replace
				</button>
			</TipWrap>
			<TipWrap tip="Replace all matches" disabled={navDisabled} label="Replace all matches">
				<button
					type="button"
					class="ed-btn ed-btn--find"
					disabled={navDisabled}
					aria-label="Replace all matches"
					onclick={() => find.replaceAll()}
				>
					Replace all
				</button>
			</TipWrap>
		</div>
	{/if}
</PanelShell>
