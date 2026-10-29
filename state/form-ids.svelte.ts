// Per-instance DOM id allocation for the editor's forms (the link dialog, the
// image-alt dialog, the find bar, the slash popup's row descriptions).
//
// WHY onMount and not init: a counter read at render time drifts across SSR
// requests on a long-lived server, so the server HTML and the client's first
// render would disagree on the id. `Math.random()` mismatches the same way. The
// contract is therefore: SSR and the first client render both see `null` (ids
// omitted, and the inputs carry a plain `aria-label` instead), and each mounted
// instance then takes a unique id. Co-mounted editors can never share one, and
// there is no duplicate-id frame.
//
// Every COMPONENT in the module applies the argument above, including the slash
// popup: `SlashCommandList.svelte` allocates its row-description ids here, so
// being mounted with `mount()` rather than from a template costs it nothing (a
// `mount()`ed component still runs `onMount`).
//
// The one surface that cannot use it is `code-block-highlight.ts`'s language
// menu: it is not a component, so it has no `onMount` and takes its id from
// `nextFormUid` below. That one is safe under SSR today only because the menu
// is created imperatively from a tiptap plugin and never exists during SSR — a
// fact about the CALLER, not about the mechanism — which is why the exception
// is named here rather than silent.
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

/**
 * The same allocation, for a surface that is NOT a component and so has no
 * `onMount` to hang it on.
 *
 * `code-block-highlight.ts` builds its language menu element directly and needs
 * an id on it, so it takes the id from the module that owns the sequence. A local
 * counter is the init-time shape this file's header explains is unsafe under SSR
 * — safe there only because the menu is created imperatively from a tiptap
 * extension hook. This takes the id EXPLICITLY from the caller, so the decision
 * is visible at the site that makes it rather than hidden in a counter, and
 * `nextFormUid` is the one place the sequence advances.
 *
 * The caller is then responsible for uniqueness, which is the same contract
 * `createFormIds` meets by being per-instance. That trade is deliberate: an
 * imperative surface has no instance to hang a hook on, and an id it cannot
 * scope is better than a mechanism whose safety depends on where it is called.
 */
export function nextFormUid(prefix: string): string {
	return `${prefix}-${++uidCounter}`;
}
