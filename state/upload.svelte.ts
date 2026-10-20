// Image upload UI state — the status line + spinner glue behind
// pickImage/uploadAndInsert/showImageStatus. Same injected-getter idiom as the
// other state modules: testable without a mounted editor, while the shared
// upload core stays in ../upload.
//
// Owning the status timer here (not in the component) makes the teardown
// contract explicit: `destroy()` is the one place that clears it, so a status
// set by an upload that resolves after unmount cannot re-arm the timer
// against a destroyed component.

import type { Editor } from '@tiptap/core';
import { SvelteMap } from 'svelte/reactivity';
import { fireAndForget } from './defer';
import {
	pickImageFile,
	progressIsMeasurable,
	progressPercent,
	uploadAndInsertImage,
	MAX_STATUS_REARMS,
	type UploadProgress,
	type UploadResult
} from '../upload';
import {
	abortUploadLock,
	acquireUploadLock,
	releaseUploadLock,
	setUploadLockPhase,
	uploadLockRefusedMessage
} from '../upload-lock';
import {
	IMAGE_INSERTED_MESSAGE,
	IMAGE_INSERT_FAILED_MESSAGE,
	IMAGE_STATUS_MS,
	PICKER_OPEN_MESSAGE,
	UPLOAD_CANCELLED_MESSAGE,
	imagesInsertedMessage
} from '../constants';
import { liveEditor } from '../panel-focus';
import { createLatch, createTimeout, reportDegradation } from './defer';
import { composedActiveElement } from '../menu-dom';

/** What one upload attempt did, as `retryUpload` needs to know it.
 *
 * `done` covers BOTH outcomes that reported something new — a success row
 * and a fresh retryable row — because both replaced `failedFiles` with a
 * value that is not the array the retry captured, so neither may be cleared
 * by the caller. `refused` is the lease saying no: it REPORTS and leaves the
 * retry set untouched. `abandoned` is giving up in silence (destroyed, no
 * editor, empty batch).
 *
 * The question the caller needs answered is 'did this run leave a row
 * standing', NOT 'did every file succeed'. An earlier version compared the
 * captured array identity instead, which cannot answer that: a refusal
 * reports and leaves `failedFiles` pointing at the SAME array, so the caller
 * read it as 'finished' and cleared the row, the message AND the Retry button
 * one microtask after writing them.
 */
export type UploadOutcome = 'done' | 'refused' | 'abandoned';

export function createUploadState(opts: {
	/** Lazily read: the instance only exists after the tiptap chunk loads. */
	getEditor: () => Editor | null;
	/** The host's upload path (`uploadImage` or the uploadUrl uploader).
	 * Receives the upload-session signal so the built-in fetch aborts on
	 * teardown; custom host callbacks may ignore it (their result is still
	 * dropped silently on abort). */
	doUpload: (
		file: File,
		signal?: AbortSignal,
		onProgress?: (p: UploadProgress) => void
	) => Promise<UploadResult>;
	/** Where the transient file input mounts (shadow-root-safe anchor). */
	getWrapEl: () => HTMLElement | null | undefined;
}) {
	let imageStatus = $state<string | null>(null);
	let imageStatusKind = $state<'error' | 'success'>('error');
	// Files that failed to upload — powers the status line's Retry button
	// (Editor.svelte). Cleared on the next successful pick/insert or dismiss.
	// A batch can fail N files, so this is the whole failed subset, not just
	// the first: Retry re-attempts all of them.
	// MUST be reactive: `canRetryUpload` is read from a template `{#if}`, and
	// it is only ever replaced wholesale (never mutated in place), so
	// `$state.raw` is the right fit. As a plain `let` the getter read a
	// non-reactive variable and the Retry button only appeared or vanished as
	// a side effect of an `imageUploading` transition — masked today, wrong
	// the moment a `failedFiles` write lands without one.
	let failedFiles = $state.raw<File[]>([]);
	// `createTimeout` — see `state/defer.ts`. This one re-arms ITSELF from
	// inside its own callback (the focus guard below), which is the case a bare
	// id cannot express without a clear-then-reassign dance at every level.
	const statusTimer = createTimeout();
	// Re-arm cap for the focus guard below: deferring past a focused
	// Retry/Dismiss is correct, but an unbounded re-arm churns a timer every
	// IMAGE_STATUS_MS forever while a keyboard user sits on the row.
	// Canonical value lives in `../upload.ts` (MAX_STATUS_REARMS ≈ 60s).
	let statusRearms = 0;
	const latch = createLatch();
	// ONE collection, not a Set + a parallel Map. A Set and a Map written and
	// cleared in lockstep leave the invariant "a controller in the Set is also in
	// the Map" unenforced: an `abort()`-only path touching one leaves the other
	// counting a live controller forever — which is exactly the "spinner pinned
	// true for the editor's lifetime" state that `upload.ts`'s single-upload
	// policy works to prevent. The editor is the map's VALUE, so there is nothing
	// left to keep in sync.
	//
	// `pickAbort` is deliberately in neither, and NOT because it covers some
	// editorless construction: there is none, so `pickAbort` is always a live KEY
	// of `leases` (the only assignment is the `pick`-phase `acquireUpload` below,
	// which registers unconditionally). It is excluded because it is not a
	// distinct thing to count — it names the ONE lease currently in its pick
	// phase, and `picking` below is DERIVED from it rather than paired with it by
	// hand.
	const leases = new SvelteMap<AbortController, Editor>();
	// The native picker's AbortController: unmounting with the dialog open
	// releases its input + listeners instead of waiting out the ceiling timer.
	// True only while the NATIVE picker is open, i.e. the `pick` lease phase.
	// Reactive on purpose, and NOT a read of `getUploadLockPhase` (that reads a
	// plain WeakMap, so it is not a legal `$derived` input).
	//
	// **Derived from the one thing it means, never paired by hand.** `pickAbort` is
	// the single lease currently in its pick phase, so a hand-written companion
	// flag is a second statement of a fact this already holds — and it is only
	// ever correct because `pickImage`'s `if (pickAbort)` guard means a second
	// pick cannot start, which nothing states. Relax that one guard (to allow two
	// pickers, or if a host calls `uploadAndInsert` concurrently) and a second
	// pick's `finally` clears `picking` while the FIRST dialog is still open,
	// which reinstates exactly the defect the next paragraph describes.
	// `pickAbort` is `$state` rather than a plain `let` for exactly this — it is
	// an input to a `$derived`, which a plain `let` cannot legally be (same reason
	// `getUploadLockPhase` is not read directly above). Nothing is paired by hand,
	// so there is nothing left to drift.
	let pickAbort = $state<AbortController | null>(null);
	// Derived, not mirrored state.
	//
	// The `picking` half is load-bearing, not a nicety. Counting the `pick`
	// phase as uploading meant the toolbar showed a spinner and
	// "Uploading image…" for the whole duration of the OS file dialog, while
	// nothing was being uploaded — and, because the button is
	// `disabled={imageUploading}`, that made the `pickAbort` guard below
	// UNREACHABLE, so the documented "a second press reports
	// PICKER_OPEN_MESSAGE" behavior could not occur.
	const picking = $derived(pickAbort !== null);
	const imageUploading = $derived(leases.size > 0 && !picking);

	// Progress and cancel. Both are about the ONE lease this store holds, so
	// both live beside
	// `leases` rather than in the component: the component cannot abort a
	// controller it does not own, and a progress value parked in the component
	// would be a second copy of the answer `leases.size` already gives.
	//
	// `$state.raw`: replaced wholesale per event and read by the status row. A
	// `progress` event fires many times a second, so a deep proxy would buy
	// nothing over a record that is written and thrown away whole.
	let progress = $state.raw<UploadProgress | null>(null);
	/** The measured percentage, or `null` when the browser will not say.
	 *
	 * A `$derived` rather than a stored number, because "is it measurable" is a
	 * question about the pair and both halves of the answer are already state —
	 * storing the percentage would be a THIRD copy that can disagree with them. */
	const uploadPercent = $derived(progress ? progressPercent(progress) : null);
	/** Whether a bar can be drawn at all.
	 *
	 * Distinct from `uploadPercent !== null`, and the distinction is the whole
	 * reason both exist: a `null` percent means "the browser would not tell us",
	 * which is what most engines report for a `FormData` body — so the row draws
	 * an INDETERMINATE bar rather than dividing by a zero total. */
	const uploadProgressKnown = $derived(progressIsMeasurable(progress));

	/**
	 * Bind a progress channel to ONE attempt, and forget it when the attempt
	 * ends.
	 *
	 * Per-attempt and not a field: a late `upload.onprogress` from an abandoned
	 * request would otherwise repaint the bar for an upload that is already over,
	 * and the user would watch it fill to 100% and stop. The attempt's own `AbortSignal`
	 * decides the lifetime — the same signal `destroy()` and `cancelUpload()` use —
	 * so "forget the progress" and "give up the upload" are one event rather than
	 * two that can disagree.
	 */
	function progressChannel(signal: AbortSignal): (p: UploadProgress) => void {
		return (p) => {
			if (!latch.guard() || signal.aborted) return;
			progress = p;
		};
	}

	/**
	 * Give up the in-flight upload, keeping the row.
	 *
	 * The lease's own controller is the handle, and `abortUploadLock` is what the
	 * module uses everywhere else to release one, so this is not a parallel
	 * teardown: it is the same one, minus the "release the per-editor lock"
	 * half, which the owner's `finally` performs when the aborted upload settles.
	 *
	 * A CANCEL is not a failure, so the row says so rather than reporting an
	 * error, and the file is NOT added to the retry set — the user asked to stop,
	 * and offering "Retry" for something they deliberately abandoned is a second
	 * question. The uploader's own abort path settles `{ error: '' }`, which
	 * `uploadAndInsertImage` treats as silent, so nothing overwrites this.
	 */
	function cancelUpload() {
		// `picking` here, not only in `canCancelUpload`: the pick phase is
		// registered in `leases` unconditionally, so `leases.size > 0` is TRUE
		// while the native dialog is open and the view's `disabled` is the only
		// thing stopping this. `createUploadState` is on the `internals` seam, so
		// any caller reaching `cancelUpload` directly would abort the pick lease —
		// settling the pick `null` and swallowing the selection the user is still
		// browsing for — then write `UPLOAD_CANCELLED_MESSAGE` for an upload that
		// never began. The invariant belongs with the state machine, not with one
		// caller of it.
		if (!latch.guard() || picking || leases.size === 0) return;
		for (const [controller, editor] of leases) abortUploadLock(editor, controller);
		// Drop the leases HERE rather than waiting for each attempt's `finally`.
		// Without it the Cancel button stayed on screen for as long as the aborted
		// request took to settle — which for a slow connection is seconds — and a
		// second press re-aborted and re-reported the same cancellation. Both
		// halves of the loop above are idempotent (`abortUploadLock` matches on the
		// controller before deleting, `abort()` on an aborted signal is a no-op), so
		// the owner's later `releaseUpload` is a no-op rather than a double release.
		leases.clear();
		progress = null;
		showImageStatus(UPLOAD_CANCELLED_MESSAGE);
	}

	function isStatusFocused(): boolean {
		try {
			if (typeof document === 'undefined') return false;
			// Composed, not `document.activeElement`: inside a shadow root the
			// ambient read is the shadow HOST, so the `closest` never matched and
			// a keyboard user sitting on Retry had the row cleared under them.
			const active = composedActiveElement() as HTMLElement | null;
			return Boolean(active?.closest?.('.ed-imgstatus'));
		} catch {
			// Benign by design, and the note is about WHICH WAY the failure goes
			// rather than that it is caught.
			//
			// **Chosen answer: `false`** — the row does NOT hold focus as far as the
			// caller can tell. It is the less safe of the two (the caller clears the
			// row, and the row holds Retry/Dismiss, so clearing it under a keyboard
			// user drops focus to `<body>`), and it is chosen because the other two
			// readings are worse: `true` would pin the row open indefinitely if the
			// document is what broke, because the "still focused" branch is the one
			// that re-arms; and letting the throw escape the timer's own fired
			// callback has nowhere to report it, so the row would never clear at
			// all. Recoverable-by-design rather than degrade-forever — the row is a
			// transient status surface with no state behind it — which is why it
			// earns no log.
			//
			// Recorded because `return false` in a function named `isStatusFocused`
			// reads as the answer rather than as a choice.
			return false;
		}
	}

	function armStatusTimer() {
		// `createTimeout`'s `set` replaces, so this needs no clear first.
		statusTimer.set(() => {
			// Focus guard: the row holds Retry/Dismiss buttons — clearing
			// under focus drops it to <body>. Defer while focused instead,
			// up to a cap (then clear anyway: a stale row must not outlive
			// its relevance for a focus that never leaves).
			if (isStatusFocused() && statusRearms < MAX_STATUS_REARMS) {
				statusRearms++;
				armStatusTimer();
				return;
			}
			statusRearms = 0;
			// The owner of "the row is gone", rather than a third hand-written
			// copy of the same three statements. Safe inside the fired callback:
			// `statusTimer` is already undefined by the time this runs, so
			// `markStatusRetryable`'s `pauseStatusExpiry` has nothing to clear.
			clearImageStatus();
		}, IMAGE_STATUS_MS);
	}

	/**
	 * The shared status writer, so every surface funnels through it — including
	 * ones holding no lease of their own (the slash palette's error handler
	 * routes here through `Editor.svelte`, on a lease `uploadState` never sees).
	 *
	 * The `failedFiles` guard is the `resumeStatusExpiry` one, and it was missing
	 * here: a retryable row is the one state the fade must never touch, because
	 * the fired timer ends in `clearImageStatus()`, which clears the failed set
	 * with it. Re-arming over a pending retry therefore did not just shorten the
	 * message — it deleted the file the user could still Retry, with no notice.
	 * Reachable with no race: a paste fails (retryable row, fade disarmed), the
	 * user then runs `/image` and its upload fails too, and that surface's report
	 * lands here.
	 */
	function showImageStatus(message: string, kind: 'error' | 'success' = 'error') {
		if (!latch.guard()) return;
		imageStatus = message;
		imageStatusKind = kind;
		statusRearms = 0;
		// A new message does not retire a pending retry: the Retry set outlives
		// the row that introduced it, and `clearStaleStatus` (the start of an
		// upload) is the thing that owns clearing both.
		if (failedFiles.length > 0) return;
		armStatusTimer();
	}

	/** Focus guard seam for the status row (Editor.svelte wires focusin/out):
	 * focusing Retry/Dismiss disarms the fade; leaving re-arms it unless the
	 * row is retryable (which never fades). Self-contained — no DOM lookup
	 * here, the component owns the listeners. */
	function pauseStatusExpiry() {
		statusTimer.clear();
	}

	function resumeStatusExpiry() {
		if (!latch.guard() || !imageStatus || failedFiles.length > 0 || statusTimer.pending) return;
		armStatusTimer();
	}

	/** Put the status row into the RETRYABLE state: the fade is disarmed for
	 * good, and the focus re-arm budget is back to zero.
	 *
	 * The two statements are a unit, not a pair that happens to sit together.
	 * `armStatusTimer`'s focus guard re-arms the fade up to `MAX_STATUS_REARMS`
	 * times while a keyboard user sits on the row, which is what stops a
	 * focused row from churning a timer forever; disarming the fade while
	 * LEAVING that budget spent would let the next `resumeStatusExpiry` (on
	 * blur) clear a row the user is still working on. Resetting the budget
	 * without disarming would be the same bug in the other order — a retryable
	 * row has to survive its own focus cycle.
	 *
	 * **The reset is written here and nowhere else**, on purpose. It used to be
	 * spelled out verbatim at two failure sites as well as here, and the three
	 * copies had already diverged in effect: `showImageStatus` returns EARLY when
	 * `failedFiles.length > 0` — the retryable case — so its `armStatusTimer()` is
	 * skipped and the `statusRearms = 0` beside it does the work anyway, while
	 * `uploadAndInsert` / `uploadAndInsertFiles` then call `markStatusRetryable()`
	 * on top. The redundancy was load-bearing by accident, and nobody could tell
	 * which of the three was load-bearing.
	 *
	 * `showImageStatus` keeps its own reset rather than calling this verb: it is
	 * reached for a NON-retryable row too, where no verb should be needed, and
	 * routing it through `markStatusRetryable` would pause a timer the function is
	 * about to arm anyway. That is a real difference, and it is why the shape is
	 * stated rather than unified. */
	function markStatusRetryable() {
		pauseStatusExpiry();
		statusRearms = 0;
	}

	/** Clear a stale status when a new upload starts, without touching the
	 * failure slot separately — the caller resets `failedFiles` explicitly. */
	function clearStaleStatus() {
		// A new upload starts a fresh re-arm budget; the previous row's backstop
		// count must not carry over (it exists to stop a focused row from
		// churning its timer forever).
		markStatusRetryable();
		imageStatus = null;
		imageStatusKind = 'error';
	}

	/** Dismiss the whole row: status, timer, re-arm budget, and the failed
	 * set that powers Retry. `clearStaleStatus` + the failure slot, in that
	 * order — the one place that owns the full invariant. */
	function clearImageStatus() {
		clearStaleStatus();
		failedFiles = [];
	}

	/**
	 * Take the per-editor upload lease. The returned controller is registered
	 * for BOTH phases unconditionally: `phase` is advisory metadata for the
	 * lock (it decides which "already busy" message a second caller sees), not
	 * a switch on whether the controller is abortable. A `pick`-phase lease
	 * still has to be abortable by `destroy()`, and the pick → upload handoff
	 * must not need a second registration.
	 *
	 * Also the one place that clears the previous attempt's status + failed
	 * set, so a new upload never sits on yesterday's error row.
	 */
	function acquireUpload(
		editor: Editor,
		phase: 'pick' | 'upload' = 'upload'
	): AbortController | null {
		const controller = acquireUploadLock(editor, phase);
		if (!controller) {
			showImageStatus(uploadLockRefusedMessage(editor));
			return null;
		}
		leases.set(controller, editor);
		// `clearImageStatus()`, not `clearStaleStatus(); failedFiles = []`
		// written out again. It is the same pair of statements one line apart in
		// `clearStaleStatus`/`clearImageStatus`, and the docstring on
		// `markStatusRetryable` above is the reason the pair exists as a unit: a
		// fourth status field would land in three of four sites and this one
		// would silently miss it. This is the "a new upload clears yesterday's
		// error row" guarantee, so it is the site least affordable to get wrong.
		clearImageStatus();
		progress = null;
		return controller;
	}

	function releaseUpload(controller: AbortController, editor?: Editor | null): void {
		const owner = editor ?? leases.get(controller);
		leases.delete(controller);
		if (owner) releaseUploadLock(owner, controller);
		// The bar belongs to the attempt, so it ends with it. Keyed on the
		// collection going EMPTY rather than on this one release, because a batch
		// holds one lease and a pick hands its lease to the upload — so this
		// function also runs mid-attempt, twice, with the upload still running.
		if (leases.size === 0) progress = null;
	}

	/** Toolbar picker → upload → insert at the caret. A second press while
	 * the native dialog is still open reports (not an abort): killing the
	 * first dialog mid-browse would swallow the user's eventual selection. */
	async function pickImage() {
		// Every sibling async entry point opens with this guard
		// (`uploadAndInsert`, `uploadAndInsertFiles`, `retryUpload`) and every
		// immediate one self-guards. Without it a post-destroy call would
		// `acquireUpload` on a torn-down editor and open a native dialog that
		// `destroy()`'s abort had already missed.
		if (!latch.guard()) return;
		if (pickAbort) {
			showImageStatus(PICKER_OPEN_MESSAGE);
			return;
		}
		// `liveEditor`, not a raw `opts.getEditor()`: the other three entry
		// points in this file resolve through it, and liveness is load-bearing
		// HERE in a way it is not there. `acquireUpload` is a WeakMap set, so a
		// destroyed editor still accepts a lease — the pick then opened a native
		// dialog and held that lease until the dialog settled, against an editor
		// whose `destroy()` had already aborted and cleared the map, so the
		// release at the bottom of this function found nothing to release and the
		// lock stayed held for the editor's next lifetime.
		//
		// No live editor means there is nowhere to insert, so the whole pick is
		// a no-op — **and it has to bail BEFORE the dialog, not after it.**
		// Opening the browser and dropping the chosen file on the floor at the
		// `if (file && editor)` below leaves the user with a picked image, no
		// status row, no upload and no explanation: a dialog that cannot do
		// anything is worse than a refusal, because it looks like it worked.
		// `UPLOAD_NOT_CONFIGURED_MESSAGE` would be the wrong report — that one
		// tells the host to pass an `uploadUrl`, and the host plainly has one;
		// what is missing is the editor. The shipped toolbar cannot reach this
		// (it is `inert` before mount), so a DEV warning names the wiring fault
		// rather than inventing a user-facing string for a path no user can
		// take.
		const editor = liveEditor(opts.getEditor());
		if (!editor) {
			// A WIRING fault rather than a swallowed catch, so there is no error to
			// report — but it lands in the same bucket: nothing here is recoverable,
			// it should be impossible, and it is invisible in production either way.
			reportDegradation(
				'image picker pressed with no live editor — the file could not be inserted.'
			);
			return;
		}
		const lock = acquireUpload(editor, 'pick');
		if (!lock) return;
		const controller = lock;
		// Arming the pick phase: `picking` is derived from this (see its
		// declaration), so it is true for the whole native dialog and the toolbar
		// neither spins nor disables itself while the user is still choosing a
		// file. The `finally` disarms before the `upload` phase below, so the
		// spinner covers the real upload and not the file browser.
		//
		// There is deliberately no `picking = true` beside this line any more. It
		// was paired by hand, its release was an UNCONDITIONAL `false` while this
		// release is conditional on identity, and the two disagreed the moment two
		// picks overlapped — the old `finally` would have cleared the flag while
		// the second dialog was still open. Deriving it from the one thing it means
		// is what lets the conditional guard be correct.
		pickAbort = controller;
		let file: File | null;
		try {
			file = await pickImageFile('image/*', opts.getWrapEl() ?? undefined, controller.signal);
		} catch {
			// A THROW, not a rejection. `pickImageFile` constructs its promise with
			// `resolve` only, so an abort, a cancel event and the focus/ceiling
			// timers all settle `null` and arrive at the `file` check below — not
			// here. A `catch` claiming a teardown path through here is describing a
			// route that does not exist.
			//
			// What IS reachable is a synchronous throw on the way in (the
			// host-injected `getWrapEl`, or a `pickImageFile` that later gains a
			// reject), and the lease still has to go: without this the picker stays
			// held and the next press reports "already uploading" against a dialog
			// that never opened. Cheap insurance on an `await` whose rejection
			// path is currently unreachable.
			releaseUpload(controller, editor);
			return;
		} finally {
			// Identity-guarded, and that guard is the WHOLE release: `picking`
			// is derived from this field, so clearing it disarms the phase. Writing
			// `picking = false` here as well would be UNCONDITIONAL — and a second
			// overlapping pick would clear it while its own dialog was
			// still open, reachable by relaxing the `if (pickAbort)` guard above.
			if (pickAbort === controller) pickAbort = null;
		}
		if (!latch.guard()) {
			releaseUpload(controller, editor);
			return;
		}
		if (file) {
			setUploadLockPhase(editor, controller, 'upload');
			// `fireAndForget`, and this call site was the last of the three WITHOUT
			// it. `pickImage` is exported and wired bare (`Editor.svelte` hands it to
			// `Toolbar` as `() => void`), so the returned promise had no handler at
			// all: a `throw` added anywhere inside that `try` would have become an
			// unhandled rejection with no status row and no breadcrumb, which is the
			// exact failure `retryUpload`'s comment below says the wrapper exists to
			// prevent on the identical call.
			//
			// It could not reject today only because `uploadAndInsertImage` swallows
			// its own failures — and that is the incidental property the sibling's
			// comment explicitly declines to rely on. Two of three callers guarded,
			// the third not, is the shape a reader mistakes for a decision.
			fireAndForget(uploadAndInsert(file, editor, controller));
		} else {
			releaseUpload(controller, editor);
		}
	}

	/** Paste/drop/toolbar shared insert path (spinner + status routing).
	 * Single-flight like the slash palette: a second upload while one is in
	 * flight reports instead of racing the caret with it. */
	async function uploadAndInsert(
		file: File,
		knownEditor?: Editor,
		existingController?: AbortController
	): Promise<UploadOutcome> {
		if (!latch.guard()) {
			// Symmetric with the `!editor` branch below: an abandoned lease must
			// not keep the per-editor upload lock held or the spinner lit. Safe
			// after `destroy()` — that already aborted and cleared both
			// collections, so this is a no-op in the shipped path and the
			// release the branch would otherwise skip in a rewiring host.
			if (existingController) releaseUpload(existingController, null);
			return 'abandoned';
		}
		const editor = liveEditor(knownEditor ?? opts.getEditor());
		// No second latch read here: there is no `await` between the
		// guard above and this check, so nothing could have set it.
		if (!editor) {
			if (existingController) releaseUpload(existingController, null);
			return 'abandoned';
		}
		// `acquireUpload` already registered the controller (both when it made
		// it here and when the pick phase handed it over) and cleared the
		// previous attempt's status — nothing to repeat.
		const controller = existingController ?? acquireUpload(editor);
		if (!controller) return 'refused';
		const signal = controller.signal;
		// Did the attempt REPORT anything? `uploadAndInsertImage` has exactly one
		// silent failure — the `{ error: '' }` abort sentinel — and it returns the
		// same `false` a reported failure returns, so `ok` alone cannot tell a
		// retryable row from an unreported one. The store already OWNS the
		// callback it hands in, so it records the call here rather than growing
		// the uploader's return type: the pair this guards is "a file is in
		// `failedFiles` but `imageStatus` is null", which `ImageStatusRow` gates
		// its whole render on — so `canRetryUpload` was true in a state the view
		// cannot show, silently retaining the file with no message and no Retry.
		let reported = false;
		const report = (message: string) => {
			reported = true;
			showImageStatus(message);
		};
		try {
			const ok = await uploadAndInsertImage(
				editor,
				file,
				opts.doUpload,
				report,
				signal,
				progressChannel(signal)
			);
			// `liveEditor(editor)`, not a raw `!editor.isDestroyed`: the await
			// above can land after teardown, and
			// this file already speaks the module's liveness vocabulary. Live is
			// the positive case here — a failure on a still-usable editor is the
			// user's problem, so it earns a retryable row; a torn-down one has
			// nowhere to show it.
			//
			// The latch is checked ONCE, over the whole block, because the two arms
			// write DIFFERENT state: the success arm's `failedFiles = []` sat
			// unguarded one line above a `showImageStatus` that guarded itself, so an
			// upload resolving after unmount wrote to a destroyed store. It happened
			// to be a no-op — `destroy()` had already set `failedFiles = []` — which
			// is exactly the kind of accident-as-invariant this file argues against
			// everywhere else. Hoisted, the asymmetry is unrepresentable.
			if (!latch.guard()) return 'abandoned';
			if (!ok && reported && !signal.aborted && liveEditor(editor)) {
				failedFiles = [file];
				// Retryable row: the fade never runs while a failed set is
				// pending, and the budget it would have spent starts over.
				markStatusRetryable();
			} else if (ok) {
				failedFiles = [];
				showImageStatus(IMAGE_INSERTED_MESSAGE, 'success');
			}
			// The `else` is the silent arm and it is deliberately EMPTY: an
			// unreported failure has no row to make retryable, so there is nothing
			// to keep and nothing to show. Recording it would manufacture the
			// impossible state above; reporting it would double-report a message
			// `uploadAndInsertImage` chose to withhold.
		} finally {
			releaseUpload(controller, editor);
		}
		return 'done';
	}

	/** Multi-image paste/drop batch: uploads sequentially under one lock so
	 * the files in the batch don't trip the single-flight guard against each
	 * other. A concurrent upload from another surface still reports via
	 * UPLOAD_IN_FLIGHT_MESSAGE. All-success announces a summary; any failure
	 * surfaces the first error retryably (inserted images stay inserted) and
	 * Retry re-attempts the whole failed subset, not just the first file. */
	async function uploadAndInsertFiles(files: File[]): Promise<UploadOutcome> {
		if (!latch.guard() || files.length === 0) return 'abandoned';
		const editor = liveEditor(opts.getEditor());
		if (!editor) return 'abandoned';
		if (files.length === 1) return uploadAndInsert(files[0]);
		const controller = acquireUpload(editor, 'upload');
		if (!controller) return 'refused';
		const signal = controller.signal;
		try {
			let inserted = 0;
			const failed: File[] = [];
			// Collect the first failure message without flashing each file's
			// error in turn — the batch reports once at the end. `undefined` as
			// the sentinel (not `null`) so the writer and the `??` below agree
			// visibly: `firstError ?? IMAGE_INSERT_FAILED_MESSAGE` is the LIVE
			// path, since `collectError` is the only thing that ever sets it.
			let firstError: string | undefined;
			const collectError = (message: string) => {
				firstError ??= message;
			};
			// One channel for the whole BATCH, bound to the batch's signal, so the bar
			// tracks "this batch" — which is what the row's cancel actually aborts.
			//
			// The justification this replaced claimed sharing the channel PREVENTS the
			// bar resetting to 0% per file ("a per-file channel would reset the bar to
			// 0% on every file"). It does not: `progressChannel` closes over the
			// module-scope `progress` and nothing else, so a per-file channel would
			// write the same field and behave identically — and the bar DOES restart
			// at 0% for file 2 of a batch, because that XHR's first `upload.onprogress`
			// reports `loaded: 0`. The comment described a benefit the code does not
			// have, which is worse than having none: a reader who believed the bar
			// was monotonic across a batch would not investigate the restart.
			//
			// What sharing actually buys is one closure and one abort check. Making the
			// bar genuinely batch-monotonic is a different change (accumulate `loaded`,
			// or reset `progress` between files so the restart is honest), and it is
			// not this comment's job to imply it happened.
			const report = progressChannel(signal);
			for (const file of files) {
				if (!latch.guard() || signal.aborted) break;
				const ok = await uploadAndInsertImage(
					editor,
					file,
					opts.doUpload,
					collectError,
					signal,
					report
				);
				if (signal.aborted || !latch.guard()) break;
				if (ok) inserted++;
				else failed.push(file);
			}
			if (!latch.guard()) return 'abandoned';
			// A CANCEL IS NOT A RESULT — the same rule the single-file arm states
			// at `!ok && reported && !signal.aborted` above, and the reason it was
			// wrong here is the shape of the batch loop: a cancel can land between
			// two files, so the loop `break`s with `inserted > 0` and an empty
			// `failed`, which fell straight into the success arm below and
			// overwrote the "Upload cancelled." row `cancelUpload` had just
			// written with "Inserted N images." The loop's own `signal.aborted`
			// checks cannot carry it — they run BEFORE the post-loop decision.
			//
			// `cancelUpload` already reported, so the correct move is to leave its
			// row alone and add nothing to the retry set: offering "Retry" for
			// work the user deliberately abandoned is a second question.
			if (signal.aborted) return 'done';
			if (failed.length > 0) {
				const error = firstError ?? IMAGE_INSERT_FAILED_MESSAGE;
				failedFiles = failed;
				showImageStatus(
					inserted > 0 ? `${inserted} of ${files.length} images inserted — ${error}` : error
				);
				// Retryable, like the single-file path above.
				markStatusRetryable();
			} else if (inserted > 0) {
				// No separate `inserted === files.length` branch:
				// `imagesInsertedMessage` interpolates the count, so both
				// cases produced a byte-identical string. Reaching here with
				// `inserted === 0` and no failures means the loop ran out of
				// files — every abort/destroy exit returns above.
				showImageStatus(imagesInsertedMessage(inserted), 'success');
			}
		} finally {
			releaseUpload(controller, editor);
		}
		return 'done';
	}

	function retryUpload() {
		if (failedFiles.length === 0 || !latch.guard()) return;
		const files = failedFiles;
		// Nothing is cleared on the arm: `uploadAndInsertFiles` has four ways to
		// give up (destroyed, no editor, lease refused, empty batch) and the
		// captured `files` is the last reference to a file the user asked us to
		// try again. Clearing here instead drops it on the floor with the Retry
		// button already gone. The arm below decides, from the OUTCOME.
		// `fireAndForget`, which carries the handler for the same reason
		// `Editor.svelte` does: `uploadAndInsertFiles` is `try { … } finally { … }`
		// with no `catch`, so it cannot reject today — but that is an incidental
		// property of `uploadAndInsertImage` swallowing its own failures, one file
		// over, and not something a future edit to the body should be able to rely
		// on. Without the handler, a `throw` added inside that `try` turns Retry
		// into a silent unhandled rejection with no status row — and the user has
		// just clicked Retry, so "nothing happened" is the worst possible symptom.
		// NOTHING is done with the outcome, and that is the whole point of this
		// arm: `uploadAndInsertFiles` owns the row from here. `acquireUpload`
		// cleared the stale one at the START of the attempt, so there is nothing
		// left for a caller to clear, and clearing on `done` was actively wrong:
		// `done` covers a success AND a fresh retryable row, and both have already
		// REPLACED the row a clear would remove. A retry that failed again lost its
		// error message and its Retry button with no explanation — the exact
		// symptom the paragraph above was written about — and a retry that
		// succeeded lost "Image inserted." instantly, making Retry the only upload
		// path with no feedback at all.
		//
		// (`refused` and `abandoned` need no handling for the same reason: both
		// either wrote their own explanation or wrote nothing, and neither leaves
		// `failedFiles` pointing at this capture — the retry set is re-derived
		// inside the attempt.)
		fireAndForget(uploadAndInsertFiles(files));
	}

	/** Component teardown: clear the timer and ignore late status writes so
	 * an upload that resolves after unmount cannot re-arm a timer against
	 * a destroyed component. Aborts the picker and any in-flight upload.
	 *
	 * The status fields are cleared too, because the file header calls destroy
	 * "the one place that owns the status invariant" — and a destroyed store
	 * that still reports a live message, a `success` kind, and a populated
	 * `failedFiles` retry set is the invariant unheld. */
	function destroy() {
		// `if (!latch.close()) return;`, the conditional form `find.destroy()` uses
		// so a caller can "release conditionally on being first". Without it this
		// body re-runs on a second call — the abort loop, `clearImageStatus()`,
		// `progress = null` — which makes upload the only NON-IDEMPOTENT teardown
		// in the family, and one of the three divergences `createLatch`'s own
		// docstring says it was introduced to remove. Every resource released below
		// happens to be idempotent, which is exactly why nothing noticed.
		if (!latch.close()) return;
		// `pickAbort = null` IS the `picking = false` — the whole of it, because
		// the flag is derived, so there is no second
		// statement that could disagree with the abort.
		pickAbort?.abort();
		pickAbort = null;
		// One collection now, so one loop: abort the lease, release the
		// per-editor lock, abort the signal, and drop the entry. The previous
		// two-collection version could leave the Map cleared while a controller
		// was still counted in the Set (nothing made the pair atomic), which is
		// the shape of a permanently-lit spinner.
		// `abortUploadLock` OWNS the abort: it calls `controller.abort()` and then
		// deletes the lock (`upload-lock.ts`). The explicit `controller.abort()`
		// this loop used to carry was a second spelling of the same release rule,
		// no-op except on the lock-map mismatch branch — which the `leases`
		// docstring says cannot happen. One release, one owner.
		for (const [controller, editor] of leases) abortUploadLock(editor, controller);
		leases.clear();
		// `destroy`, not `clear`: a callback that re-arms itself (the focus
		// guard) would otherwise re-arm after teardown and pin the status row
		// open forever. `destroy` also clears, so this is the whole teardown —
		// a `pauseStatusExpiry()` above it was a redundant second clear.
		statusTimer.destroy();
		statusRearms = 0;
		// The same owner as the other two sites. `destroy()` has already latched
		// the handle, so `markStatusRetryable`'s `pauseStatusExpiry` is a no-op
		// and the reset is idempotent — which is what the comment above needs.
		clearImageStatus();
		progress = null;
	}

	return {
		get uploadPercent() {
			return uploadPercent;
		},
		get uploadProgressKnown() {
			return uploadProgressKnown;
		},
		/** True while a Cancel would have something to act on. This IS
		 * `imageUploading` — it was spelled out a second time under a comment
		 * claiming the two were "distinct", and the two expressions were
		 * byte-identical, so the comment told a reader they deliberately differed
		 * when they could not. Two names for one question also means the status row
		 * can show an indeterminate spinner next to a Cancel that disagrees with
		 * it, and `state/upload.test.ts` asserted each in isolation with nothing
		 * tying them together. It reads the derived instead, so they cannot. */
		get canCancelUpload() {
			return imageUploading;
		},
		cancelUpload,
		get imageStatus() {
			return imageStatus;
		},
		get imageStatusKind() {
			return imageStatusKind;
		},
		get imageUploading() {
			return imageUploading;
		},
		get canRetryUpload() {
			return failedFiles.length > 0 && !imageUploading;
		},
		pickImage,
		/**
		 * The single-file insert path, for a host wiring its own upload trigger
		 * (a drag handle, a paste interception of its own). Both internal callers
		 * — `pickImage` and the `uploadAndInsertFiles` single-file short-circuit
		 * — go through it, so nothing in the repo calls it by name; what a
		 * replacement would otherwise re-derive is the whole single-upload policy
		 * (`UPLOAD_IN_FLIGHT_MESSAGE`), the status routing and the
		 * `knownEditor` / `existingController` threading that keeps the lease
		 * bookkeeping in one place.
		 */
		uploadAndInsert,
		uploadAndInsertFiles,
		showImageStatus,
		clearImageStatus,
		pauseStatusExpiry,
		resumeStatusExpiry,
		retryUpload,
		destroy
	};
}

export type UploadState = ReturnType<typeof createUploadState>;
