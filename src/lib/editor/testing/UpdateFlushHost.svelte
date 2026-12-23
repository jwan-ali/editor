<script lang="ts">
	import { onDestroy } from 'svelte';
	import Editor from '../Editor.svelte';
	import type { EditorFns } from '../types';
	import type { FlushLog } from './flush-log';

	let { log, debounce = 0 }: { log: FlushLog; debounce?: number } = $props();
	let id = $state('a');
	let shown = $state(true);
	let fns: EditorFns | undefined;

	export function open(next: string) {
		id = next;
	}
	export function close() {
		shown = false;
	}

	onDestroy(() => (log.onDestroyJSON = fns?.getJSON()));
</script>

{#if shown}
	{#key id}
		<Editor
			onReady={(ready) => {
				fns = ready;
				log.fns = ready;
			}}
			onUpdate={(markdown) => log.saves.push([id, markdown])}
			onUpdateDebounceMs={debounce}
		/>
	{/key}
{/if}
