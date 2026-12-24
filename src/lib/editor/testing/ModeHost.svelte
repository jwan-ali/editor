<script lang="ts">
	import { untrack } from 'svelte';
	import Editor from '../Editor.svelte';
	import type { EditorProps } from '../types';

	let { initial }: { initial: EditorProps } = $props();
	let current = $state.raw(untrack(() => initial));

	export function set(patch: EditorProps) {
		current = { ...current, ...patch };
	}
</script>

<form>
	<Editor {...current} />
</form>
