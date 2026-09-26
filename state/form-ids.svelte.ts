// Per-instance DOM id allocation for the editor's forms (the link dialog, the
// image-alt dialog, the find bar).
//
// The three components had each grown their own copy of a module-level
// counter, an `onMount` assignment, and a `prefix` string — with the rationale
// comment written three different times. It lives here so the hydration-safety
// rule is stated once.
//
// WHY onMount and not init: a counter read at render time drifts across SSR
// requests on a long-lived server, so the server HTML and the client's first
// render would disagree on the id. `Math.random()` mismatches the same way. The
// contract is therefore: SSR and the first client render both see `null` (ids
// omitted, and the inputs carry a plain `aria-label` instead), and each mounted
// instance then takes a unique id. Co-mounted editors can never share one, and
// there is no duplicate-id frame.

import { onMount } from 'svelte';

let uidCounter = 0;

/**
 * Allocate a unique id prefix for one mounted component, plus derived ids for
 * its sub-elements.
 *
 * ```ts
 * const ids = createFormIds('ed-link');
 * // ids.uid        → 'ed-link-1' after mount (null before)
 * // ids.id('url')  → 'ed-link-1-url' (undefined before mount)
 * ```
 */
export function createFormIds(prefix: string) {
	let uid = $state<string | null>(null);
	onMount(() => {
		uid = `${prefix}-${++uidCounter}`;
	});
	return {
		get uid() {
			return uid;
		},
		/** `undefined` before mount, so the attribute is simply omitted. */
		id: (suffix: string) => (uid ? `${uid}-${suffix}` : undefined)
	};
}
