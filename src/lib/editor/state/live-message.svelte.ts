// The text of a live region. It announces a CHANGE, so the same sentence is said again by emptying
// the region first. See docs/details/editor-accessibility.md.

import { createLatch, createTimeout } from "./defer";

export function createLiveMessage() {
  const latch = createLatch();
  let message = $state("");
  const timer = createTimeout();

  /** Which `announce` call owns the armed repaint. A retire is only allowed to
   * drop a sentence that is still its own — see `announce`. */
  let ticket = 0;

  /**
   * Say `next`, in place of what is queued. `''` only clears.
   *
   * Returns a function that takes the sentence back before it is spoken. It touches only its own:
   * another surface may have spoken since.
   */
  function announce(next: string): () => void {
    if (!latch.guard()) return () => {};
    const mine = ++ticket;
    timer.clear();
    message = "";
    if (!next) {
      // Nothing armed, and the blank above is the whole act: a retire here
      // would only be able to cancel someone ELSE's repaint. `mine` above has
      // already superseded every earlier retire, so no second bump is needed.
      return () => {};
    }
    let spoken = false;
    timer.set(() => {
      spoken = true;
      message = next;
    }, 0);
    return () => {
      // Spoken, or superseded by a newer call: the region is not this
      // sentence's to touch any more.
      if (spoken || mine !== ticket) return;
      ticket++;
      timer.clear();
    };
  }

  /** Teardown: drop a pending repaint, blank the region, refuse later writes. */
  function destroy(): void {
    // Bumped so a retire held by a destroyed surface cannot clear a timer the
    // surface's replacement is already using.
    ticket++;
    timer.destroy();
    message = "";
    latch.close();
  }

  return {
    get message() {
      return message;
    },
    announce,
    destroy,
  };
}
