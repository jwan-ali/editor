// `<fieldset disabled>` leaves a `contenteditable` alone. See docs/details/editor-public-surface.md.

/**
 * Reports whether a surrounding fieldset disables `probe`, a form control, so `:disabled` follows
 * the browser's rules. Watches the fieldsets around it now. Returns the cleanup.
 */
export function watchFieldsetDisabled(
  probe: HTMLInputElement,
  onChange: (disabled: boolean) => void,
): () => void {
  const read = () => onChange(probe.matches(":disabled"));
  const observer = new MutationObserver(read);
  const around = (el: Element) => el.parentElement?.closest("fieldset");
  for (let fieldset = around(probe); fieldset; fieldset = around(fieldset)) {
    observer.observe(fieldset, { attributeFilter: ["disabled"] });
  }
  read();
  return () => observer.disconnect();
}
