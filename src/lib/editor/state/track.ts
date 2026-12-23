/** Register a dependency on a signal whose VALUE is deliberately unused: the
 * `void signal;` idiom, named so it is not deleted as dead code. The read still
 * happens at the call site, in the tracking context. */
export function track(value: unknown): void {
  void value;
}
