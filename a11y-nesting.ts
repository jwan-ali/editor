// ---------------------------------------------------------------------------
// TEST UTILITY — not production code, and unreachable from every barrel.
//
// Lives outside `*.test.ts` for the same reason `fence-blank.ts` does: the
// walkers' own `\.test\.ts` skip would exempt it, and `components/a11y.test.ts`
// needs it from a SECOND test file.
//
// It exists because the "are the roles correctly NESTED" question is asked by
// more than one component's test, and a reader copied per file is a reader that
// will disagree between copies — the module's own rule, applied to its own
// instruments.
//
// Nothing here reads module source: it reads the RENDERED tree, because the
// property is about the DOM that ships. A `role` can arrive from a prop, a
// spread, or a `setAttribute` in a `.ts` file, and a source reader would see
// none of those.
// ---------------------------------------------------------------------------

/** The composite container roles: a container that OWNS widgets rather than
 * being one. `group` is deliberately absent — a `role="group"` is allowed to
 * sit between a toolbar and its buttons (that is what it is for), and treating
 * it as composite is what makes a reader report correct code. */
const COMPOSITE = new Set(['toolbar', 'radiogroup', 'menu', 'tablist']);

/** The widget roles a composite owns. Native `<button>` counts — `role=button`
 * is its implicit role — and `TipWrap`'s disabled-action proxy span carries it
 * explicitly, so both spellings are read. */
const WIDGET_SELECTOR = 'button, [role="button"], [role="radio"], [role="menuitem"], [role="tab"]';

/** One string per (container, widget) pair whose path from the widget up to the
 * container passes an element that is not `role="none"` / `presentation`.
 *
 * Returns `[]` for a clean tree, so `expect(...).toEqual([])` is the assertion.
 * Empty is also the answer for a tree with no composite container and for one
 * whose composite owns no widgets — **which is why every caller needs the
 * non-vacuity half**: a reader that never looked and one that found nothing are
 * indistinguishable from outside a green suite (audit lesson §4).
 *
 * The shape it names — `toolbar → generic → button.ed-cmb` — is the one
 * `editor-accessibility.md` records: browsers resolve `role="generic"` by
 * descending, so the practical AT impact is small, but composite-widget
 * navigation (TalkBack/VoiceOver toolbar mode, the JAWS virtual cursor)
 * enumerates a container's OWNED widgets and a generic box in the path stops
 * that enumeration.
 */
export function a11yNestingOffenders(root: ParentNode): string[] {
	const out: string[] = [];
	for (const container of root.querySelectorAll<HTMLElement>('[role]')) {
		const role = container.getAttribute('role');
		if (!role || !COMPOSITE.has(role)) continue;
		for (const widget of container.querySelectorAll<HTMLElement>(WIDGET_SELECTOR)) {
			// Walk from the widget up to, but not past, the container.
			for (let el = widget.parentElement; el && el !== container; el = el.parentElement) {
				const inner = el.getAttribute('role');
				// **Only an UNNAMED box is the defect.** An element carrying any
				// real role is a legitimate labelled bridge — `role="group"`
				// between a toolbar and its buttons is exactly what a group is
				// FOR — so the reader must not report it. Flagging everything that
				// is not `none`/`presentation` makes the fence fire on correct
				// code, and a fence that fires on correct code is grounds for
				// distrusting the next one (§12). So: absent role, or explicitly
				// generic.
				if (inner && inner !== 'generic') continue;
				const cls = widget.className ? '.' + widget.className.split(' ')[0] : '';
				out.push(`${role} → ${inner ?? 'generic'} → ${widget.tagName.toLowerCase()}${cls}`);
				break; // one report per widget names the defect once
			}
		}
	}
	return out;
}

/** Does `root` actually contain a composite container that owns at least one
 * widget? The non-vacuity probe every caller asserts alongside the empty result
 * — without it, "found nothing" and "looked at nothing" are the same answer. */
export function a11yNestingIsExercised(root: ParentNode): boolean {
	for (const container of root.querySelectorAll<HTMLElement>('[role]')) {
		const role = container.getAttribute('role');
		if (role && COMPOSITE.has(role) && container.querySelector(WIDGET_SELECTOR)) return true;
	}
	return false;
}
