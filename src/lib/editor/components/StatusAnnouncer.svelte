<script lang="ts">
	/**
	 * What a status row says to a screen reader. Always mounted, because a region that enters the
	 * page with its text announces nothing, and apart from the row, whose buttons it would read out.
	 * See docs/details/editor-accessibility.md §"The always-mounted live region".
	 */
	let {
		message,
		urgent = false
	}: {
		/** Empty says nothing. */
		message: string;
		/** A failure interrupts; anything else waits its turn. */
		urgent?: boolean;
	} = $props();
</script>

<span class="ed-sr-only" role="status" aria-atomic="true">{urgent ? '' : message}</span>
<span class="ed-sr-only" role="alert" aria-atomic="true">{urgent ? message : ''}</span>
