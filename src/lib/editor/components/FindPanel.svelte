<script lang="ts">
	import { Button, claimEscape } from '@ja/ui';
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
	import {
		BUTTON_PROPS,
		FIND_CONTROL_LABELS,
		FIND_PANEL_LABEL,
		hostLabel,
		PLAIN_TEXT_INPUT_ATTRS
	} from '../constants';
	import type { EditorLabels, FindControlLabelId } from '../types';
	import LiveRegion from './LiveRegion.svelte';
	import PanelShell from './PanelShell.svelte';
	import IconToggle from './IconToggle.svelte';
	import { useLabels } from '../labels-context';
	const { messages } = useLabels();

	let {
		panel,
		find,
		readonly,
		closeFindBar,
		label = FIND_PANEL_LABEL,
		labels
	}: {
		panel: PanelState;
		find: FindState;
		readonly: boolean;
		closeFindBar: () => void;
		/** The dialog's accessible name (`EditorProps.labels.find`). */
		label?: string;
		/** The bar's CONTROL names and placeholders
		 * (`EditorProps.labels.findControls`). */
		labels?: EditorLabels;
	} = $props();
	// Component scope, never inside a `$derived`: `createFormIds` allocates
	// `$state` and registers an `onMount`, so a derived calling it re-registered
	// the hook on every evaluation and returned ids that were never wired. One
	// allocator per panel, so a field's `id`, its label and the `errorId` its
	// `aria-describedby` names cannot come from two generators. See
	// `state/form-ids.svelte.ts`.
	const formIds = createFormIds('ed-find');
	// Two field ids: `TextField` renders the `<label for>` that pairs with each.
	const inputId = $derived(formIds.id('input'));
	const replaceInputId = $derived(formIds.id('replace-input'));
	const errorId = $derived(formIds.id('error'));
	// The fold's target, from the same allocator: the chevron's `aria-controls`
	// cannot point at an id another generator owns.
	const replaceRowId = $derived(formIds.id('replace-row'));

	/** One control's name — the host override for the key, else the module
	 * default; read during render like every other optional prop. */
	const controlName = (id: FindControlLabelId): string =>
		hostLabel(labels?.findControls, FIND_CONTROL_LABELS, id);

	/** The counter's text: the numbers come from the store, the miss WORD from the
	 * control table (the store holds no labels). `idle`, `pending` and `error`
	 * stay blank — only `miss` has something to say that is not a count. */
	const countMessage = $derived(
		find.findCountState === 'miss' ? controlName('noResults') : find.findCountLabel
	);
	/** The same, as words: a screen reader reads "1/3" as a fraction or a slash. */
	const spokenCount = $derived.by(() => {
		const position = find.findPosition;
		if (!position) return countMessage;
		return controlName('matchPosition')
			.replace('{index}', String(position.index))
			.replace('{total}', String(position.total));
	});

	// The gates and the counter state are the STORE's answers — this panel never
	// re-combines the input flags into a fifth answer (see `state/find.svelte.ts`).
	// Two control shapes from the shared map, named for the control each is.
	const GHOST_BTN = BUTTON_PROPS.iconGhost.class;
	const REPLACE_BTN = BUTTON_PROPS.find.class;

	function findInputKeys(e: KeyboardEvent, field: 'find' | 'replace') {
		// An IME owns Enter and Escape while composing; the shared guard
		// (`roving.ts#isComposing`) is what every raw keydown here opens with.
		if (isComposing(e)) return;
		if (e.key === 'Enter') {
			e.preventDefault();
			// Shift+Enter is "previous" in BOTH fields, so the shift test precedes
			// the `replace` split; and the gates are the ones the buttons render.
			if (e.shiftKey) {
				if (!find.findStepDisabled) find.stepFind(-1);
			} else if (field === 'replace') {
				if (!find.findReplaceDisabled) find.replaceCurrent();
			} else if (!find.findStepDisabled) {
				find.stepFind(1);
			}
		} else if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			claimEscape(e);
			closeFindBar();
		}
	}
</script>

<!-- ONE named object, like `Toolbar.svelte`'s `toolButton`: `active` and
     `disabled` are adjacent booleans, so a positional site can swap them. -->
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
	// The unavailable REASON rides in the tip, never in the name (WCAG 2.5.3).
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
		iconClass="ed-ic ed-ic--sm"
		onclick={action}
	/>
{/snippet}

<!-- The two match steppers: no `kbd` parameter, because the find input owns
     Enter and Shift+Enter and the steppers bind nothing. -->
{#snippet stepper(label: string, Icon: Component, action: () => void)}
	<!-- No `pressed` — `IconToggle`'s "not a toggle" mode. -->
	<IconToggle
		class={GHOST_BTN}
		{label}
		icon={Icon}
		onclick={action}
		disabled={find.findStepDisabled}
		reason={find.findStepReason ?? undefined}
	/>
{/snippet}

<PanelShell {panel} role="dialog" {label} extraClass="ed-panel--find">
	<div class="ed-row ed-gap">
		<span class="ed-lead" aria-hidden="true"><Search class="ed-ic ed-dim"></Search></span>
		<div class="ed-findbox ed-grow">
			<!-- `TextField`, so the label and the `aria-describedby` target come
			     from this panel's own id allocator. -->
			<TextField
				id={inputId}
				label={controlName('find')}
				bind:input={find.findInput}
				value={find.findTerm}
				placeholder={controlName('findPlaceholder')}
				attrs={PLAIN_TEXT_INPUT_ATTRS}
				invalid={find.findPatternUnusable}
				describedBy={find.findPatternUnusable ? errorId : undefined}
				oninput={(value) => {
					// The ONE writer: the store is written here only. The event value,
					// debounced, so a large document pays one scan per pause.
					find.findTerm = value;
					find.applyFindTermDebounced();
				}}
				onkeydown={(e) => findInputKeys(e, 'find')}
			/>
			<!-- A NAMED group: three `aria-pressed` toggles read as unrelated
			     siblings inside the dialog without one. -->
			<span class="ed-row ed-findopts" role="group" aria-label={controlName('findOptions')}>
				{@render findToggle({
					Icon: CaseSensitive,
					label: controlName('matchCase'),
					active: find.findCaseSensitive,
					action: () => find.toggleFindOption('case')
				})}
				{@render findToggle({
					Icon: WholeWord,
					label: controlName('wholeWord'),
					active: find.findWholeWord,
					disabled: find.findRegex,
					action: () => find.toggleFindOption('word'),
					reason: find.findRegex ? controlName('wholeWordUnavailable') : undefined
				})}
				{@render findToggle({
					Icon: Regex,
					label: controlName('regex'),
					active: find.findRegex,
					action: () => find.toggleFindOption('regex')
				})}
			</span>
		</div>
		<span class="ed-count{find.findCountState === 'miss' ? ' ed-miss' : ''}" aria-hidden="true"
			>{countMessage}</span
		>
		<!-- Always mounted (a region that mounts with its text is announced
		     unreliably) and empty while `pending`, so the count speaks once the
		     debounced commit lands. -->
		<LiveRegion message={spokenCount} />
	</div>
	<!-- Per-instance id from `createFormIds`; the alert names it, the count region stays empty. -->
	{#if find.findPatternUnusable}
		<!-- Two sentences: an over-long pattern is never compiled, so "invalid"
		     would be a false claim. -->
		<p id={errorId} class="ed-form-err" role="alert">
			{find.findPatternTooLong ? messages.findPatternTooLong : messages.findInvalidPattern}
		</p>
	{/if}
	<!-- The replace-all outcome. `role="status"` on a paragraph that mounts with
	     its message is the documented exception to the always-mounted rule: the
	     user just pressed the button. Not folded into the counter, which is
	     `aria-atomic` and would re-read it on the next keystroke. -->
	{#if find.replaceOutcome}
		<p class="ed-form-hint ed-findoutcome" role="status">{find.replaceOutcome}</p>
	{/if}
	<!-- A separate row, because a control inside the `role="status"` paragraph
	     would be announced as part of the message. Gated on `canUndoReplaceAll`,
	     never on the sentence: that is a fact about the past, the button is a
	     promise about the history stack. -->
	{#if find.canUndoReplaceAll}
		<!-- The toolbar already has an `Undo`, so the NAME is distinct while the
		     visible word stays short. ONE value behind both, via `{@const}`. -->
		{@const undoReplaceAllLabel = controlName('undoReplaceAll')}
		<div class="ed-row ed-gap ed-findoutcome">
			<Button
				type="button"
				{...BUTTON_PROPS.compact}
				aria-label={undoReplaceAllLabel}
				data-tip={undoReplaceAllLabel}
				onclick={() => find.undoReplaceAll()}
			>
				{controlName('undoVisible')}
			</Button>
		</div>
	{/if}
	<!-- Match navigation is mode-agnostic (readonly users step through
	     results with Enter too); only the replace fold is edit-only. -->
	<div class="ed-row ed-gap">
		{#if !readonly}
			{@const replaceLabel = controlName('toggleReplace')}
			<span class="ed-lead">
				<!-- A DISCLOSURE, not a toggle: `expanded` renders `aria-expanded`
				     instead of `aria-pressed`, with `aria-controls` naming the
				     always-mounted region below — so the IDREF resolves in both states. -->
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
		<!-- Neither `aria-keyshortcuts` nor the `kbd` chip: Enter/Shift+Enter only
		     step while focus is in the inputs. Close below declares both, correctly. -->
		{@render stepper(controlName('previous'), ArrowUp, () => find.stepFind(-1))}
		{@render stepper(controlName('next'), ArrowDown, () => find.stepFind(1))}
		<span aria-hidden="true" class="ed-sep ed-sep--tight"></span>
		<!-- `IconToggle` with no `pressed` — its "not a toggle" mode — so the
		     `kbd` chip and `aria-keyshortcuts` come from the shared seams. -->
		<IconToggle
			class={GHOST_BTN}
			label={controlName('closeName')}
			tip={controlName('close')}
			kbd="Esc"
			ariaKeyShortcuts="Escape"
			icon={X}
			iconClass="ed-ic"
			onclick={closeFindBar}
		/>
	</div>
	{#if !readonly}
		<!--
			Always mounted, so the chevron's `aria-controls` resolves in both
			states; the INPUTS stay conditional, because a mounted input is a
			submitted input and this bar lives inside the host's own form.

			`hidden` on a plain `div`, not on `.ed-row`: the row's own
			`display: flex` would beat the UA's `[hidden] { display: none }`.
		-->
		<div id={replaceRowId} hidden={!find.findReplaceOpen}>
			{#if find.findReplaceOpen}
				<!-- ONE value per control for all three attributes it reaches
				(`tip`, the proxy's `label`, the button's `aria-label`) — see
				`docs/details/editor-accessibility.md`. Declared here because
				`{@const}` must be an immediate child of the block. -->
				{@const replaceOneLabel = controlName('replaceOne')}
				{@const replaceAllLabel = controlName('replaceAll')}
				<!-- ONE prop factory: the pair differs only in label, `kbd` chip
				and action. The chip is on the single replace only — the steppers
				above withhold theirs because their binding is input-scoped. -->
				{@const replaceButton = (
					label: string,
					kbd: string | null,
					action: () => void
				): ComponentProps<typeof IconToggle> => ({
					class: REPLACE_BTN,
					variant: BUTTON_PROPS.find.variant,
					label,
					kbd,
					disabled: find.findReplaceDisabled,
					// The unavailable REASON, when there is one — a host wired
					// without the extension's replace command. `null` for the
					// ordinary "no matches yet" refusal, which the counter explains.
					reason: find.findReplaceReason ?? undefined,
					onclick: action
				})}
				<!-- The ROW; the id that `aria-controls` names rides on the wrapper. -->
				<div class="ed-row ed-gap">
					<span class="ed-lead" aria-hidden="true"
						><ReplaceIcon class="ed-ic ed-dim"></ReplaceIcon></span
					>
					<!-- One-way `value` + `oninput`, deliberately not `bind:value`:
					     a binding would bypass `setReplaceTerm`'s latch guard and its
					     push into the extension. -->
					<TextField
						id={replaceInputId}
						label={controlName('replaceWith')}
						value={find.findReplaceTerm}
						placeholder={controlName('replacePlaceholder')}
						attrs={PLAIN_TEXT_INPUT_ATTRS}
						class="ed-in ed-grow"
						oninput={(value) => find.setReplaceTerm(value)}
						onkeydown={(e) => findInputKeys(e, 'replace')}
					/>
					<!-- No `onkeydown`, which is the invariant the `kbd="Enter"` chip
					     depends on: cancelling the keydown cancels the button's own
					     activation. To take Enter away, take it out of the tab order. -->
					<IconToggle {...replaceButton(replaceOneLabel, 'Enter', () => find.replaceCurrent())}>
						{#snippet iconContent()}{controlName('replaceVisible')}{/snippet}
					</IconToggle>
					<IconToggle {...replaceButton(replaceAllLabel, null, () => find.replaceAll())}>
						{#snippet iconContent()}{controlName('replaceAllVisible')}{/snippet}
					</IconToggle>
				</div>
			{/if}
		</div>
	{/if}
</PanelShell>
