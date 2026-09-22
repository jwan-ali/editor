<script lang="ts">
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

	function findInputKeys(e: KeyboardEvent, replace: boolean) {
		if (e.key === 'Enter' && e.shiftKey && !replace) {
			e.preventDefault();
			find.stepFind(-1);
		} else if (e.key === 'Enter') {
			e.preventDefault();
			if (replace) find.replaceCurrent();
			else find.stepFind(e.shiftKey ? -1 : 1);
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
	<!-- Span keeps the tooltip discoverable while disabled: `disabled`
	     suppresses pointer events on the button itself, so data-tip lives on
	     the wrapper (same pattern as Toolbar's toolButton). -->
	<span class="ed-tbc" data-tip={label}>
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
	</span>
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
				aria-invalid={find.findPatternError}
				autocomplete="off"
				autocapitalize="off"
				autocorrect="off"
				spellcheck="false"
				class="ed-in"
				oninput={(e) => {
					// Explicit event value (not the bound state): the binding
					// flushes async, so reading findTerm here risks the
					// previous keystroke. Debounced: a large document must
					// not pay a full scan per keystroke.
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
		     a span that mounts per keystroke is announced unreliably. -->
		<span
			class="ed-count"
			class:ed-miss={find.findTotal === 0}
			aria-live="polite"
			aria-atomic="true"
		>
			{#if find.findPatternError}Invalid regex{:else if find.findTotal > 0}{find.findIndex +
					1}/{find.findTotal}{:else if find.findTerm}No results{:else}&nbsp;{/if}
		</span>
	</div>
	<!-- No id (two editors on one page could co-mount): the live-region
	     count above already announces "Invalid regex", so this visible hint
	     needs only role="alert", not an aria-describedby target. -->
	{#if find.findPatternError}
		<p class="ed-form-err" role="alert">That pattern is not a valid regular expression.</p>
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
		<span class="ed-tbc" data-tip="Previous match" data-kbd="Shift+Enter">
			<button
				type="button"
				class="ed-btn ed-btn--icon ed-btn--ghost"
				aria-label="Previous match"
				aria-keyshortcuts="Shift+Enter"
				disabled={find.findTotal === 0}
				onclick={() => find.stepFind(-1)}
			>
				<ArrowUp class="ed-ic" aria-hidden="true"></ArrowUp>
			</button>
		</span>
		<span class="ed-tbc" data-tip="Next match" data-kbd="Enter">
			<button
				type="button"
				class="ed-btn ed-btn--icon ed-btn--ghost"
				aria-label="Next match"
				aria-keyshortcuts="Enter"
				disabled={find.findTotal === 0}
				onclick={() => find.stepFind(1)}
			>
				<ArrowDown class="ed-ic" aria-hidden="true"></ArrowDown>
			</button>
		</span>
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
				oninput={(e) => find.setReplaceTerm(e.currentTarget.value)}
				onkeydown={(e) => findInputKeys(e, true)}
			/>
			<span class="ed-tbc" data-tip="Replace current match" data-kbd="Enter">
				<button
					type="button"
					class="ed-btn ed-btn--find"
					disabled={find.findTotal === 0}
					aria-label="Replace current match"
					onclick={() => find.replaceCurrent()}
				>
					Replace
				</button>
			</span>
			<span class="ed-tbc" data-tip="Replace all matches">
				<button
					type="button"
					class="ed-btn ed-btn--find"
					disabled={find.findTotal === 0}
					aria-label="Replace all matches"
					onclick={() => find.replaceAll()}
				>
					Replace all
				</button>
			</span>
		</div>
	{/if}
</div>
