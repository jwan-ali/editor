<script lang="ts">
	import Editor from '../Editor.svelte';
	import type { EditorHandle } from '../types';
	import type { EffectLog } from './effect-log';

	// A host that drives the editor from a value, and collects the refusals it is told about.
	let { log }: { log: EffectLog } = $props();
	let handle = $state.raw<EditorHandle>();
	let value = $state('');
	let readonly = $state(false);
	let errors = $state.raw<string[]>([]);

	export function load(next: string) {
		value = next;
	}
	export function setReadonly(next: boolean) {
		readonly = next;
	}

	$effect(() => {
		if (!handle) return;
		log.runs++;
		handle.setValue(value);
	});
</script>

<Editor
	{readonly}
	onready={(ready) => (handle = ready)}
	oncontenterror={(message) => {
		errors = [...errors, message];
		log.errors = errors;
	}}
/>
