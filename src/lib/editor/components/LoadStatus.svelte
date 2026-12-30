<script lang="ts">
	import { Button, Skeleton } from '@ja/ui';
	import { CircleAlert } from '@lucide/svelte';
	import { BUTTON_PROPS } from '../constants';
	import { useLabels } from '../labels-context';
	import type { EditorMount } from '../state/editor-mount.svelte';

	/** What stands in for the document while the editor loads, and when it could not. */
	let { mount, onretry }: { mount: EditorMount; onretry: () => void } = $props();

	const { names } = useLabels();
	const uid = $props.id();
	const detailId = `${uid}-loaderr`;
</script>

{#if mount.state === 'failed'}
	<!-- The row is content, and the region below announces it: a region holding the Retry button
	     would read "The editor failed to load. Retry". The detail is the row's `title` and, for a
	     keyboard or a screen reader, the button's description. -->
	<div class="ed-loadfail" title={mount.failureDetail || undefined}>
		<CircleAlert class="ed-ic" aria-hidden="true"></CircleAlert>
		<span>{names.loadFailed}</span>
		{#if mount.failureDetail}
			<span id={detailId} class="ed-sr-only">{mount.failureDetail}</span>
		{/if}
		<Button
			{...BUTTON_PROPS.compact}
			type="button"
			aria-describedby={mount.failureDetail ? detailId : undefined}
			onclick={onretry}
		>
			{names.retry}
		</Button>
	</div>
{:else if mount.state === 'loading'}
	<div class="ed-skel" aria-hidden="true">
		<Skeleton width="40%" height="var(--space-6)" />
		<Skeleton width="80%" />
		<Skeleton width="60%" />
		<Skeleton width="66%" />
	</div>
{/if}

<!-- Always mounted, with the text conditional: a region that enters the tree with its text
     announces nothing. See docs/details/editor-accessibility.md. -->
<span class="ed-sr-only" role="status" aria-atomic="true"
	>{#if mount.state === 'loading'}{names.loading}{/if}</span
>
<span class="ed-sr-only" role="alert" aria-atomic="true"
	>{#if mount.state === 'failed'}{names.loadFailed}{/if}</span
>
