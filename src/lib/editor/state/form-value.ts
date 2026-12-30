/**
 * Adds a value to the data of the form around `el` when the browser collects it (submit, or
 * `new FormData(form)`), so nothing is serialized while typing. Returns the release.
 *
 * Listening on the root, not the form, follows an editor that is moved.
 */
export function contributeFormValue(
  el: HTMLElement,
  /** The entry, or `null` to add nothing. Read when the form is collected. */
  getEntry: () => { name: string; value: string } | null,
): () => void {
  const listeners = new AbortController();
  el.getRootNode().addEventListener(
    "formdata",
    (event) => {
      if (event.target !== el.closest("form")) return;
      const entry = getEntry();
      if (entry) (event as FormDataEvent).formData.append(entry.name, entry.value);
    },
    { signal: listeners.signal },
  );
  return () => listeners.abort();
}
