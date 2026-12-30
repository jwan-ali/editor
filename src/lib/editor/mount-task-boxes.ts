// Task checkboxes outside edit mode: tiptap renders native inputs that stay
// keyboard-focusable when non-editable (Space toggles-then-reverts — a
// confusing flash with no state change). Disable them instead: out of
// tab order, announced dimmed, no flash. Content can arrive later via
// programmatic setValue, so a childList observer covers replacements; edit
// mode never installs it (`redrawNodeViews` hands it fresh, enabled boxes).
export function createTaskBoxLock(
  containerEl: HTMLDivElement | undefined,
  isLocked: () => boolean,
): { sync: () => void; release: () => void } {
  let observer: MutationObserver | null = null;
  const release = () => {
    observer?.disconnect();
    observer = null;
  };
  const sync = () => {
    release();
    if (!isLocked() || typeof MutationObserver === "undefined" || !containerEl) return;
    const disable = () => {
      try {
        for (const box of containerEl.querySelectorAll(
          'ul[data-type="taskList"] input[type="checkbox"]',
        )) {
          (box as HTMLInputElement).disabled = true;
        }
      } catch {
        // Detached root — nothing to disable.
      }
    };
    disable();
    observer = new MutationObserver(disable);
    observer.observe(containerEl, { childList: true, subtree: true });
  };
  return { sync, release };
}
