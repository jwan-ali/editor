/**
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { resolve } from "node:path";
import { createUploadState } from "./upload.svelte";
import type { UploadResult } from "../upload";
import { IMAGE_STATUS_MS, UPLOAD_CANCELLED_MESSAGE } from "../constants";
import { acquireUploadLock, releaseUploadLock } from "../upload-lock";
import { blankSourceComments } from "../testing/fence-blank";
import { readSource } from "../testing/read-source";
import { DEFAULT_MESSAGES } from "../messages";

// The upload UI state extracted from Editor.svelte: status line + spinner +
// picker flow. The editor/upload/picker-mount are injected, so this drives
// the whole lifecycle with stubs — same idiom as the other state tests. See
// docs/details/editor-upload.md §`state/upload.svelte.ts`.

describe("upload state", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function makeState(
    overrides: {
      getEditor?: () => unknown;
      doUpload?: (file: File) => Promise<UploadResult>;
      getWrapEl?: () => HTMLElement | null | undefined;
    } = {},
  ) {
    const upload = vi.fn(
      overrides.doUpload ?? (() => Promise.resolve({ url: "/u.png" })),
    ) as unknown as (file: File) => Promise<UploadResult>;
    const state = createUploadState({
      messages: DEFAULT_MESSAGES,
      canUpload: () => true,
      onUploadingChange: () => {},
      getEditor: (overrides.getEditor ?? (() => null)) as () => never,
      doUpload: upload,
      getWrapEl: overrides.getWrapEl ?? (() => null),
    });
    return { state, upload };
  }

  it("showImageStatus sets the message and auto-clears it", async () => {
    const { state } = makeState();
    state.showImageStatus("boom");
    expect(state.imageStatus).toBe("boom");
    await vi.advanceTimersByTimeAsync(IMAGE_STATUS_MS);
    expect(state.imageStatus).toBe(null);
  });

  it("a second status resets the auto-clear window (no premature clear)", async () => {
    const { state } = makeState();
    state.showImageStatus("first");
    await vi.advanceTimersByTimeAsync(3000);
    state.showImageStatus("second");
    await vi.advanceTimersByTimeAsync(3000);
    // 3s after the SECOND message: still visible (first timer was cleared).
    expect(state.imageStatus).toBe("second");
    await vi.advanceTimersByTimeAsync(2000);
    expect(state.imageStatus).toBe(null);
  });

  it("a focus resume cannot arm the fade while the pointer still holds it", async () => {
    const { state } = makeState();
    state.showImageStatus("boom");
    state.pauseStatusExpiry("focus");
    state.pauseStatusExpiry("pointer");
    // Focus leaves the row while the pointer is parked on it.
    state.resumeStatusExpiry("focus");
    await vi.advanceTimersByTimeAsync(IMAGE_STATUS_MS);
    expect(state.imageStatus, "the hover still holds the row").toBe("boom");
    state.resumeStatusExpiry("pointer");
    await vi.advanceTimersByTimeAsync(IMAGE_STATUS_MS);
    expect(state.imageStatus).toBe(null);
  });

  it("a NEW status does not arm the fade while a reason still holds the row", async () => {
    // `showImageStatus` used to arm unconditionally: the pause set gated only
    // the RESUME path, so a second surface reporting while the pointer rested
    // on the row started the fade from under it — and nothing was left to
    // re-pause, because the pointer had not moved.
    const { state } = makeState();
    state.showImageStatus("first");
    state.pauseStatusExpiry("pointer");
    state.showImageStatus("second");
    await vi.advanceTimersByTimeAsync(IMAGE_STATUS_MS * 2);
    expect(state.imageStatus, "the hover still holds it").toBe("second");
    state.resumeStatusExpiry("pointer");
    await vi.advanceTimersByTimeAsync(IMAGE_STATUS_MS);
    expect(state.imageStatus).toBe(null);
  });

  it("does not blank a held row to re-announce it", () => {
    // The blank-then-write is how a repeated sentence is spoken twice, and it
    // unmounts the row: under a parked pointer that loses the hold the pause
    // records, because the remounted row gets no new `pointerenter`.
    const { state } = makeState();
    state.showImageStatus("same");
    state.pauseStatusExpiry("pointer");
    state.showImageStatus("same");
    expect(state.imageStatus).toBe("same");
  });

  it("offers Retry only for an ERROR row", async () => {
    // The row's kind and the retry set are two writes, so a host reporting a
    // confirmation over a pending retry left a green row beside a Retry that
    // re-uploads the older failed file. Retry is a property OF the error row.
    const editor = {
      isDestroyed: false,
      chain: () => ({ focus: () => ({ setImage: () => ({ run: () => {} }) }) }),
    };
    const { state } = makeState({
      getEditor: () => editor,
      doUpload: () => Promise.resolve({ error: "too big" }),
    });
    await state.uploadAndInsert(new File([new Uint8Array(1)], "a.png", { type: "image/png" }));
    expect(state.canRetryUpload).toBe(true);

    state.showImageStatus("Image inserted.", "success");
    expect(state.canRetryUpload, "a success row carries no Retry").toBe(false);
  });

  it("destroy stops the auto-clear timer and clears the status (teardown contract)", async () => {
    const { state } = makeState();
    state.showImageStatus("boom");
    state.destroy();
    await vi.advanceTimersByTimeAsync(10_000);
    // The file header calls destroy "the one place that owns the status
    // invariant", so it clears the row rather than leaving a destroyed
    // store reporting a live message (and a populated retry set). The
    // auto-clear timer is gone too — no post-teardown write either way.
    expect(state.imageStatus).toBe(null);
    expect(state.canRetryUpload).toBe(false);
  });

  it("destroy is IDEMPOTENT, like every sibling store's", () => {
    // THE MUTATION THIS GUARDS: replacing `if (!latch.close()) return;` with a
    // bare `latch.close()` re-runs the whole body on a second call — the abort
    // loop, `clearImageStatus()`, `progress = null`. Every resource released
    // below happens to be idempotent, which is exactly why nothing noticed.
    const { state } = makeState();
    state.destroy();
    expect(() => state.destroy()).not.toThrow();
    expect(() => state.destroy()).not.toThrow();
    expect(state.imageStatus).toBe(null);
    expect(state.uploadPercent).toBe(null);
  });

  it("uploadAndInsert sets the spinner while running and routes errors to the status line", async () => {
    let resolveUpload: (r: { error: string }) => void = () => {};
    const { state } = makeState({
      getEditor: () => ({ chain: () => ({ focus: () => ({ run: () => {} }) }) }),
      doUpload: () =>
        new Promise((resolve) => {
          resolveUpload = resolve;
        }),
    });
    const file = new File([new Uint8Array(1)], "x.png", { type: "image/png" });
    const done = state.uploadAndInsert(file);
    await Promise.resolve();
    expect(state.imageUploading).toBe(true);
    resolveUpload({ error: "too big" });
    await done;
    expect(state.imageUploading).toBe(false);
    expect(state.imageStatus).toBe("too big");
  });

  // One question, two names: `canCancelUpload` and `imageUploading` must answer
  // together, in every phase, including the pick phase where both are false.
  // The status row shows an indeterminate spinner beside a Cancel that
  // disagrees with it when they do not.
  it("agrees with imageUploading in every phase, because it IS that question", async () => {
    let resolveUpload: (result: { url: string }) => void = () => {};
    const editor = {
      isDestroyed: false,
      chain: () => ({ focus: () => ({ setImage: () => ({ run: () => {} }) }) }),
    };
    const { state } = makeState({
      getEditor: () => editor,
      doUpload: () =>
        new Promise((resolve) => {
          resolveUpload = resolve;
        }),
    });
    // Idle.
    expect(state.canCancelUpload).toBe(state.imageUploading);
    // PICK phase: both false — a Cancel must not be offered while the native
    // dialog is open, because `pickImage` reports a second press rather than
    // killing the dialog. This is the phase where the two names differ.
    const pending = state.pickImage();
    const input = document.body.querySelector('input[type="file"]');
    Object.defineProperty(input!, "files", { configurable: true, value: [] });
    input!.dispatchEvent(new Event("change"));
    await Promise.resolve();
    await Promise.resolve();
    expect(state.canCancelUpload).toBe(state.imageUploading);
    // Upload phase: both true.
    const file = new File([new Uint8Array(1)], "picked.png", { type: "image/png" });
    const done = state.uploadAndInsert(file);
    await Promise.resolve();
    await Promise.resolve();
    expect(state.imageUploading).toBe(true);
    expect(state.canCancelUpload).toBe(state.imageUploading);
    resolveUpload({ url: "/uploads/picked.png" });
    await done;
    await pending;
    expect(state.canCancelUpload).toBe(state.imageUploading);
    expect(state.imageUploading).toBe(false);
  });

  it("every async entry point hands its promise to fireAndForget", () => {
    // `pickImage` is exported and wired BARE (`Editor.svelte` passes it to
    // `Toolbar` as `() => void`), so an unwrapped promise has no handler at all
    // and a `throw` surfaces as an unhandled rejection with no status row.
    //
    // A SHAPE fence over the module's own source, because the failure is
    // invisible from the outside: `uploadAndInsertImageAt` swallows its own
    // failures, so no behavioural test can tell a wrapped call from an
    // unwrapped one while both work. Derived from the call the sites actually
    // make — the module's own async verbs — so a fourth entry point is
    // covered for free.
    //
    // The module's OWN reader, `blankSourceComments`, not a hand-rolled strip:
    // this file contains `pickImageFile('image/*', …)` — a string literal with
    // a slash-star in it — and a naive `/\*…\*/` pairs that `/*` with the
    // first real `*/` fifty lines later, blanking every call site between
    // them. See docs/details/editor-testing.md §A fence's READER is a fence.
    const src = blankSourceComments(
      readSource(resolve(process.cwd(), "src/lib/editor/state/upload.svelte.ts")),
    );
    // A call is HANDLED if something takes its promise: `await`, `return`,
    // `yield`, or `fireAndForget`. Everything else is dropped on the floor.
    // Declarations are not calls.
    const HANDLED = /(?:await|return|yield|fireAndForget\s*\(\s*)$/;
    const bare = [
      ...src.matchAll(/(uploadAndInsert|uploadAndInsertFiles|uploadAndInsertImageAt)\s*\(/g),
    ]
      .map((m) => ({
        name: m[1],
        before: src.slice(Math.max(0, m.index - 60), m.index),
        text: src.slice(m.index, m.index + 40),
      }))
      .filter((m) => !/\bfunction\s*$/.test(m.before.replace(/\n/g, " ")))
      .filter((m) => !HANDLED.test(m.before.replace(/\s+$/, "")))
      .map((m) => m.text);
    expect(bare, "every async upload call is awaited, returned, or fire-and-forgotten").toEqual([]);
    // Non-vacuity: the reader found call sites and recognised the wrapper, or
    // "no bare call" would also be true of a file that calls nothing.
    expect(src).toContain("fireAndForget(");
    expect(src, "the reader saw call sites").toMatch(/uploadAndInsert\w*\s*\(/);
  });

  it("keeps the spinner active while a picked file uploads", async () => {
    let resolveUpload: (result: { url: string }) => void = () => {};
    const editor = {
      isDestroyed: false,
      chain: () => ({ focus: () => ({ setImage: () => ({ run: () => {} }) }) }),
    };
    const { state } = makeState({
      getEditor: () => editor,
      doUpload: () =>
        new Promise((resolve) => {
          resolveUpload = resolve;
        }),
    });
    const file = new File([new Uint8Array(1)], "picked.png", { type: "image/png" });
    void state.pickImage();
    const input = document.body.querySelector('input[type="file"]');
    expect(input).not.toBeNull();
    Object.defineProperty(input!, "files", { configurable: true, value: [file] });
    input!.dispatchEvent(new Event("change"));
    await Promise.resolve();
    await Promise.resolve();
    expect(state.imageUploading).toBe(true);
    resolveUpload({ url: "/uploads/picked.png" });
    // Flush the microtask queue rather than `await pending`: `pickImage` hands
    // its upload to `fireAndForget`, so the promise it returns settles when
    // the PICK settles, not when the upload does. `await pending` would reach
    // through that wrapper to learn an upload had finished — a fact about the
    // caller's sequencing rather than about the store — and it would still
    // have passed had the wrapper silently dropped the upload entirely. The
    // observable is `imageUploading`, so that is what the flush waits for.
    await vi.advanceTimersByTimeAsync(0);
    expect(state.imageUploading, "the upload settled").toBe(false);
  });

  it("showImageStatus after destroy is ignored (no post-teardown re-arm)", async () => {
    const { state } = makeState();
    state.destroy();
    state.showImageStatus("late");
    expect(state.imageStatus).toBe(null);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state.imageStatus).toBe(null);
  });

  it("uploadAndInsert is a no-op without an editor (not yet mounted)", async () => {
    const { state, upload } = makeState();
    await state.uploadAndInsert(new File([new Uint8Array(1)], "x.png", { type: "image/png" }));
    expect(upload).not.toHaveBeenCalled();
    expect(state.imageUploading).toBe(false);
  });

  it("destroy aborts a pending pick (unmount with the dialog open releases the input)", async () => {
    // A LIVE editor, not the suite default `() => null`: the subject here is
    // the abort releasing the transient input. Running it editorless passes
    // for the wrong reason — `pickImage` opens the native dialog anyway and
    // then drops the file, so "no upload" holds without the abort doing
    // anything. The editorless case bails before the dialog, which is the
    // next test.
    const editor = { isDestroyed: false };
    const { state, upload } = makeState({ getEditor: () => editor });
    const pending = state.pickImage();
    expect(document.body.querySelector('input[type="file"]')).not.toBeNull();
    state.destroy();
    await pending;
    expect(document.body.querySelector('input[type="file"]')).toBeNull();
    expect(upload).not.toHaveBeenCalled();
  });

  it("pickImage with no live editor never opens the native dialog", async () => {
    // The half the case above could not reach. Opening the OS file browser
    // against a missing editor means the user picks a file and gets no status
    // row, no upload and no explanation — a dialog that cannot do anything is
    // worse than a refusal, because it looks like it worked.
    //
    // `console.ERROR`, not `console.warn`: the report goes through
    // `reportDegradation`, the module's one logging seam, which logs a defect
    // at error level and gates on DEV. This is an impossible wiring state
    // rather than a recoverable one — the shipped toolbar cannot reach it.
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { state, upload } = makeState();
    await state.pickImage();
    expect(document.body.querySelector('input[type="file"]')).toBeNull();
    expect(upload).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalled();
  });

  it("failed upload arms Retry; retry re-attempts the same file", async () => {
    const editor = {
      isDestroyed: false,
      chain: () => ({ focus: () => ({ setImage: () => ({ run: () => {} }) }) }),
    };
    let fail = true;
    const { state, upload } = makeState({
      getEditor: () => editor,
      doUpload: () =>
        Promise.resolve(fail ? { error: "too big" } : { url: "/u.png" }) as Promise<
          { url: string } | { error: string }
        >,
    });
    const file = new File([new Uint8Array(1)], "x.png", { type: "image/png" });
    await state.uploadAndInsert(file);
    expect(state.imageStatus).toBe("too big");
    expect(state.canRetryUpload).toBe(true);
    fail = false;
    state.retryUpload();
    // Retry clears the prior error synchronously, then re-uploads.
    expect(state.imageStatus).toBe(null);
    await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
    expect(state.canRetryUpload).toBe(false);
  });

  it("retryable failure persists past the fade window until Retry/Dismiss", async () => {
    const editor = {
      isDestroyed: false,
      chain: () => ({ focus: () => ({ setImage: () => ({ run: () => {} }) }) }),
    };
    const { state } = makeState({
      getEditor: () => editor,
      doUpload: () => Promise.resolve({ error: "too big" }),
    });
    const file = new File([new Uint8Array(1)], "x.png", { type: "image/png" });
    await state.uploadAndInsert(file);
    expect(state.imageStatus).toBe("too big");
    // Past the transient fade window the row (and its Retry) survives…
    await vi.advanceTimersByTimeAsync(IMAGE_STATUS_MS + 1000);
    expect(state.imageStatus).toBe("too big");
    expect(state.canRetryUpload).toBe(true);
    // …until the user dismisses it.
    state.dismissImageStatus();
    expect(state.imageStatus).toBe(null);
    expect(state.canRetryUpload).toBe(false);
  });

  it("a retry that fails again keeps its fresh error row and stays retryable", async () => {
    // `retryUpload`'s completion handler must not clear the row: `done` covers
    // a success AND a fresh retryable row — both of which have already
    // REPLACED the row a clear would remove. A retry into a second failure
    // would lose the error message and the Retry button, and a retry into a
    // success would lose "Image inserted." instantly.
    const editor = {
      isDestroyed: false,
      chain: () => ({ focus: () => ({ setImage: () => ({ run: () => {} }) }) }),
    };
    let attempt = 0;
    const { state } = makeState({
      getEditor: () => editor,
      doUpload: () => {
        attempt += 1;
        return Promise.resolve({ error: `failure ${attempt}` });
      },
    });
    await state.uploadAndInsert(new File([new Uint8Array(1)], "a.png", { type: "image/png" }));
    expect(state.imageStatus).toBe("failure 1");
    expect(state.canRetryUpload).toBe(true);

    state.retryUpload();
    await vi.waitFor(() => expect(state.imageStatus).toBe("failure 2"));
    // Let the completion handler's microtasks land. `vi.waitFor` runs its
    // callback synchronously first, so without this the row is present for
    // every assertion above and gone by the time the frame is painted.
    await vi.advanceTimersByTimeAsync(0);
    expect(state.imageStatus, "the second failure survives the completion handler").toBe(
      "failure 2",
    );
    expect(state.canRetryUpload, "and Retry is still offered").toBe(true);
  });

  it("a successful retry keeps its own success row", async () => {
    // The other direction of the same rule: `acquireUpload` already cleared
    // the stale row at the START of the attempt, so there is nothing left for
    // a caller to clear on ANY outcome.
    const editor = {
      isDestroyed: false,
      chain: () => ({ focus: () => ({ setImage: () => ({ run: () => {} }) }) }),
    };
    let fail = true;
    const { state } = makeState({
      getEditor: () => editor,
      doUpload: () => Promise.resolve(fail ? { error: "too big" } : { url: "/u.png" }),
    });
    await state.uploadAndInsert(new File([new Uint8Array(1)], "a.png", { type: "image/png" }));
    expect(state.imageStatus).toBe("too big");
    fail = false;
    state.retryUpload();
    await vi.waitFor(() => expect(state.canRetryUpload).toBe(false));
    await vi.advanceTimersByTimeAsync(0);
    expect(state.imageStatus, "the confirmation is not cleared instantly").toBeTruthy();
  });

  it("a SILENT failure arms no retry, because there is no row to arm it on", async () => {
    // `uploadAndInsertImageAt` has exactly one unreported failure — the
    // `{ aborted: true }` result — and it returns the same `false` a
    // reported failure does, so the two cannot be told apart: `canRetryUpload`
    // would be true in a state `ImageStatusRow` cannot render (it gates its
    // whole body on `{#if upload.imageStatus}`), silently retaining the file
    // with no message and no Retry. Reachable through the public `uploadImage`
    // host prop.
    const editor = {
      isDestroyed: false,
      chain: () => ({ focus: () => ({ setImage: () => ({ run: () => {} }) }) }),
    };
    const { state } = makeState({
      getEditor: () => editor,
      doUpload: () => Promise.resolve({ aborted: true as const }),
    });
    await state.uploadAndInsert(new File([new Uint8Array(1)], "a.png", { type: "image/png" }));
    expect(state.imageStatus, "nothing was reported").toBe(null);
    expect(state.canRetryUpload, "so nothing is retryable").toBe(false);
  });

  it("cancelUpload cannot cancel the PICK phase, even called directly", async () => {
    // `pickAbort` is registered in `leases` unconditionally, so `leases.size > 0`
    // is true while the native dialog is open and the view's `disabled` was the
    // only thing stopping this. A caller reaching `cancelUpload` directly would
    // abort the pick lease — settling the pick `null` and swallowing the
    // selection the user is still browsing for — then write a cancellation
    // message for an upload that never began.
    //
    // A LIVE editor, so the dialog actually opens and the store takes a REAL
    // pick lease. `acquireUploadLock(editor,'pick')` would not do: that is the
    // per-editor lock `acquireUpload` consults, a different structure from the
    // store's own `leases` map, so a lease taken that way leaves
    // `leases.size === 0` and `cancelUpload` returns early.
    const editor = {
      isDestroyed: false,
      chain: () => ({ focus: () => ({ setImage: () => ({ run: () => {} }) }) }),
    };
    const { state } = makeState({ getEditor: () => editor });
    const pending = state.pickImage();
    expect(document.body.querySelector('input[type="file"]'), "the dialog is open").not.toBeNull();

    // The view's own guard, first: this is the state the button is disabled by.
    expect(state.canCancelUpload, "the view offers no Cancel").toBe(false);

    state.cancelUpload();

    // The observable half of the mutation. Flush the pick's microtasks rather
    // than AWAITING the pick promise: under the correct code the dialog is
    // still open and the promise legitimately never settles. Aborting the
    // lease settles the pick `null` AND releases the transient input, so the
    // input's survival is the assertion that separates them.
    await vi.advanceTimersByTimeAsync(0);
    expect(
      document.body.querySelector('input[type="file"]'),
      "the dialog the user is still browsing survived",
    ).not.toBeNull();
    // …and nothing claimed an upload had been cancelled, for one that never began.
    expect(state.imageStatus).toBe(null);
    state.destroy();
    await pending;
  });

  it.each(["fade", "Dismiss"])(
    "a message retired mid-batch by the %s leaves the upload's progress",
    async (route) => {
      const editor = {
        isDestroyed: false,
        chain: () => ({ focus: () => ({ setImage: () => ({ run: () => {} }) }) }),
      };
      const file = () => new File([new Uint8Array(1)], "a.png", { type: "image/png" });
      const { state } = makeState({
        getEditor: () => editor,
        doUpload: () => new Promise<{ url: string }>(() => {}),
      });
      void state.uploadAndInsertFiles([file(), file()]);
      expect(state.uploadBatch).toEqual({ done: 0, total: 2 });
      await state.uploadAndInsert(file());
      expect(state.imageStatus, "the second upload was refused").not.toBe(null);

      if (route === "fade") await vi.advanceTimersByTimeAsync(IMAGE_STATUS_MS);
      else state.dismissImageStatus();

      expect(state.imageStatus).toBe(null);
      expect(state.uploadBatch).toEqual({ done: 0, total: 2 });
      expect(state.imageUploading).toBe(true);
      state.destroy();
    },
  );

  it("dismissImageStatus dismisses the error and disarms Retry", async () => {
    const { state } = makeState();
    state.showImageStatus("boom");
    state.dismissImageStatus();
    expect(state.imageStatus).toBe(null);
    expect(state.canRetryUpload).toBe(false);
    await vi.advanceTimersByTimeAsync(IMAGE_STATUS_MS);
    expect(state.imageStatus).toBe(null);
  });

  it("a cancel landing mid-batch does not report the files that DID insert", async () => {
    // A cancel can arrive BETWEEN two files, so the batch loop `break`s on
    // `signal.aborted` with `inserted > 0` and an empty `failed` — which must
    // not fall into the success arm and overwrite the "Upload cancelled." row
    // with "Inserted 1 image." The user asked to stop and was told their
    // half-finished paste succeeded, which is both wrong and unactionable.
    //
    // The single-file arm has always got this right (`!ok && reported &&
    // !signal.aborted`), so "a cancel is not a result" is a rule that has to
    // hold in BOTH arms.
    const editor = {
      isDestroyed: false,
      chain: () => ({ focus: () => ({ setImage: () => ({ run: () => {} }) }) }),
    };
    const { state } = makeState({
      getEditor: () => editor,
      doUpload: (file: File) => {
        // Cancel during the SECOND file, so the abort lands AFTER the
        // first has been counted — which is the only timing that reaches
        // the success arm. Cancelling during the first aborts it before
        // it counts, leaving `inserted === 0`, and the arm is never taken.
        if (file.name === "b.png") state.cancelUpload();
        return Promise.resolve({ url: `/${file.name}` });
      },
    });
    const files = ["a.png", "b.png"].map(
      (name) => new File([new Uint8Array(1)], name, { type: "image/png" }),
    );
    await state.uploadAndInsertFiles(files);
    await vi.advanceTimersByTimeAsync(0);
    // The cancellation row survives the batch's completion, rather than being
    // replaced by a success message about the subset that finished first.
    expect(state.imageStatus).toBe(UPLOAD_CANCELLED_MESSAGE);
    expect(state.imageStatusKind).toBe("notice");
    expect(state.imageStatus).not.toContain("nserted");
    // And nothing became retryable: the user did not ask to try again.
    expect(state.canRetryUpload).toBe(false);
  });

  it("batch retry re-attempts every failed file, not just the first", async () => {
    const editor = {
      isDestroyed: false,
      chain: () => ({ focus: () => ({ setImage: () => ({ run: () => {} }) }) }),
    };
    const attempts: string[] = [];
    let failNames = new Set(["a.png", "b.png"]);
    const { state } = makeState({
      getEditor: () => editor,
      doUpload: (file: File) => {
        attempts.push(file.name);
        if (failNames.has(file.name)) return Promise.resolve({ error: "too big" });
        return Promise.resolve({ url: `/${file.name}` });
      },
    });
    const files = ["a.png", "b.png"].map(
      (name) => new File([new Uint8Array(1)], name, { type: "image/png" }),
    );
    await state.uploadAndInsertFiles(files);
    expect(state.canRetryUpload).toBe(true);
    expect(attempts).toEqual(["a.png", "b.png"]);
    failNames = new Set();
    state.retryUpload();
    await vi.waitFor(() => expect(attempts).toEqual(["a.png", "b.png", "a.png", "b.png"]));
    expect(state.canRetryUpload).toBe(false);
  });

  it("a refused Retry keeps the row and the file, instead of dropping both", async () => {
    // `retryUpload` must not clear the status (and with it the failed set)
    // BEFORE the retry is known to be startable: `uploadAndInsertFiles` has
    // four ways to give up in silence — destroyed, no live editor, lease
    // refused, empty batch. Only the lease reports anything, and it reports
    // about the lock rather than the retry.
    const editor = {
      isDestroyed: false,
      chain: () => ({ focus: () => ({ setImage: () => ({ run: () => {} }) }) }),
    };
    const { state, upload } = makeState({
      getEditor: () => editor,
      doUpload: () => Promise.resolve({ error: "too big" }),
    });
    await state.uploadAndInsert(new File([new Uint8Array(1)], "a.png", { type: "image/png" }));
    expect(state.canRetryUpload).toBe(true);

    // A lease the retry cannot take — the pick phase, which `imageUploading`
    // deliberately excludes so the button is still enabled.
    const controller = acquireUploadLock(editor as never, "pick")!;
    const attemptsBefore = (upload as unknown as ReturnType<typeof vi.fn>).mock.calls.length;
    state.retryUpload();
    await vi.waitFor(() => expect(state.imageStatus).toContain("picker is already open"));
    expect(
      (upload as unknown as ReturnType<typeof vi.fn>).mock.calls.length,
      "the retry never started",
    ).toBe(attemptsBefore);
    // The file is still retryable: the row the user was already looking at
    // survived the refusal, so they can press Retry again.
    expect(state.canRetryUpload).toBe(true);

    // …and it is STILL there once the promise chain has fully settled. The two
    // assertions above could not see the defect: `vi.waitFor` runs its
    // callback SYNCHRONOUSLY first, and `retryUpload`'s completion handler
    // runs in the `.then` several microtask ticks later — so the row was
    // present for every assertion above and gone by the time the frame was
    // painted, which is the only moment a user could see it.
    await vi.advanceTimersByTimeAsync(0);
    expect(state.imageStatus, "the refusal survives the completion handler").toContain(
      "picker is already open",
    );
    expect(state.canRetryUpload, "and the file is still retryable afterwards").toBe(true);
    releaseUploadLock(editor as never, controller);
  });

  it("a status write from another surface cannot retire a pending retry", async () => {
    // `showImageStatus` must not re-arm the fade unconditionally, so any report
    // from a surface holding no lease here (the slash palette's error handler,
    // which `Editor.svelte` routes to this same writer) cannot turn a
    // retryable row back into a fading one. The fired timer ends in
    // `clearImageStatus()`, so 5s later the Retry button AND the file behind
    // it would be gone. Reachable with no race: a paste fails, then `/image`
    // fails too.
    const editor = {
      isDestroyed: false,
      chain: () => ({ focus: () => ({ setImage: () => ({ run: () => {} }) }) }),
    };
    const { state } = makeState({
      getEditor: () => editor,
      doUpload: () => Promise.resolve({ error: "too big" }),
    });
    await state.uploadAndInsert(new File([new Uint8Array(1)], "a.png", { type: "image/png" }));
    expect(state.canRetryUpload).toBe(true);

    // The other surface reports, and the message is adopted…
    state.showImageStatus("image command failed");
    expect(state.imageStatus).toBe("image command failed The earlier image can still be retried.");
    // …but the retry set outlives the row that introduced it.
    vi.advanceTimersByTime(IMAGE_STATUS_MS * 2);
    expect(state.canRetryUpload).toBe(true);
  });

  it("shares the per-editor lock with other upload surfaces", async () => {
    const editor = {
      isDestroyed: false,
      chain: () => ({ focus: () => ({ setImage: () => ({ run: () => {} }) }) }),
    };
    const { state, upload } = makeState({ getEditor: () => editor });
    const controller = acquireUploadLock(editor as never, "pick")!;
    await state.uploadAndInsert(new File([new Uint8Array(1)], "x.png", { type: "image/png" }));
    expect(upload).not.toHaveBeenCalled();
    expect(state.imageStatus).toContain("picker is already open");
    releaseUploadLock(editor as never, controller);
  });

  // Progress and cancel. Both are about the one lease this store holds, so
  // both are driven through a real upload rather than a unit call — the bar
  // tracks an ATTEMPT and dies with it, which is only observable once a
  // `doUpload` that reports progress and then settles is involved.

  function deferred<T>() {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  function makeProgressState() {
    const gate = deferred<UploadResult>();
    const upload = vi.fn(
      (
        _file: File,
        _signal?: AbortSignal,
        onProgress?: (p: { loaded: number; total: number }) => void,
      ) => {
        // A host that ignores the third argument proves the store does not
        // depend on the transport reporting anything.
        if (onProgress) {
          onProgress({ loaded: 25, total: 100 });
          onProgress({ loaded: 50, total: 100 });
        }
        return gate.promise;
      },
    ) as unknown as (
      file: File,
      signal?: AbortSignal,
      onProgress?: (p: { loaded: number; total: number }) => void,
    ) => Promise<{ url: string }>;
    const editor = { isDestroyed: false } as never;
    const state = createUploadState({
      messages: DEFAULT_MESSAGES,
      canUpload: () => true,
      onUploadingChange: () => {},
      getEditor: () => editor,
      doUpload: upload,
      getWrapEl: () => null,
    });
    return { state, upload, gate, editor };
  }

  it("reports a measurable percentage while an upload is in flight", async () => {
    const { state, gate } = makeProgressState();
    // No pre-acquired lock: `uploadAndInsert` takes the lease itself, and
    // holding one first makes `acquireUpload` refuse — which is a second
    // thing being tested elsewhere.
    const file = new File(["x"], "a.png", { type: "image/png" });
    const done = state.uploadAndInsert(file);
    // Two events have been delivered synchronously by the stub.
    expect(state.uploadPercent).toBe(50);
    expect(state.uploadProgressKnown).toBe(true);
    expect(state.canCancelUpload).toBe(true);
    gate.resolve({ url: "/u.png" });
    await done;
    // …and the bar is gone with the attempt. The lease is the STORE's to
    // release — a test that reached for `releaseUploadLock` would need the
    // controller it never held.
    expect(state.uploadPercent).toBe(null);
  });

  it("draws an indeterminate bar when the browser will not report a total", async () => {
    const gate = deferred<{ url: string }>();
    const editor = { isDestroyed: false } as never;
    const state = createUploadState({
      messages: DEFAULT_MESSAGES,
      canUpload: () => true,
      onUploadingChange: () => {},
      getEditor: () => editor,
      doUpload: ((
        _f: File,
        _s?: AbortSignal,
        onProgress?: (p: { loaded: number; total: number }) => void,
      ) => {
        // `lengthComputable: false` for a FormData body is the common case,
        // and `total: 0` is how it reaches us.
        onProgress?.({ loaded: 4096, total: 0 });
        return gate.promise;
      }) as never,
      getWrapEl: () => null,
    });
    const done = state.uploadAndInsert(new File(["x"], "a.png", { type: "image/png" }));
    expect(state.uploadPercent).toBe(null);
    expect(state.uploadProgressKnown).toBe(false);
    // Still cancellable: an upload the user cannot see the size of is exactly
    // the one they most want to be able to stop.
    expect(state.canCancelUpload).toBe(true);
    gate.resolve({ url: "/u.png" });
    await done;
  });

  it("a BATCH counts FILES, so its bar never runs backwards", async () => {
    // The defect: one progress channel served the whole batch, and each
    // file's transfer opens with `loaded: 0` — so the percentage the row
    // drew went 100% → 0% at every file boundary, and the user watched a
    // full bar snap back to empty as often as there were files.
    //
    // The bar's UNIT is the file count, and a file count cannot go
    // backwards. Each file's own byte progress still moves the bar WITHIN
    // its share.
    const gates = [deferred<{ url: string }>(), deferred<{ url: string }>()];
    const editor = { isDestroyed: false } as never;
    let fileIndex = 0;
    // The progress channel, captured so the test can drive it — the point
    // is the SEQUENCE of values the row draws, not the upload itself.
    // A HOLDER rather than a `let`: TypeScript narrows a variable that is
    // only assigned inside a callback to `never` at the use site, and
    // `channel?.(…)` is then "not callable".
    const channel: { send?: (p: { loaded: number; total: number }) => void } = {};
    const state = createUploadState({
      messages: DEFAULT_MESSAGES,
      canUpload: () => true,
      onUploadingChange: () => {},
      getEditor: () => editor,
      doUpload: ((
        _f: File,
        _s?: AbortSignal,
        onProgress?: (p: { loaded: number; total: number }) => void,
      ) => {
        channel.send = onProgress;
        return gates[fileIndex]!.promise;
      }) as never,
      getWrapEl: () => null,
    });
    const files = [
      new File(["a"], "a.png", { type: "image/png" }),
      new File(["b"], "b.png", { type: "image/png" }),
    ];
    const done = state.uploadAndInsertFiles(files);
    await Promise.resolve();
    // The bar is KNOWABLE even though the browser reported no total for
    // the bytes: the batch's denominator is a file COUNT.
    expect(state.uploadProgressKnown).toBe(true);
    // File 1 opens at zero — of ITS share, which is half the batch.
    channel.send?.({ loaded: 0, total: 100 });
    expect(state.uploadPercent).toBe(0);
    channel.send?.({ loaded: 50, total: 100 });
    expect(state.uploadPercent).toBe(25);
    // File 1 finishes: half the batch.
    fileIndex = 1;
    gates[0]!.resolve({ url: "/a.png" });
    await vi.advanceTimersByTimeAsync(0);
    expect(state.uploadPercent).toBe(50);
    // File 2 opens at zero — and THE BAR DOES NOT RUN BACKWARDS. This is
    // the whole point: the byte percentage would have gone 100% → 0% here.
    channel.send?.({ loaded: 0, total: 100 });
    expect(state.uploadPercent).toBe(50);
    channel.send?.({ loaded: 100, total: 100 });
    expect(state.uploadPercent).toBe(100);
    gates[1]!.resolve({ url: "/b.png" });
    await done;
    expect(state.uploadPercent).toBe(100);
  });

  it("cancel aborts the lease, keeps the row, and does NOT offer a retry", async () => {
    const { state, gate } = makeProgressState();
    const file = new File(["x"], "a.png", { type: "image/png" });
    const done = state.uploadAndInsert(file);
    expect(state.canCancelUpload).toBe(true);
    state.cancelUpload();
    expect(state.canCancelUpload).toBe(false);
    expect(state.imageStatus).toBe(UPLOAD_CANCELLED_MESSAGE);
    // It is a NOTICE, not an error: the row stays non-fault, so the view draws
    // it neutrally and announces it politely.
    expect(state.imageStatusKind).toBe("notice");
    // A cancel is not a failure: the file is not queued for another attempt.
    expect(state.canRetryUpload).toBe(false);
    // …and the bar is cleared, so it cannot sit frozen mid-way.
    expect(state.uploadPercent).toBe(null);
    gate.resolve({ aborted: true });
    await done;
  });

  it("cancel during the native picker is not offered — it reports instead", () => {
    // `pickImage` deliberately does not kill the first dialog, so a Cancel
    // appearing there would promise something the module refuses to do. The
    // state expresses that by leaving `canCancelUpload` false for the pick
    // phase; this pins the shape of the guard without driving a file dialog.
    const { state } = makeState();
    expect(state.canCancelUpload).toBe(false);
    state.cancelUpload();
    // A no-op, and specifically not a status write: there is nothing to
    // cancel, so saying "cancelled" would be a lie about an upload that never
    // started.
    expect(state.imageStatus).toBe(null);
  });
});

/**
 * `uploadAndInsert`'s post-await writes are ALL under one latch guard.
 *
 * The success arm writes `failedFiles = []`, one line below a `showImageStatus`
 * that guards itself — so a teardown landing across the upload's `await` would put
 * a live `$state` write on a destroyed store.
 *
 * ## Why this is a SHAPE fence, and why that is the POINT
 *
 * The write is not observable: `destroy()` already sets `failedFiles = []`, so the
 * unguarded assignment was a no-op through every public accessor. A behavioural
 * test here would pass against the broken code AND the fixed code — see
 * docs/details/editor-audit-lessons.md §"a rule with no observable consequence
 * needs a fence on its SHAPE".
 *
 * The mutation that must fail this: moving either write back below its own
 * `latch.guard()`.
 */
describe("uploadAndInsert guards its whole post-await block", () => {
  function body(): string {
    const src = readSource(resolve(import.meta.dirname, "upload.svelte.ts"));
    const start = src.indexOf("async function uploadAndInsert(");
    expect(start, "the single-file insert path exists").toBeGreaterThan(-1);
    // Comments stripped first, so prose naming a write cannot satisfy the match.
    // BOTH comment forms, and the line form is here because this reader
    // anchors the body by paren-matching the signature: anchoring on the
    // first `=> {` in the sliced source truncates the extracted body at an
    // inner arrow's closing brace, and the fence then reports zero guards for
    // a function that has one. See docs/details/editor-testing.md §A fence's
    // READER is a fence.
    const code = src
      .slice(start)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    // Paren-match the signature to find the body opener for real: the `)` that
    // closes the parameter list, then the first `{` after it. This is
    // independent of the return type, of any arrow function in the body, and
    // of a brace appearing inside a comment.
    const params = code.indexOf("(");
    let paren = 0;
    let close = -1;
    for (let i = params; i < code.length; i++) {
      if (code[i] === "(") paren++;
      else if (code[i] === ")" && --paren === 0) {
        close = i;
        break;
      }
    }
    expect(close, "the signature closes").toBeGreaterThan(-1);
    let depth = 0;
    for (let i = code.indexOf("{", close); i < code.length; i++) {
      if (code[i] === "{") depth++;
      else if (code[i] === "}" && --depth === 0) return code.slice(0, i + 1);
    }
    throw new Error("unterminated uploadAndInsert body");
  }

  it("hoists ONE latch guard above both arms", () => {
    const b = body();
    // ONE hoist, not two: a second `latch.guard()` deeper in is the asymmetry
    // coming back, and it would satisfy a count of two just as happily. The
    // `return 'abandoned'` spelling is the post-await one — the pre-await guard
    // at the top of the function is a BLOCK (it also releases a handed-over
    // controller), so the two cannot be confused.
    const HOIST = "if (!latch.guard()) return 'abandoned';";
    expect(b.match(/if \(!latch\.guard\(\)\) return 'abandoned';/g) ?? []).toHaveLength(1);
    const guard = b.indexOf(HOIST);
    expect(guard, "the guard exists").toBeGreaterThan(-1);
    // …and it sits above BOTH writes, which is the whole claim.
    expect(b.indexOf("failedFiles = retryable([file])"), "the retry write").toBeGreaterThan(guard);
    expect(b.indexOf("failedFiles = [];"), "the success clear").toBeGreaterThan(guard);
    expect(b.indexOf("showResult(messages.imageInserted"), "the success status").toBeGreaterThan(
      guard,
    );
    // Non-vacuity: the guard must come AFTER the await it protects, or it would
    // be the pre-await guard that already existed and the post-await writes
    // would again be uncovered.
    expect(guard, "the guard is the post-await one").toBeGreaterThan(
      b.indexOf("await insertFile("),
    );
  });
});
