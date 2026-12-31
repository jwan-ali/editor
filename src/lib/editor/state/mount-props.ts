// The warnings for props that would otherwise fail in silence. Pass each guard the prop itself, from
// an effect: that read is what the effect follows, in production too, where a warning reaches the
// host through `reportDegradation`. See docs/details/editor-shell.md §Mount-only props.

import { DEV } from "esm-env";
import { reportDegradation } from "./defer";

/** Warns once of an `initialValue` that changed after the mount, which reads it. */
export function createInitialValueGuard(mounted: string): (value: string) => void {
  let warned = false;
  return (value) => {
    if (warned || value === mounted) return;
    warned = true;
    reportDegradation(
      "`initialValue` is read once at mount. Changing it after mount has no effect — drive updates via `EditorHandle.setValue` instead.",
    );
  };
}

/** Warns of a `contentMaxHeight` the browser would drop. A fixed value that breaks again warns
 * again; one that stays invalid warns once. */
export function createSizeCapGuard(): (invalid: boolean, value: unknown) => void {
  let warned = false;
  return (invalid, value) => {
    if (DEV && invalid && !warned) {
      reportDegradation(
        `contentMaxHeight ("${value}") is not a usable size cap — the editor keeps its default scroll clamp.`,
      );
    }
    warned = invalid;
  };
}
