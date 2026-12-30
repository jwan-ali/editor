// Image upload UI state — the status line + spinner glue behind
// pickImage/uploadAndInsert/showImageStatus. Same injected-getter idiom as the
// other state modules: testable without a mounted editor, while the shared
// upload core stays in ../upload.
//
// Owning the status timer here (not in the component) makes the teardown
// contract explicit: `destroy()` is the one place that clears it, so a status
// set by an upload that resolves after unmount cannot re-arm the timer
// against a destroyed component.
// See docs/details/editor-upload.md §`state/upload.svelte.ts`.

import type { Editor } from "@tiptap/core";
import { untrack } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import {
  warnUploadNotConfigured,
  pickImageFile,
  progressIsMeasurable,
  progressPercent,
  uploadAndInsertImageAt,
  uploadRefusalFor,
  type UploadProgress,
  type UploadResult,
} from "../upload";
import { createInsertAnchor, type InsertAnchor } from "../insert-anchor";
import {
  abortUploadLock,
  acquireUploadLock,
  releaseUploadLock,
  setUploadLockPhase,
  uploadLockRefusedMessage,
} from "../upload-lock";
import { IMAGE_STATUS_MS, IMAGE_STATUS_ROW_CLASS } from "../constants";
import { liveEditor } from "../panel-focus";
import { createLatch, createTimeout, fireAndForget, reportDegradation } from "./defer";
import { composedActiveElement } from "../menu-dom";
import type { EditorMessages } from "../messages";

type UploadAttempt = {
  /** A drop point, in place of the caret. */
  at?: number;
  /** How many files came with these and are not images. */
  skipped?: number;
  editor?: Editor;
  /** The picker's lease, handed over. */
  lease?: AbortController;
};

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
    onProgress?: (p: UploadProgress) => void,
  ) => Promise<UploadResult>;
  /** Whether the host gave an uploader. */
  canUpload: () => boolean;
  /** Hears each change of `imageUploading` once. */
  onUploadingChange: (uploading: boolean) => void;
  /** The host's size cap; the default is `MAX_IMAGE_BYTES`. */
  getMaxBytes?: () => number | undefined;
  messages: Readonly<EditorMessages>;
  /** Where the transient file input mounts (shadow-root-safe anchor). */
  getWrapEl: () => HTMLElement | null | undefined;
}) {
  const { messages } = opts;
  /** The status row's whole payload, or `null` when there is no row.
   *
   * ONE envelope rather than a `message` + `kind` pair: the kind only means
   * anything while a message exists, so as two fields "kind present, message
   * absent" was representable and every writer had to remember both halves.
   * `$state.raw` because it is replaced wholesale, never field-written — the
   * same shape `state/copy-flash.svelte.ts` uses for its flash. */
  let imageStatusRow = $state.raw<{
    message: string;
    kind: "error" | "success" | "notice";
  } | null>(null);
  // Files that failed to upload — powers the status line's Retry button
  // (Editor.svelte). Cleared on the next successful pick/insert or dismiss.
  // A batch can fail N files, so this is the whole failed subset, not just
  // the first: Retry re-attempts all of them.
  // MUST be reactive: `canRetryUpload` is read from a template `{#if}`, and
  // it is only ever replaced wholesale (never mutated in place), so
  // `$state.raw` is the right fit.
  let failedFiles = $state.raw<File[]>([]);
  // `createTimeout` — see `state/defer.ts`. SINGLE-SHOT: the fired callback
  // either clears the row or leaves the timer disarmed, and the resume path
  // (`focusout`/`pointerleave`) is what arms it again.
  const statusTimer = createTimeout();
  // The re-announcement blank behind `showImageStatus`: a live region announces
  // a CHANGE, so a repeated identical row has to leave the tree for one task
  // first. Same shape and same reason as `context-menu.svelte.ts#announce`.
  const statusRepaint = createTimeout();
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
  // The `picking` half is load-bearing, not a nicety: `imageUploading` excludes
  // the `pick` phase, so the toolbar neither spins nor disables itself for the
  // whole duration of the OS file dialog while nothing is being uploaded — and
  // that exclusion is what keeps the `pickAbort` guard below REACHABLE, so a
  // second press can report `PICKER_OPEN_MESSAGE`.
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
  /**
   * The BATCH's shape: how many files the attempt covers, and how many it has
   * finished. `batchTotal` is 0 outside a batch, and 0 is also what makes the
   * single-file path report BYTES.
   *
   * **The batch's bar counts FILES, and that is the fix for a bar that ran
   * backwards.** One progress channel served the whole batch, and each file's
   * transfer opens with `loaded: 0` — so the percentage the row drew went
   * 100% → 0% at every file boundary, and the user watched a full bar snap
   * back to empty as often as there were files. A file count cannot go
   * backwards, and it is the unit the user actually perceives: "3 of 5
   * images".
   *
   * The byte total is not an alternative: a `FormData` body has no known
   * content length, so most engines report no total at all — which is why
   * `uploadProgressKnown` is false for the built-in transport and the row
   * draws an indeterminate sheen. Accumulating bytes would have made the
   * batch's bar permanently indeterminate, which is a worse answer than a
   * stepped one.
   */
  let batchTotal = $state(0);
  let batchDone = $state(0);
  /** The measured percentage, or `null` when the browser will not say.
   *
   * A `$derived` rather than a stored number, because "is it measurable" is a
   * question about the pair and both halves of the answer are already state —
   * storing the percentage would be a THIRD copy that can disagree with them.
   *
   * A BATCH measures FILES and a single upload measures BYTES, and the two
   * are not interchangeable: the batch's denominator is the file count, which
   * is always known, and the numerator is the files finished plus the
   * current file's own fraction. */
  const uploadPercent = $derived.by(() => {
    if (batchTotal > 1) {
      const current = progress && progress.total > 0 ? progress.loaded / progress.total : 0;
      const done = Math.min(batchDone, batchTotal);
      return Math.max(0, Math.min(100, Math.round(((done + current) / batchTotal) * 100)));
    }
    return progress ? progressPercent(progress) : null;
  });
  /** Whether a bar can be drawn at all.
   *
   * Distinct from `uploadPercent !== null`, and the distinction is the whole
   * reason both exist: a `null` percent means "the browser would not tell us",
   * which is what most engines report for a `FormData` body — so the row draws
   * an INDETERMINATE bar rather than dividing by a zero total.
   *
   * A BATCH is always knowable: its denominator is a file COUNT, so the bar
   * is determinate even when every individual transfer reports no total. */
  const uploadProgressKnown = $derived(batchTotal > 1 ? true : progressIsMeasurable(progress));
  /** The batch's FILE counts while a multi-file attempt is running, else `null` —
   * the only place the unit the bar's percentage is measured in is available. */
  const uploadBatch = $derived(
    batchTotal > 1 ? { done: Math.min(batchDone, batchTotal), total: batchTotal } : null,
  );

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
   * The attempt-scoped fields — the batch's shape and the live progress —
   * reset in ONE place.
   *
   * They are one fact ("what this attempt has done so far"), and they used to
   * be reset as separate statements in `cancelUpload`, `clearStaleStatus`,
   * `acquireUpload` and `destroy`. Every copy had to remember all three, and
   * the breakage is silent in the direction that matters: a stale file count
   * makes a single-file attempt draw a batch bar, and a stale progress value
   * paints bytes from an upload that already ended.
   *
   * Deliberately unguarded, like `clearStaleStatus`'s tail: `destroy()` closes
   * the store latch first and still has to empty these.
   */
  function resetAttemptState() {
    batchTotal = 0;
    batchDone = 0;
    progress = null;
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
   * question. The uploader's own abort path settles `{ aborted: true }`, which
   * `uploadAndInsertImageAt` treats as silent, so nothing overwrites this.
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
    // Drop the leases HERE rather than waiting for each attempt's `finally`:
    // the Cancel button would otherwise stay on screen for as long as the
    // aborted request took to settle, and a second press would re-abort and
    // re-report the same cancellation. Both halves of the loop above are
    // idempotent, so the owner's later `releaseUpload` is a no-op rather
    // than a double release.
    leases.clear();
    // The attempt is over, so its counters and its bar go with it. Clearing
    // only the bytes kept the row's determinate bar (and its `aria-valuenow`)
    // on a stale fraction — "Upload cancelled." with a 33 % bar on it.
    resetAttemptState();
    // `notice`, not the default: a cancel is non-fault, so no red/alert arm.
    showImageStatus(messages.uploadCancelled, "notice");
  }

  let reportedUploading = false;
  function tellHost(uploading: boolean) {
    if (uploading === reportedUploading) return;
    reportedUploading = uploading;
    untrack(() => opts.onUploadingChange(uploading));
  }
  /** Runs in the component's effect, so that the host hears a change once it has settled. */
  const reportUploading = () => tellHost(imageUploading);

  /** For a file that arrives with nowhere to send it: pasted, dropped or passed in. */
  function refuseUnconfigured() {
    warnUploadNotConfigured();
    showImageStatus(messages.uploadNotConfigured);
  }

  /** The document is being replaced, or is no longer editable: every upload and pending Retry
   * belonged to it. The host hears `false` now, before the pending `onchange` goes out. */
  function abandonUploads() {
    if (!latch.guard()) return;
    const wasUploading = imageUploading;
    for (const [controller, editor] of leases) abortUploadLock(editor, controller);
    leases.clear();
    pickAbort = null;
    clearImageStatus();
    if (wasUploading) showImageStatus(messages.uploadCancelled, "notice");
    tellHost(false);
  }

  function isStatusFocused(): boolean {
    try {
      if (typeof document === "undefined") return false;
      // Composed, not `document.activeElement`: inside a shadow root the
      // ambient read is the shadow HOST, so the `closest` never matches and a
      // keyboard user sitting on Retry would have the row cleared under them.
      const active = composedActiveElement() as HTMLElement | null;
      return Boolean(active?.closest?.(`.${IMAGE_STATUS_ROW_CLASS}`));
    } catch {
      // Named benign cause: the ambient-DOM read is the one thing here that
      // can fail, and a document that broke is not a document the row can be
      // read from.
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
      // A HELD row does not fade. It carries Retry/Dismiss, so clearing it
      // under focus drops focus to <body> (WCAG 2.2.1) — and it is
      // dismissible, which is what makes "hold it for as long as the user
      // stays" the right answer rather than a stale-UI compromise.
      // Leaving the timer DISARMED is what makes that affordable: nothing
      // polls while the user reads, and `focusout`/`pointerleave` resume.
      //
      // The set is checked before the DOM read: `pauseStatusExpiry` clears
      // this timer, so arriving here with a reason held means a focus or a
      // pointer appeared with no event of its own to record it.
      if (statusPauses.size > 0 || isStatusFocused()) return;
      // The owner of "the row is gone", rather than another hand-written
      // copy of the same three statements. Safe inside the fired callback:
      // `statusTimer` is already undefined by the time this runs, so
      // `markStatusRetryable`'s clear has nothing to clear.
      retireStatusRow();
    }, IMAGE_STATUS_MS);
  }

  /**
   * The shared status writer, so every surface funnels through it — including
   * ones holding no lease of their own (the slash palette's error handler
   * routes here through `Editor.svelte`, on a lease `uploadState` never sees).
   *
   * The `failedFiles` guard is the `resumeStatusExpiry` one, and it is
   * load-bearing: a retryable row is the one state the fade must never touch,
   * because the fired timer ends in `clearImageStatus()`, which clears the
   * failed set with it. Re-arming over a pending retry therefore does not just
   * shorten the message — it deletes the file the user could still Retry, with
   * no notice. Reachable with no race: a paste fails (retryable row, fade
   * disarmed), the user then runs `/image` and its upload fails too, and that
   * surface's report lands here.
   * See docs/details/editor-upload.md §`state/upload.svelte.ts`.
   */
  function writeStatus(message: string, kind: "error" | "success" | "notice" = "error") {
    if (!latch.guard()) return;
    // A repeated sentence is not a new announcement: `ImageStatusRow`'s two
    // live regions key off the row's TEXT, so "Image inserted." twice in a row
    // says nothing the second time. Blank the row, then write it back on the
    // next task — the same blank-then-write `announce` uses for exactly this.
    //
    // NOT while a REASON holds the row — focus or a parked pointer. Blanking
    // unmounts the row, taking the Retry/Dismiss focus with it; and a remounted
    // row under a still pointer receives no new `pointerenter`, so the hold the
    // reasons exist for is lost until the pointer happens to move again. A
    // skipped re-announcement is the cheaper of the two failures — the same
    // priority `armStatusTimer` states for the fade.
    const repeated = imageStatusRow?.message === message && imageStatusRow.kind === kind;
    if (repeated && statusPauses.size === 0) {
      imageStatusRow = null;
      statusRepaint.set(() => {
        if (latch.guard()) imageStatusRow = { message, kind };
      }, 0);
    } else {
      // A DIFFERENT sentence supersedes any queued repaint, and this clear is
      // load-bearing: a repeat announced a task ago armed `statusRepaint`, and
      // that timer writes `{ message, kind }` unconditionally — so it would
      // restore the OLD row over this one a task later, leaving a stale
      // success sentence above a populated `failedFiles` retry set.
      statusRepaint.clear();
      imageStatusRow = { message, kind };
    }
    // A new message does not retire a pending retry: the Retry set outlives
    // the row that introduced it, and `clearStaleStatus` (the start of an
    // upload) is the thing that owns clearing both.
    //
    // A HELD row does not start fading either, and this arm is the only place
    // that could: for a row the reasons hold, `resumeStatusExpiry` is the
    // arming path, so arming here starts the fade under the pointer/focus that
    // just asked it to wait — and there is no second `pointerenter`/`focusin`
    // left to clear it again, because nothing moved.
    if (failedFiles.length > 0 || statusPauses.size > 0) return;
    armStatusTimer();
  }

  /** A report that is not an attempt's own result. Beside a pending Retry, an error says
   * what the button is for. */
  function showImageStatus(message: string, kind: "error" | "success" | "notice" = "error") {
    const retryShows = kind === "error" && failedFiles.length > 0;
    writeStatus(
      retryShows ? `${message} ${messages.retryPending(failedFiles.length)}` : message,
      kind,
    );
  }

  const withSkipped = (message: string, skipped: number) =>
    skipped ? `${message} ${messages.filesSkipped(skipped)}` : message;

  /** An attempt's closing row. Files left out of it make even a success an error row. */
  function showResult(message: string, skipped: number, kind: "error" | "success" = "error") {
    writeStatus(withSkipped(message, skipped), skipped ? "error" : kind);
  }

  /** Files the client gate refuses never start an attempt, which would drop a pending Retry. */
  function reportRefused(message: string, skipped: number) {
    showImageStatus(withSkipped(message, skipped));
  }

  /** Which reasons hold the fade, so two sources cannot resume each other's
   * pause: the row is paused by focus AND by a parked pointer, and a focusout
   * while hovered used to re-arm the timer under the pointer. */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- read imperatively
  const statusPauses = new Set<"focus" | "pointer">();

  /** Focus guard seam for the status row (`ImageStatusRow.svelte` wires
   * `onfocusin`/`onfocusout`/`onpointerenter`/`onpointerleave`): focusing
   * Retry/Dismiss — or parking a pointer on the row — disarms the fade;
   * leaving re-arms it once NO reason holds it, unless the row is retryable
   * (which never fades). Self-contained — the component owns the listeners. */
  function pauseStatusExpiry(reason: "focus" | "pointer" = "focus") {
    // Guarded like every other writer here, so the latch really is the one
    // teardown contract: an event already in flight must not record a reason
    // on a destroyed store, where nothing is left to resume it.
    if (!latch.guard()) return;
    statusPauses.add(reason);
    statusTimer.clear();
  }

  function resumeStatusExpiry(reason: "focus" | "pointer" = "focus") {
    if (!latch.guard()) return;
    statusPauses.delete(reason);
    if (statusPauses.size > 0) return;
    if (!imageStatusRow || failedFiles.length > 0 || statusTimer.pending) return;
    armStatusTimer();
  }

  /** Drop every hold WITHOUT re-arming: the row that recorded them has
   * unmounted, so no `pointerleave`/`focusout` is coming and there is nothing
   * left to fade. `ImageStatusRow` calls this on teardown — a hold left behind
   * there makes the NEXT row immortal. */
  function releaseStatusPauses() {
    statusPauses.clear();
  }

  /** Put the status row into the RETRYABLE state: the fade is disarmed for good,
   * because a pending Retry outranks the reading timer.
   *
   * One statement, and deliberately not paired with anything: a row under focus
   * is already held (the fired callback never clears one), so this verb exists
   * only for the case where focus is elsewhere and the row must still survive.
   * See docs/details/editor-upload.md §The status row. */
  function markStatusRetryable() {
    statusTimer.clear();
  }

  /** Clear a stale status when a new upload starts, without touching the
   * failure slot separately — the caller resets `failedFiles` explicitly. */
  function clearStaleStatus() {
    // The row these reasons describe is gone with the pause it held.
    statusPauses.clear();
    markStatusRetryable();
    // A queued re-announcement blank must not outlive the row it was blanking.
    // Clearing is not a reactive write, so it does not break the rule below.
    statusRepaint.clear();
    imageStatusRow = null;
    // The attempt's own fields too, through the ONE writer of them: an attempt
    // that is not a batch reports BYTES, so a file count left behind makes a
    // single upload draw a batch bar. `acquireUpload` calls this, so it is the
    // place every attempt's state starts from.
    //
    // DELIBERATELY unguarded so that `destroy()` — which closes the store
    // latch first and then calls `clearImageStatus()` — still empties the row.
    // Do not add a `latch.guard()` to this tail.
    resetAttemptState();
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
   * Also clears the previous attempt's status + failed set, so a new upload never sits
   * on yesterday's error row. A pick keeps a pending Retry: the dialog may be cancelled,
   * and `uploadAndInsert` clears it once a file is taken on.
   */
  /** The fade and Dismiss. Mid-upload only the message goes: the rest of the clear is the
   * running attempt's progress and batch counters. */
  function retireStatusRow() {
    if (!imageUploading) return clearImageStatus();
    statusRepaint.clear();
    imageStatusRow = null;
  }

  function acquireUpload(
    editor: Editor,
    phase: "pick" | "upload" = "upload",
  ): AbortController | null {
    const controller = acquireUploadLock(editor, phase);
    if (!controller) {
      showImageStatus(uploadLockRefusedMessage(editor, messages));
      return null;
    }
    leases.set(controller, editor);
    // "A new upload clears yesterday's error row": the whole pair, never one half.
    if (phase === "upload" || failedFiles.length === 0) clearImageStatus();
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

  /** Picker → upload → insert at the caret, for the toolbar and the slash palette. A second
   * press while the native dialog is still open reports (not an abort): killing the first
   * dialog mid-browse would swallow the user's eventual selection. `beforeUpload` runs once
   * a file is chosen; `false` drops it. */
  async function pickImage(beforeUpload?: () => boolean) {
    // Every sibling async entry point opens with this guard
    // (`uploadAndInsert`, `retryUpload`) and every
    // immediate one self-guards. Without it a post-destroy call would
    // `acquireUpload` on a torn-down editor and open a native dialog that
    // `destroy()`'s abort had already missed.
    if (!latch.guard()) return;
    if (pickAbort) {
      showImageStatus(messages.pickerOpen);
      return;
    }
    // `liveEditor`, not a raw `opts.getEditor()`: the other three entry
    // points in this file resolve through it, and liveness is load-bearing
    // HERE in a way it is not there. `acquireUpload` is a WeakMap set, so a
    // destroyed editor still accepts a lease — the pick would open a native
    // dialog and hold that lease until the dialog settled, against an editor
    // whose `destroy()` has already aborted and cleared the map, so the
    // release at the bottom of this function finds nothing to release and the
    // lock stays held for the editor's next lifetime.
    //
    // No live editor means there is nowhere to insert, so the whole pick is
    // a no-op — **and it has to bail BEFORE the dialog, not after it.**
    // Opening the browser and dropping the chosen file on the floor at the
    // `if (file && editor)` below leaves the user with a picked image, no
    // status row, no upload and no explanation: a dialog that cannot do
    // anything is worse than a refusal, because it looks like it worked.
    // `UPLOAD_NOT_CONFIGURED_MESSAGE` would be the wrong report — the host
    // may well have an uploader; what is missing is the editor. The shipped toolbar cannot reach this
    // (it is `inert` before mount), so a DEV warning names the wiring fault
    // rather than inventing a user-facing string for a path no user can
    // take.
    const editor = liveEditor(opts.getEditor());
    if (!editor) {
      // A WIRING fault rather than a swallowed catch, so there is no error to
      // report — but it lands in the same bucket: nothing here is recoverable,
      // it should be impossible, and it is invisible in production either way.
      reportDegradation(
        "image picker pressed with no live editor — the file could not be inserted.",
      );
      return;
    }
    const lock = acquireUpload(editor, "pick");
    if (!lock) return;
    const controller = lock;
    // Arming the pick phase: `picking` is derived from this (see its
    // declaration), so it is true for the whole native dialog and the toolbar
    // neither spins nor disables itself while the user is still choosing a
    // file. The `finally` disarms before the `upload` phase below, so the
    // spinner covers the real upload and not the file browser.
    //
    // The release is conditional on IDENTITY, and that is the whole point:
    // a second overlapping pick clears only ITS OWN flag, so the first
    // dialog stays open. Deriving `picking` from the one thing it means is
    // what lets the conditional guard be correct.
    pickAbort = controller;
    let file: File | null;
    try {
      file = await pickImageFile("image/*", opts.getWrapEl() ?? undefined, controller.signal);
    } catch (error) {
      // Named benign cause: the host-injected `getWrapEl` throwing
      // synchronously on the way in (or a `pickImageFile` that later gains
      // a reject). `pickImageFile` constructs its promise with `resolve`
      // only, so an abort, a cancel event and the focus/ceiling timers all
      // settle `null` and arrive at the `file` check below — not here.
      //
      // The lease still has to go: without this the picker stays held and
      // the next press reports "already uploading" against a dialog that
      // never opened. Cheap insurance on an `await` whose rejection path
      // is currently unreachable.
      //
      // Reported rather than dropped: a host getter that throws is a wiring
      // fault, and this is the one arm of this function with no status row
      // to show it — `pickImage` is wired bare from `Editor.svelte`, so a
      // throw escaping here would be an unhandled rejection.
      reportDegradation("image picker failed before the dialog opened.", error);
      releaseUpload(controller, editor);
      return;
    } finally {
      // Identity-guarded, and that guard is the WHOLE release: `picking`
      // is derived from this field, so clearing it disarms the phase.
      // Clearing it unconditionally would let a second overlapping pick
      // disarm the first dialog's phase, reachable by relaxing the
      // `if (pickAbort)` guard above.
      if (pickAbort === controller) pickAbort = null;
    }
    if (!latch.guard()) {
      releaseUpload(controller, editor);
      return;
    }
    if (file && (beforeUpload?.() ?? true)) {
      setUploadLockPhase(editor, controller, "upload");
      await uploadAndInsert([file], { editor, lease: controller });
    } else {
      releaseUpload(controller, editor);
    }
  }

  /** The files a Retry can do something for: not the ones refused outright. */
  const retryable = (files: File[]): File[] =>
    files.filter((file) => !uploadRefusalFor(file, opts.getMaxBytes?.(), messages));

  /** One file through the uploader and into the document at `anchor`. */
  function insertFile(
    editor: Editor,
    file: File,
    channel: {
      onError: (message: string) => void;
      signal: AbortSignal;
      onProgress: (p: UploadProgress) => void;
    },
    anchor: InsertAnchor,
  ) {
    return uploadAndInsertImageAt(
      editor,
      file,
      { ...channel, upload: opts.doUpload, maxBytes: opts.getMaxBytes?.(), messages },
      anchor,
    );
  }

  /** Upload `files` one after another and insert each, under one lease, so that they do not trip the
   * single-flight guard against each other. Any failure reports once, at the end, with a Retry for
   * the files that did not land. Resolves to how many did, and does not reject. */
  async function uploadAndInsert(files: File[], attempt: UploadAttempt = {}): Promise<number> {
    const { at, skipped = 0, lease } = attempt;
    const editor = latch.guard() ? liveEditor(attempt.editor ?? opts.getEditor()) : null;
    const giveUp = () => {
      if (lease) releaseUpload(lease);
      return 0;
    };
    if (!editor || files.length === 0) return giveUp();
    if (!opts.canUpload()) {
      refuseUnconfigured();
      return giveUp();
    }
    const refusals = files.map((file) => uploadRefusalFor(file, opts.getMaxBytes?.(), messages));
    if (refusals.every((refusal) => refusal !== null)) {
      reportRefused(refusals[0]!, skipped);
      return giveUp();
    }
    // A pick hands its lease over with any pending Retry still standing.
    if (lease) clearImageStatus();
    const controller = lease ?? acquireUpload(editor);
    if (!controller) return 0;
    const { signal } = controller;
    // After the lease, because taking it resets the attempt's state.
    batchTotal = files.length;
    let inserted = 0;
    let firstError: string | undefined;
    const failed: File[] = [];
    const onError = (message: string) => {
      firstError ??= message;
    };
    const keepForRetry = (left: File[], error: string) => {
      failedFiles = retryable(left);
      showResult(
        inserted > 0 ? messages.partialImagesInserted(inserted, files.length, error) : error,
        skipped,
      );
      markStatusRetryable();
    };
    const anchor = createInsertAnchor(editor, at);
    const onProgress = progressChannel(signal);
    // Outside the `try`, for the catch: the files before it have had their turn.
    let current = 0;
    try {
      for (; current < files.length; current++) {
        const file = files[current]!;
        // The previous file's bytes, until this one's first event.
        progress = null;
        const ok = await insertFile(editor, file, { onError, signal, onProgress }, anchor);
        if (ok) inserted++;
        // A cancel is not a result: whoever gave the attempt up has reported it and reset the
        // counters, and none of its files are for a Retry.
        if (!latch.guard() || signal.aborted) return inserted;
        batchDone++;
        // A host's uploader may answer that it aborted. Alone, that file has nothing to report.
        if (!ok && (firstError !== undefined || files.length > 1)) failed.push(file);
      }
      if (failed.length > 0) {
        keepForRetry(failed, firstError ?? messages.imageInsertFailed);
      } else if (inserted > 0) {
        const done =
          files.length === 1 ? messages.imageInserted : messages.imagesInserted(inserted);
        showResult(done, skipped, "success");
      }
    } catch (error) {
      // A bug rather than a refused file, but the user still gets the row that Retry lives on. Not
      // for the files that landed, which it would insert again.
      reportDegradation("The image upload failed.", error);
      if (latch.guard() && !signal.aborted) {
        keepForRetry([...failed, ...files.slice(current)], messages.imageInsertFailed);
      }
    } finally {
      anchor.release();
      releaseUpload(controller, editor);
    }
    return inserted;
  }

  /** `EditorHandle.insertImage`: whether the image landed. The editor is passed in, because
   * `onready` can call before `getEditor` has one. */
  async function insertImage(file: File, editor: Editor): Promise<boolean> {
    return (await uploadAndInsert([file], { editor })) > 0;
  }

  function retryUpload() {
    if (failedFiles.length === 0 || !latch.guard()) return;
    const files = failedFiles;
    // Nothing is cleared here: the attempt can still be refused, and `files` would be the last
    // reference to what the user asked to try again. The attempt clears the row when it starts.
    fireAndForget(uploadAndInsert(files));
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
    // per-editor lock, abort the signal, and drop the entry.
    // `abortUploadLock` OWNS the abort: it calls `controller.abort()` and then
    // deletes the lock (`upload-lock.ts`), so the loop carries one release, one
    // owner.
    for (const [controller, editor] of leases) abortUploadLock(editor, controller);
    leases.clear();
    // `destroy`, not `clear`: a callback that re-arms itself (the focus
    // guard) would otherwise re-arm after teardown and pin the status row
    // open forever. `destroy` also clears, so this is the whole teardown —
    // a `pauseStatusExpiry()` above it was a redundant second clear.
    statusTimer.destroy();
    statusRepaint.destroy();
    // The same owner as the other two sites: `clearImageStatus` is
    // `clearStaleStatus` + the retry slot, so the row, the held reasons, the
    // re-arm budget and `failedFiles` all go with ONE call. Idempotent, and
    // deliberately unguarded so the closing latch does not keep it from
    // emptying what it must.
    clearImageStatus();
    tellHost(false);
  }

  return {
    get uploadPercent() {
      return uploadPercent;
    },
    get uploadProgressKnown() {
      return uploadProgressKnown;
    },
    get uploadBatch() {
      return uploadBatch;
    },
    /** True while a Cancel would have something to act on. This IS
     * `imageUploading` — the two are one question, and two names for it mean
     * the status row can show an indeterminate spinner next to a Cancel that
     * disagrees with it. It reads the derived instead, so they cannot. */
    get canCancelUpload() {
      return imageUploading;
    },
    cancelUpload,
    abandonUploads,
    reportUploading,
    /** The live status message, or `null` when no row is showing. */
    get imageStatus() {
      return imageStatusRow?.message ?? null;
    },
    /** The live row's urgency, or `null` when no row is showing — the kind is
     * a property OF a row, so an absent row must not answer `'error'`. */
    get imageStatusKind(): "error" | "success" | "notice" | null {
      return imageStatusRow?.kind ?? null;
    },
    get imageUploading() {
      return imageUploading;
    },
    get canRetryUpload() {
      // The row's KIND is part of the answer, not just the set: the two are
      // written separately, and a host reporting a notice or a success over a
      // pending retry used to leave a green "Image inserted." beside a Retry
      // that re-uploads a different, older file. Every path in here pairs an
      // `error` row with the set, so this only removes a state the view could
      // not honestly describe.
      return imageStatusRow?.kind === "error" && failedFiles.length > 0 && !imageUploading;
    },
    pickImage,
    uploadAndInsert,
    insertImage,
    showImageStatus,
    dismissImageStatus: retireStatusRow,
    pauseStatusExpiry,
    resumeStatusExpiry,
    releaseStatusPauses,
    retryUpload,
    destroy,
  };
}

export type UploadState = ReturnType<typeof createUploadState>;
