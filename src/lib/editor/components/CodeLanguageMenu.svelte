<script lang="ts">
	import { Check } from '@lucide/svelte';
	import { flushSync, onMount } from 'svelte';
	import { on } from 'svelte/events';
	import { ensureExtraGrammars, languageCatalog } from '../code-grammars';
	import { languageName, type CodeBlockNames, type GroupedLanguageRow } from '../code-languages';
	import { CODE_LANG_MENU_CLASS, EDITOR_OWNER_ATTR } from '../constants';
	import {
		asNode,
		composedActiveElement,
		composedElementFromEvent,
		listenOnVisualViewport,
		setAriaControls,
		syncPortalTheme
	} from '../menu-dom';
	import {
		attachBelowOrFlipAbove,
		clampLeft,
		CODE_LANG_MENU_GAP_PX,
		getViewport,
		scrollItemIntoContainer
	} from '../placement';
	import { handleMenuKeys } from '../roving';
	import { fireAndForget } from '../state/defer';
	import { layoutSize } from '../state/follow-size';
	import { createRafCoalescer } from '../state/raf-coalesce';
	import { track } from '../state/track';

	/**
	 * The code block's language list, mounted by its node view while open: a listbox in the
	 * editor's panel chrome, not a native `<select>`, whose popup ignores page CSS.
	 * See docs/details/editor-code-blocks.md §The node view.
	 */
	let {
		trigger,
		language,
		names,
		onPick,
		onClose
	}: {
		/** The block's language button, which the menu hangs from. */
		trigger: HTMLButtonElement;
		/** The stored id, `''` for detection. */
		language: string;
		names: CodeBlockNames | undefined;
		onPick: (language: string) => void;
		/** Never moves focus itself: Escape has returned it to the button by then, and after Tab
		 * or a press elsewhere it is the browser's to move. */
		onClose: () => void;
	} = $props();

	const uid = $props.id();
	const listId = `${uid}-languages`;

	let panel = $state<HTMLDivElement>();
	let list = $state<HTMLDivElement>();
	let at = $state.raw({ left: 0, top: 0 });
	let catalog = $state.raw(languageCatalog());

	const rows = $derived.by((): GroupedLanguageRow[] => {
		const all: GroupedLanguageRow[] = [
			{ kind: 'item', value: '', label: 'auto', group: 'General' },
			...catalog.rows
		];
		// A language no grammar covers stays pickable.
		if (language && !catalog.labels.has(language)) {
			all.push({ kind: 'item', value: language, label: language, group: 'Other' });
		}
		return all;
	});

	function place() {
		if (!panel) return;
		const { width, height } = layoutSize(panel);
		const button = trigger.getBoundingClientRect();
		const viewport = getViewport();
		at = {
			left: clampLeft(button.right - width, width, viewport.width),
			top: attachBelowOrFlipAbove(button, height, viewport.height, CODE_LANG_MENU_GAP_PX)
		};
	}

	const frame = createRafCoalescer();
	function follow(e: Event) {
		// The list's own scrolling moves nothing.
		const target = asNode(e.target);
		if (target && panel?.contains(target)) return;
		frame.schedule(place);
	}

	$effect(() => {
		track(rows);
		place();
	});
	$effect(() => setAriaControls(trigger, listId));

	onMount(() => {
		const current = list?.querySelector<HTMLElement>('[aria-selected="true"]');
		if (list && current) {
			current.focus({ preventScroll: true });
			scrollItemIntoContainer(list, current);
		}

		let closed = false;
		fireAndForget(
			ensureExtraGrammars().then(() => {
				if (closed) return;
				const focused = composedActiveElement() as HTMLElement | null;
				flushSync(() => (catalog = languageCatalog()));
				// A language saved before its grammar loaded moves into its group, and a node
				// that moves loses focus.
				if (focused && list?.contains(focused)) focused.focus({ preventScroll: true });
			})
		);

		const releaseViewport = listenOnVisualViewport(follow);
		return () => {
			closed = true;
			releaseViewport();
			frame.destroy();
		};
	});

	/** On the panel itself: the editor listens on the wrapper, which a delegated handler would
	 * run after. */
	function keys(node: HTMLDivElement) {
		return on(node, 'keydown', (e) => {
			handleMenuKeys(e, {
				container: list ?? null,
				itemSelector: '.code-lang-opt',
				close: onClose,
				trigger
			});
		});
	}

	function onPressAnywhere(e: Event) {
		const target = composedElementFromEvent(e);
		if (target && (panel?.contains(target) || trigger.contains(target))) return;
		onClose();
	}
</script>

<svelte:document onpointerdowncapture={onPressAnywhere} />
<svelte:window onscrollcapture={follow} onresize={follow} />

<!-- The listbox is the scrolling list, not the panel around it. -->
<div
	bind:this={panel}
	class={['ed-panel ed-panel--menu', CODE_LANG_MENU_CLASS]}
	style:left="{at.left}px"
	style:top="{at.top}px"
	{...{
		[EDITOR_OWNER_ATTR]: trigger.closest('.tiptap')?.getAttribute(EDITOR_OWNER_ATTR) || undefined
	}}
	{@attach (node) => syncPortalTheme(trigger, node)}
	{@attach keys}
>
	<div
		bind:this={list}
		id={listId}
		class="code-lang-list"
		role="listbox"
		aria-label={names?.language || 'Code language'}
	>
		{#each rows as row (row.kind === 'header' ? `group ${row.group}` : `language ${row.value}`)}
			{#if row.kind === 'header'}
				<div class="code-lang-group" role="presentation">
					{names?.[row.group.toLowerCase() as Lowercase<typeof row.group>] || row.group}
				</div>
			{:else}
				{const selected = $derived(row.value === language)}
				<button
					type="button"
					class={['code-lang-opt', selected && 'is-on']}
					role="option"
					tabindex="-1"
					aria-selected={selected}
					onclick={() => onPick(row.value)}
				>
					<Check class="code-lang-ic" aria-hidden="true" />
					<span class="code-lang-opt-label">{languageName(row.value, row.label, names)}</span>
				</button>
			{/if}
		{/each}
	</div>
</div>
