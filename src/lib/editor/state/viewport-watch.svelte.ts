import { getViewport } from "../placement";
import { followAnchor } from "./follow-anchor";

/**
 * The viewport's size as state, for a surface that clamps its position in a `$derived`. It listens
 * from construction until `destroy()`, and not from an effect: it is built while its component
 * renders. See docs/details/editor-audit-lessons.md §9.
 */
export function createViewportWatch() {
  const size = $state(getViewport());
  // One reading for both: two could straddle a step of the on-screen keyboard's animation.
  const release = followAnchor(() => Object.assign(size, getViewport()), { scroll: false });
  return {
    get width() {
      return size.width;
    },
    get height() {
      return size.height;
    },
    destroy: release,
  };
}
