<script module lang="ts">
	let uidCounter = 0;
</script>

<script lang="ts">
	import { onMount } from 'svelte';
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
	import TipWrap from './TipWrap.svelte';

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
	let uid = $state<string | null>(null);
	onMount(() => {
		uid = `ed-find-${++uidCounter}`;
	});
	const errorId = $derived(uid ? `${uid}-error` : undefined);

	// Navigation/replace buttons share one disabled state (no results).
	const navDisabled = $derived(find.findTotal === 0 || find.findPatternError);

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
	Icon: typeof Search,
	label: string,
	active: boolean,
	disabled: boolean,
	action: () => void
)}
	<!-- Shared wrapper (see TipWrap) so disabled toggles stay keyboard-reachable. -->
	<TipWrap tip={label} {disabled} {label}>
		<button
			type="button"
			class="ed-ftgl"
			class:is-on={active}
			{disabled}
			aria-label={label}
			aria-pressed={active}
			onclick={action}
		>
			<Icon class="ed-ic-s" aria-hidden="true"></Icon>
		</button>
	</TipWrap>
{/snippet}

<div
	class="ed-panel ed-panel--find"
	role="dialog"
	aria-label="Find and replace"
	tabindex="-1"
	use:panel.panelAction
	onkeydown={panel.panelKeys}
>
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
				autocomplete="off"
				autocapitalize="off"
				autocorrect="off"
				spellcheck="false"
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
					find.findRegex ? 'Whole word (unavailable with regex)' : 'Whole word',
					find.findWholeWord,
					find.findRegex,
					() => find.toggleFindOption('word')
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
	<!-- Match navigation is mode-agnostic (readonly users step through
	     results with Enter too); only the replace fold is edit-only. -->
	<div class="ed-row ed-gap">
		{#if !readonly}
			<span class="ed-lead">
				<button
					type="button"
					class="ed-btn ed-btn--icon ed-btn--ghost"
					aria-label="Toggle replace"
					aria-pressed={find.findReplaceOpen}
					data-tip="Toggle replace"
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
		<TipWrap tip="Previous match" kbd="Shift+Enter" disabled={navDisabled} label="Previous match">
			<button
				type="button"
				class="ed-btn ed-btn--icon ed-btn--ghost"
				aria-label="Previous match"
				disabled={navDisabled}
				onclick={() => find.stepFind(-1)}
			>
				<ArrowUp class="ed-ic" aria-hidden="true"></ArrowUp>
			</button>
		</TipWrap>
		<TipWrap tip="Next match" kbd="Enter" disabled={navDisabled} label="Next match">
			<button
				type="button"
				class="ed-btn ed-btn--icon ed-btn--ghost"
				aria-label="Next match"
				disabled={navDisabled}
				onclick={() => find.stepFind(1)}
			>
				<ArrowDown class="ed-ic" aria-hidden="true"></ArrowDown>
			</button>
		</TipWrap>
		<span aria-hidden="true" class="ed-sep ed-sep--tight"></span>
		<button
			type="button"
			class="ed-btn ed-btn--icon ed-btn--ghost"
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
				autocomplete="off"
				autocapitalize="off"
				autocorrect="off"
				spellcheck="false"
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
</div>
