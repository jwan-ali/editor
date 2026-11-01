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

import { createLatch, createTimeout } from './defer';

export function createLiveMessage() {
	const latch = createLatch();
	let message = $state('');
	const timer = createTimeout();

	/**
	 * Say `next`, replacing any queued sentence.
	 *
	 * `''` BLANKS without arming a repaint: retiring a message and queueing a
	 * repaint that speaks silence are different acts, and the empty string is
	 * how a surface retires what it said.
	 */
	function announce(next: string): void {
		if (!latch.guard()) return;
		timer.clear();
		message = '';
		if (!next) return;
		timer.set(() => {
			message = next;
		}, 0);
	}

	/** Teardown: drop a pending repaint, blank the region, refuse later writes. */
	function destroy(): void {
		timer.destroy();
		message = '';
		latch.close();
	}

	return {
		get message() {
			return message;
		},
		announce,
		destroy
	};
}
