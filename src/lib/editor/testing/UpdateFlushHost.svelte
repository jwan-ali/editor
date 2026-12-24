<script lang="ts">
	import { onDestroy } from 'svelte';
	import Editor from '../Editor.svelte';
	import type { EditorHandle } from '../types';
	import type { FlushLog } from './flush-log';

	let { log, debounce = 0 }: { log: FlushLog; debounce?: number } = $props();
	let id = $state('a');
	let shown = $state(true);
	let fns: EditorHandle | undefined;

	export function open(next: string) {
		id = next;
	}
	export function close() {
		shown = false;
	}

	onDestroy(() => (log.onDestroyJSON = fns?.getValue()));
</script>

{#if shown}
	{#key id}
		<Editor
			onready={(ready) => {
				fns = ready;
				log.fns = ready;
			}}
			onchange={(editor) => log.saves.push([id, editor.getMarkdown()])}
			changeDebounceMs={debounce}
		/>
	{/key}
{/if}
