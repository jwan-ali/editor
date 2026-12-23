// One always-mounted live region's MESSAGE, as a value: the blank-then-write
// repaint that lets a repeated identical sentence speak twice.
//
// A live region announces a text CHANGE, so re-announcing the same sentence
// means emptying it for one task first. That choreography was written out twice
// — `state/panel.svelte.ts` and `state/context-menu.svelte.ts` — each with its
// own `createTimeout`, its own latch read and its own teardown line. The upload
// status row has a third repaint, but it is a payload envelope with its own
// focus policy rather than a message, so it stays where it is.
//
// See docs/details/editor-accessibility.md.

import { createLatch, createTimeout } from "./defer";

export function createLiveMessage() {
  const latch = createLatch();
  let message = $state("");
  const timer = createTimeout();

  /** Which `announce` call owns the armed repaint. A retire is only allowed to
   * drop a sentence that is still its own — see `announce`. */
  let ticket = 0;

  /**
   * Say `next`, replacing any queued sentence, and return a way to RETIRE it
   * before it speaks.
   *
   * `''` BLANKS without arming a repaint: retiring a message and queueing a
   * repaint that speaks silence are different acts, and the empty string is
   * how a surface retires what it said.
   *
   * The retire is for a surface whose sentence stopped being true between the
   * `announce` and the repaint — `MenuPanel`'s empty catalog filling in. It is
   * SCOPED by ticket, and that is the whole reason it is not a bare `clear()`:
   * the channel is shared, so a retire that ran after another surface had
   * announced would cancel THAT sentence. A retire cancels nothing once its own
   * sentence has spoken, and nothing after a later `announce` has superseded it.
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
