// For tests: are the roles nested correctly? It reads the RENDERED tree, because a role can come
// from a prop or a spread. Not named `*.test.ts`, so that several tests can import it.

/** The composite container roles: a container that OWNS widgets rather than
 * being one. `group` is deliberately absent — a `role="group"` is allowed to
 * sit between a toolbar and its buttons (that is what it is for), and treating
 * it as composite is what makes a reader report correct code. */
const COMPOSITE = new Set(["toolbar", "radiogroup", "menu", "tablist"]);

/** The widget roles a composite owns. Native `<button>` counts — `role=button`
 * is its implicit role — and `TipWrap`'s disabled-action proxy span carries it
 * explicitly, so both spellings are read. */
const WIDGET_SELECTOR = 'button, [role="button"], [role="radio"], [role="menuitem"], [role="tab"]';

/**
 * One line per widget with an element between it and its container that has no role. Such a box
 * stops a screen reader from listing the container's widgets.
 *
 * `[]` also when there was nothing to look at, so a caller has to check that there was. See
 * docs/details/editor-audit-lessons.md §4.
 */
export function a11yNestingOffenders(root: ParentNode): string[] {
  const out: string[] = [];
  for (const container of root.querySelectorAll<HTMLElement>("[role]")) {
    const role = container.getAttribute("role");
    if (!role || !COMPOSITE.has(role)) continue;
    for (const widget of container.querySelectorAll<HTMLElement>(WIDGET_SELECTOR)) {
      // Walk from the widget up to, but not past, the container.
      for (let el = widget.parentElement; el && el !== container; el = el.parentElement) {
        const inner = el.getAttribute("role");
        // **Only a box without a role is a defect.** A `role="group"` between a toolbar and its
        // buttons is what a group is for.
        if (inner && inner !== "generic") continue;
        // `className` is not a string on an SVG element.
        const cls = widget.getAttribute("class")?.split(" ")[0];
        // Told apart, because the repair differs: `generic` was written on purpose, `(no role)` was
        // not.
        out.push(
          `${role} → ${inner ?? "(no role)"} → ${widget.tagName.toLowerCase()}${cls ? "." + cls : ""}`,
        );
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
  for (const container of root.querySelectorAll<HTMLElement>("[role]")) {
    const role = container.getAttribute("role");
    if (role && COMPOSITE.has(role) && container.querySelector(WIDGET_SELECTOR)) return true;
  }
  return false;
}
