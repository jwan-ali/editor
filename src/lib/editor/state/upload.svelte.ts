// The editor's image uploads: one attempt at a time, its progress, and what is left to retry.
// What the status row says and when it fades is `upload-status.svelte.ts`.
// See docs/details/editor-upload.md §`state/upload.svelte.ts`.

import type { Editor } from "@tiptap/core";
import { untrack } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import {
  warnUploadNotConfigured,
  progressIsMeasurable,
  progressPercent,
  uploadRefusalFor,
  type UploadProgress,
  type UploadResult,
} from "../upload";
import { uploadAndInsertImageAt } from "../upload-insert";
import { pickImageFile } from "../upload-picker";
import { createInsertAnchor, type InsertAnchor } from "../insert-anchor";
import {
  abortUploadLock,
  acquireUploadLock,
  releaseUploadLock,
  setUploadLockPhase,
  uploadLockRefusedMessage,
} from "../upload-lock";
import { liveEditor } from "../panel-focus";
import { createLatch, fireAndForget, reportDegradation } from "./defer";
import { createUploadStatus, type ImageStatusKind } from "./upload-status.svelte";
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
  /** The transport: the host's `uploadImage`, or the built-in one. */
  doUpload: (
    file: File,
    signal?: AbortSignal,
    onProgress?: (p: UploadProgress) => void,
  ) => Promise<UploadResult>;
  /** Whether there is anywhere to send a file. */
  canUpload: () => boolean;
  /** Told when an upload starts or ends, once per change. */
  onUploadingChange: (uploading: boolean) => void;
  getMaxBytes?: () => number | undefined;
  messages: Readonly<EditorMessages>;
  /** Where the picker's transient input goes. */
  getWrapEl: () => HTMLElement | null | undefined;
}) {
  const { messages } = opts;
  const latch = createLatch();

  /** What failed and can be tried again: all of a batch's failures, not the first. */
  let failedFiles = $state.raw<File[]>([]);
  const status = createUploadStatus({
    hasRetry: () => failedFiles.length > 0,
    onExpire: retireStatusRow,
  });

  /** The attempts under way, each with the editor whose lock it holds. */
  const leases = new SvelteMap<AbortController, Editor>();
  /** The one lease whose native dialog is open. */
  let pickAbort = $state<AbortController | null>(null);
  const picking = $derived(pickAbort !== null);
  /** Not while the dialog is open: nothing is uploading then, and the toolbar has to stay usable
   * for a second press to be told so. */
  const imageUploading = $derived(leases.size > 0 && !picking);

  let progress = $state.raw<UploadProgress | null>(null);
  /** `batchTotal` is above 1 only for several files. Their bar counts files: each transfer starts
   * at zero bytes, so a bar of bytes would run backwards at every file. */
  let batchTotal = $state(0);
  let batchDone = $state(0);
  const uploadBatch = $derived(
    batchTotal > 1 ? { done: Math.min(batchDone, batchTotal), total: batchTotal } : null,
  );
  /** `null` when the browser does not say. */
  const uploadPercent = $derived.by(() => {
    if (!uploadBatch) return progress ? progressPercent(progress) : null;
    const current = progress && progress.total > 0 ? progress.loaded / progress.total : 0;
    const share = (uploadBatch.done + current) / uploadBatch.total;
    return Math.max(0, Math.min(100, Math.round(share * 100)));
  });
  const uploadProgressKnown = $derived(uploadBatch !== null || progressIsMeasurable(progress));

  /** What one attempt has done so far. Unguarded, because `destroy` empties it too. */
  function resetAttemptState() {
    batchTotal = 0;
    batchDone = 0;
    progress = null;
  }

  /** The row, the attempt's counters and the files kept for a Retry. */
  function clearImageStatus() {
    status.clear();
    resetAttemptState();
    failedFiles = [];
  }

  /** The fade and Dismiss. An upload that is still running keeps its counters. */
  function retireStatusRow() {
    if (imageUploading) status.hide();
    else clearImageStatus();
  }

  /** A report that is not an attempt's own result. Beside a pending Retry, an error says
   * what the button is for. */
  function showImageStatus(message: string, kind: ImageStatusKind = "error") {
    const retryShows = kind === "error" && failedFiles.length > 0;
    status.write(
      retryShows ? `${message} ${messages.retryPending(failedFiles.length)}` : message,
      kind,
    );
  }

  const withSkipped = (message: string, skipped: number) =>
    skipped ? `${message} ${messages.filesSkipped(skipped)}` : message;

  /** An attempt's closing row. Files left out of it make even a success an error row. */
  function showResult(message: string, skipped: number, kind: "error" | "success" = "error") {
    status.write(withSkipped(message, skipped), skipped ? "error" : kind);
  }

  /** `untrack`, because the host's handler must not become a dependency of the effect. */
  let reportedUploading = false;
  function tellHost(uploading: boolean) {
    if (uploading === reportedUploading) return;
    reportedUploading = uploading;
    untrack(() => opts.onUploadingChange(uploading));
  }
  /** Runs in the component's effect, so that the host hears a change once it has settled. */
  const reportUploading = () => tellHost(imageUploading);

  function abortLeases() {
    for (const [controller, editor] of leases) abortUploadLock(editor, controller);
    leases.clear();
  }

  /** The user's Cancel: a notice, not an error, and nothing to retry. Not for an open dialog,
   * which would lose the file being chosen. */
  function cancelUpload() {
    if (!latch.guard() || !imageUploading) return;
    abortLeases();
    resetAttemptState();
    showImageStatus(messages.uploadCancelled, "notice");
  }

  /** The document is being replaced, or is no longer editable: every upload and pending Retry
   * belonged to it. The host hears `false` now, before the pending `onchange` goes out. */
  function abandonUploads() {
    if (!latch.guard()) return;
    const wasUploading = imageUploading;
    abortLeases();
    pickAbort = null;
    clearImageStatus();
    if (wasUploading) showImageStatus(messages.uploadCancelled, "notice");
    tellHost(false);
  }

  /** Take the editor's one upload slot, or say why it is taken. A new upload clears the last
   * one's row. A pick keeps a pending Retry, because the dialog may be cancelled. */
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
    if (phase === "upload" || failedFiles.length === 0) clearImageStatus();
    return controller;
  }

  function releaseUpload(controller: AbortController, editor = leases.get(controller)): void {
    leases.delete(controller);
    if (editor) releaseUploadLock(editor, controller);
    if (leases.size === 0) progress = null;
  }

  /** Picker → upload → insert at the caret, for the toolbar and the slash palette. A second
   * press while the native dialog is still open reports (not an abort): killing the first
   * dialog mid-browse would swallow the user's eventual selection. `beforeUpload` runs once
   * a file is chosen; `false` drops it. */
  async function pickImage(beforeUpload?: () => boolean) {
    if (!latch.guard()) return;
    if (pickAbort) {
      showImageStatus(messages.pickerOpen);
      return;
    }
    // Before the dialog opens: one that could not insert the chosen file looks as if it worked.
    const editor = liveEditor(opts.getEditor());
    if (!editor) {
      reportDegradation(
        "image picker pressed with no live editor — the file could not be inserted.",
      );
      return;
    }
    const controller = acquireUpload(editor, "pick");
    if (!controller) return;
    pickAbort = controller;
    let file: File | null = null;
    try {
      file = await pickImageFile("image/*", opts.getWrapEl() ?? undefined, controller.signal);
    } catch (error) {
      // The host's `getWrapEl` threw. The slot is released below.
      reportDegradation("image picker failed before the dialog opened.", error);
    } finally {
      if (pickAbort === controller) pickAbort = null;
    }
    if (latch.guard() && file && (beforeUpload?.() ?? true)) {
      setUploadLockPhase(editor, controller, "upload");
      await uploadAndInsert([file], { editor, lease: controller });
    } else {
      releaseUpload(controller, editor);
    }
  }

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

  const refusalFor = (file: File) => uploadRefusalFor(file, opts.getMaxBytes?.(), messages);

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
      warnUploadNotConfigured();
      showImageStatus(messages.uploadNotConfigured);
      return giveUp();
    }
    // Refused files never start an attempt, which would drop a pending Retry.
    const refusals = files.map(refusalFor);
    if (refusals.every((refusal) => refusal !== null)) {
      showImageStatus(withSkipped(refusals[0]!, skipped));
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
    // An abandoned request can still report progress; it must not move the next one's bar.
    const onProgress = (p: UploadProgress) => {
      if (latch.guard() && !signal.aborted) progress = p;
    };
    const keepForRetry = (left: File[], error: string) => {
      failedFiles = left.filter((file) => !refusalFor(file));
      showResult(
        inserted > 0 ? messages.partialImagesInserted(inserted, files.length, error) : error,
        skipped,
      );
      status.keep();
    };
    const anchor = createInsertAnchor(editor, at);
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

  /** Clears nothing: the attempt can still be refused, and clears the row when it starts. */
  function retryUpload() {
    if (failedFiles.length === 0 || !latch.guard()) return;
    fireAndForget(uploadAndInsert(failedFiles));
  }

  function destroy() {
    if (!latch.close()) return;
    abortLeases();
    pickAbort = null;
    clearImageStatus();
    status.destroy();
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
    get imageUploading() {
      return imageUploading;
    },
    /** The live status message, or `null` when no row is showing. */
    get imageStatus() {
      return status.message;
    },
    get imageStatusKind() {
      return status.kind;
    },
    /** Only beside an error: next to a later success it would send a different, older file. */
    get canRetryUpload() {
      return status.kind === "error" && failedFiles.length > 0 && !imageUploading;
    },
    cancelUpload,
    abandonUploads,
    reportUploading,
    pickImage,
    uploadAndInsert,
    insertImage,
    showImageStatus,
    dismissImageStatus: retireStatusRow,
    pauseStatusExpiry: status.pause,
    resumeStatusExpiry: status.resume,
    releaseStatusPauses: status.releaseHolds,
    retryUpload,
    destroy,
  };
}

export type UploadState = ReturnType<typeof createUploadState>;
