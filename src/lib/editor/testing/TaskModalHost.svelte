<script lang="ts">
	import { TaskModal } from '@ja/ui';
	import Editor from '../Editor.svelte';
	import type { EditorHandle } from '../types';

	// The README's way to keep a draft in a TaskModal, which unmounts its body when minimized.
	let {
		initialValue,
		onready
	}: { initialValue: string; onready: (editor: EditorHandle) => void } = $props();

	let open = $state(true);
	// svelte-ignore state_referenced_locally
	const draft = { json: initialValue };
</script>

{#snippet body()}
	<Editor
		initialValue={draft.json}
		{onready}
		onchange={(editor) => (draft.json = editor.getValue())}
	/>
{/snippet}

<TaskModal bind:open title="Task" {body} />
