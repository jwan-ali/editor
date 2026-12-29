<script lang="ts">
	import { TaskModal } from '@ja/ui';
	import Editor from '../Editor.svelte';
	import type { EditorHandle } from '../types';

	// A TaskModal keeps its body mounted while minimized, so no draft is kept here.
	let {
		initialValue,
		onready
	}: { initialValue: string; onready: (editor: EditorHandle) => void } = $props();

	let open = $state(true);
</script>

<TaskModal bind:open title="Task">
	<Editor {initialValue} {onready} />
</TaskModal>
