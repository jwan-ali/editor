<script lang="ts">
	/**
	 * One always-mounted polite live region: the caller renders it
	 * unconditionally and lets `message` go empty, so a region and its text
	 * never enter the a11y tree in the same frame.
	 *
	 * `srOnly = false` means "this component does not hide it", NOT "visible" —
	 * ask what hides it before passing `false`. See
	 * docs/details/editor-announcements.md.
	 */
	let {
		message = '',
		class: className = '',
		srOnly = true
	}: {
		/** The text to announce. Empty (or omitted) leaves the region silent. */
		message?: string;
		/** Extra classes beside `ed-sr-only`. `ed-count` is the one caller. */
		class?: string;
		/** `false` for a region this component does NOT hide — the find counter.
		 * Not a promise that it is visible; see the `srOnly` section above. */
		srOnly?: boolean;
	} = $props();
</script>

<span class="{srOnly ? 'ed-sr-only ' : ''}{className}" aria-live="polite" aria-atomic="true"
	>{message}</span
>
