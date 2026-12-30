<script lang="ts">
	import { Button } from '@ja/ui';
	import type { Component } from 'svelte';
	import type { MenuAction } from '../menu-actions';

	// The button of the text bubble and of the table bubbles. Without its wrapper: the text bubble
	// puts each in a `TipWrap`, because it can be disabled, and the table's cannot.
	let {
		action,
		label,
		pressed = undefined,
		disabled = false,
		/** Bound to a capital letter, because Svelte takes a lowercase tag for an HTML element. */
		icon: Icon = undefined,
		iconClass = '',
		dataTip = undefined,
		onclick
	}: {
		action: Pick<MenuAction, 'id' | 'label' | 'danger' | 'icon'>;
		/** The name. It stays the same while the button shows "Copied". */
		label: string;
		/** `undefined` means "not a toggle" and renders no `aria-pressed`. */
		pressed?: boolean;
		disabled?: boolean;
		/** Rendered INSTEAD of `action.icon` — the copy confirmation's check. */
		icon?: Component;
		iconClass?: string;
		/** The tip, for a button without a `TipWrap`, which brings its own. */
		dataTip?: string;
		onclick: () => void;
	} = $props();
</script>

<!-- `is-on` is load-bearing, not decoration: NO stylesheet keys off
     `aria-pressed`, so without it a `pressed` toggle announces its state to
     assistive tech and shows nothing to everyone else. `a11y.dom.test.ts` fences
     both halves of that pair module-wide. -->
<Button
	variant="ghost"
	size="sm"
	type="button"
	class={['ed-cmb', pressed && 'is-on', action.danger && 'ed-danger']}
	aria-label={label}
	aria-pressed={pressed}
	data-tip={dataTip}
	{disabled}
	{onclick}
>
	{#if Icon}
		<Icon class="ed-ic {iconClass}" aria-hidden="true" />
	{:else if typeof action.icon === 'function'}
		<!-- Guarded, because this prop is host data: a JS host that passes a
		     string id (or any non-component) would otherwise throw inside the
		     render and take the whole floating surface with it. A dropped glyph
		     is the failure the module can afford. -->
		<action.icon class="ed-ic {iconClass}" aria-hidden="true"></action.icon>
	{:else}
		<span class="ed-cmb-text">{label}</span>
	{/if}
</Button>
