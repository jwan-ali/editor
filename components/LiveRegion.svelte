<script lang="ts">
	/**
	 * One always-mounted polite live region. The module states the rule at five
	 * separate sites — a region and its text must not appear in the same frame,
	 * because a live region has to ALREADY EXIST when its content changes or the
	 * change is never announced — and it was spelled out as an attribute set in
	 * four files.
	 *
	 * It is a component rather than a fence because the rule is structural and
	 * already correct everywhere it is written: given the region exists, a
	 * conditional BODY is correct by construction and there is no judgement left
	 * to make. Five identical correct sites are five chances to lose the
	 * `aria-atomic`, and the shared `class` is what makes
	 * `components/a11y.test.ts`'s class fence cover all five at once.
	 *
	 * The empty body is the load-bearing part: a caller renders
	 * `<LiveRegion message={count} />` unconditionally and lets `message` go
	 * empty, which is what keeps the node mounted across the change. `message`
	 * defaults to `''` for the same reason — an omitted prop is an empty
	 * announcement, not a missing region.
	 *
	 * `aria-live="polite"` rather than a `role="status"` parameter: `role="status"`
	 * is `polite` with `aria-atomic="true"` implied, and both of those are what
	 * this already set, so the explicit attributes say what a reader (and a
	 * screen reader's announcement cadence) actually depends on. A caller needing
	 * `role="alert"` for an assertive interruption is a DIFFERENT component —
	 * see the note in `Editor.svelte`'s load-failure row, which mounts its own.
	 *
	 * ## `srOnly`
	 *
	 * A caller can have a region that is ON SCREEN and still live — the find bar's
	 * `.ed-count` and the slash popup's `.sc-live` — and it still belongs here
	 * rather than being spelled at the call site: both of them USED to hand-write
	 * `aria-live="polite" aria-atomic="true"`, and those copies sat OUTSIDE the
	 * `a11y.test.ts` class fence this component's whole argument rests on — the
	 * fence covers the class a shared component emits, so a hand-written sibling
	 * escapes it entirely.
	 *
	 * `srOnly = false` is how a caller says "same region, but it is on screen",
	 * which keeps the rule one implementation. It is a boolean rather than a
	 * `className` composition because `ed-sr-only` is a VISUAL contract (the
	 * clip-rect technique) and a caller must not be able to drop it by editing a
	 * class string.
	 *
	 * **`srOnly={false}` MEANS "not hidden by this component", and that is NOT
	 * the same claim as "visible".** The only caller that uses it — the slash
	 * popup's `.sc-live` — is hidden by a stylesheet selector on its PARENT
	 * WRAPPER (`.sc-pop-wrap .sc-live` in `tokens.css`), so the region stays a
	 * keystroke-announcing live region while reading as visually hidden. That
	 * coupling is fragile and LOAD-BEARING: `tokens.css` says outright that anyone
	 * "simplifying" the selector to a bare `.sc-live` would silently un-hide a
	 * region that announces every keystroke of the slash query, and this prop is
	 * half of that hazard — a caller who passes `srOnly={false}` to mean "visible"
	 * gets a region that announces on every keystroke with nothing on screen to
	 * show for it. Ask what hides it before passing `false`.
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
