/**
 * `load` as a function that runs it once and shares the promise. A failure is not kept: a
 * chunk that did not arrive must not disable the feature until the page reloads.
 */
export function retryable<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () =>
    (pending ??= load().catch((error: unknown) => {
      pending = null;
      throw error;
    }));
}
