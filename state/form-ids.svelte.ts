// Per-instance DOM id allocation for the editor's forms (the link dialog, the
// image-alt dialog, the find bar, the slash popup's row descriptions).
//
// The forms had each grown their own copy of a module-level counter, an
// `onMount` assignment, and a `prefix` string — with the rationale comment
// written three different times. It lives here so the hydration-safety rule is
// stated once.
//
// WHY onMount and not init: a counter read at render time drifts across SSR
// requests on a long-lived server, so the server HTML and the client's first
// render would disagree on the id. `Math.random()` mismatches the same way. The
// contract is therefore: SSR and the first client render both see `null` (ids
// omitted, and the inputs carry a plain `aria-label` instead), and each mounted
// instance then takes a unique id. Co-mounted editors can never share one, and
// there is no duplicate-id frame.
//
// The module had two other id mechanisms, and this is the third — so the
// argument above is now applied at all three:
//
//   - `SlashCommandList.svelte` carries its own module counter, incremented at
//     COMPONENT INIT, for `sc-desc-N`.
//   - `code-block-highlight.ts` carries a third, `code-lang-list-N`, assigned
//     imperatively to the menu element.
//
// Both are safe TODAY for one reason neither states: the surfaces that use them
// are mounted imperatively via Svelte's `mount()` from a tiptap plugin, so they
// never exist during SSR. That is a fact about the CALLER, not about the
// mechanism — so a ported host that rendered either surface through a normal
// component tree would get a server/client id mismatch, and nothing would say
// why. Both now go through this helper, which makes the safety a property of the
// allocation rather than of the call site. `fence-blank.test.ts`-style coverage
// is not needed for the migration itself; what is needed is that there is ONE
// mechanism left to reason about.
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
 * an id on it. It used to read a module counter and write `code-lang-list-N`,
 * which is the init-time shape this file's header explains is unsafe under SSR —
 * safe there only because the menu is created imperatively from a tiptap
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
