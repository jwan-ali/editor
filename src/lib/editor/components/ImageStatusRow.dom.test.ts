/**
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, tick, unmount } from "svelte";
import ImageStatusRow from "./ImageStatusRow.svelte";
import { createUploadState, type UploadState } from "../state/upload.svelte";
import { UPLOADING_IMAGE_MESSAGE } from "../constants";
import { DEFAULT_MESSAGES } from "../messages";

// The row is a view over `UploadState`: it reads a handful of fields and calls
// four of its methods. A stub is enough to pin the one behaviour the view owns —
// when the expiry timer is paused, resumed and released.

/** The fields this component reads, with a failed upload that offers Retry. */
function makeUpload() {
  return {
    imageStatus: "Image upload failed.",
    imageStatusKind: "error" as const,
    uploadProgressKnown: false,
    uploadPercent: null,
    imageUploading: false,
    canCancelUpload: false,
    canRetryUpload: true,
    pauseStatusExpiry: vi.fn(),
    resumeStatusExpiry: vi.fn(),
    releaseStatusPauses: vi.fn(),
  };
}

async function mountRow(upload: ReturnType<typeof makeUpload>) {
  const instance = mount(ImageStatusRow, {
    target: document.body,
    props: {
      upload: upload as unknown as UploadState,
      onaction: vi.fn(),
    },
  });
  await Promise.resolve();
  return instance;
}

function rowButtons(): HTMLButtonElement[] {
  return [...document.body.querySelectorAll<HTMLButtonElement>(".ed-imgstatus button")];
}

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("ImageStatusRow.svelte", () => {
  it("mounts its announcement regions before any message arrives", async () => {
    // The row is gated on a status, but the two regions are not: a region that
    // enters the tree in the same frame as its text announces nothing, and the
    // success arm is the one that silently lost its message.
    const upload = { ...makeUpload(), imageStatus: null, imageStatusKind: null };
    const instance = await mountRow(upload as unknown as ReturnType<typeof makeUpload>);

    expect(document.body.querySelector(".ed-imgstatus")).toBeNull();
    expect(document.body.querySelector('[role="status"]')?.textContent).toBe("");
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe("");

    await unmount(instance);
  });

  it("announces a success in the polite region and a failure in the alert one", async () => {
    // One region per urgency, so the wrong one is simply empty and `role` is
    // never rewritten on a mounted node.
    const failed = await mountRow(makeUpload());
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe("Image upload failed.");
    expect(document.body.querySelector('[role="status"]')?.textContent).toBe("");
    await unmount(failed);

    const inserted = {
      ...makeUpload(),
      imageStatus: "Image inserted.",
      imageStatusKind: "success",
    };
    const ok = await mountRow(inserted as unknown as ReturnType<typeof makeUpload>);
    expect(document.body.querySelector('[role="status"]')?.textContent).toBe("Image inserted.");
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe("");
    await unmount(ok);
  });

  it("announces a cancel as a polite notice, not a failure", async () => {
    // A cancel is something the user ASKED for. It must not reach the assertive
    // arm, the destructive colour or the alert icon — those are the failure
    // arm's, and borrowing them reports the user's own choice as an error.
    const cancelled = {
      ...makeUpload(),
      imageStatus: "Image upload cancelled.",
      imageStatusKind: "notice" as const,
      canRetryUpload: false,
    };
    const instance = await mountRow(cancelled as unknown as ReturnType<typeof makeUpload>);

    expect(document.body.querySelector('[role="status"]')?.textContent).toBe(
      "Image upload cancelled.",
    );
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe("");
    expect(
      document.body.querySelector(".ed-imgstatus")?.classList.contains("is-ok"),
      "the non-fault colour is applied",
    ).toBe(true);

    await unmount(instance);
  });

  it("stays paused while focus moves between the row’s own buttons", async () => {
    // `focusout` fires on the button being LEFT, so resuming on every one of
    // them re-armed the expiry timer between each pair of tabs and let the row
    // fade while a keyboard user was still tabbing through its controls.
    const upload = makeUpload();
    const instance = await mountRow(upload);
    const [retry, dismiss] = rowButtons();
    expect(retry).toBeDefined();
    expect(dismiss).toBeDefined();

    retry!.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: dismiss! }));
    expect(upload.resumeStatusExpiry).not.toHaveBeenCalled();

    // The pointer is a SECOND pause reason, named on its own call: the store
    // holds the fade until both reasons have resumed.
    document.body.querySelector(".ed-imgstatus")!.dispatchEvent(new Event("pointerenter"));
    expect(upload.pauseStatusExpiry).toHaveBeenCalledWith("pointer");

    // Focus genuinely leaving the row is still the resume signal.
    dismiss!.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null }));
    expect(upload.resumeStatusExpiry).toHaveBeenCalledTimes(1);
    expect(upload.resumeStatusExpiry).toHaveBeenCalledWith("focus");

    await unmount(instance);
  });

  it("releases the pointer hold even while focus stays inside the row", async () => {
    // The reason set is the containment test: a `pointerleave` that skipped
    // `resumeStatusExpiry` left `'pointer'` recorded after the focus reason
    // resumed, so the row never faded again. Focus staying inside is the
    // `'focus'` reason's job, not a reason to keep the pointer one.
    const upload = makeUpload();
    const instance = await mountRow(upload);
    const [retry] = rowButtons();
    retry!.focus();
    expect(document.activeElement).toBe(retry);

    document.body.querySelector(".ed-imgstatus")!.dispatchEvent(new Event("pointerleave"));
    expect(upload.resumeStatusExpiry).toHaveBeenCalledWith("pointer");

    await unmount(instance);
  });

  it("draws the bar only while a transfer runs, and names the unit it counts", async () => {
    // The attempt's counters survive the attempt ENDING (`resetAttemptState`
    // runs on cancel, on the stale clear and on the next acquire), so a
    // finished BATCH left a determinate bar at 100% beside its success sentence,
    // while a single upload cleared `progress` on lease release and showed none.
    const finished = {
      ...makeUpload(),
      imageStatus: "Image inserted.",
      imageStatusKind: "success" as const,
      canRetryUpload: false,
      uploadProgressKnown: true,
      uploadPercent: 100,
      uploadBatch: { done: 3, total: 3 },
    };
    const idle = await mountRow(finished as unknown as ReturnType<typeof makeUpload>);
    expect(document.body.querySelector('[role="progressbar"]')).toBeNull();
    await unmount(idle);

    // `aria-valuenow` is a PERCENTAGE while the sentences beside it count
    // FILES, so the bar carries the counts as its value text.
    const running = {
      ...finished,
      imageStatus: "Uploading images…",
      imageStatusKind: "notice" as const,
      imageUploading: true,
      uploadPercent: 40,
      uploadBatch: { done: 2, total: 5 },
    };
    const bar = await mountRow(running as unknown as ReturnType<typeof makeUpload>);
    const el = document.body.querySelector('[role="progressbar"]');
    expect(el).not.toBeNull();
    expect(el?.getAttribute("aria-valuetext")).toBe("2 of 5 images");
    expect(el?.getAttribute("aria-label")).toBe("Image upload progress");
    expect(el?.getAttribute("aria-valuenow")).toBe("40");
    await unmount(bar);

    // No total reported: a bar with no amount, and nothing claiming one.
    const unknown = { ...running, uploadProgressKnown: false };
    const sheen = await mountRow(unknown as unknown as ReturnType<typeof makeUpload>);
    const busy = document.body.querySelector('[role="progressbar"]');
    expect(busy?.getAttribute("aria-label")).toBe("Image upload in progress");
    expect(busy?.hasAttribute("aria-valuenow")).toBe(false);
    expect(busy?.hasAttribute("aria-valuetext")).toBe(false);
    await unmount(sheen);
  });
});

describe("ImageStatusRow during an upload", () => {
  const silent = () => ({
    ...makeUpload(),
    imageStatus: null,
    imageStatusKind: null,
    canRetryUpload: false,
    imageUploading: true,
    canCancelUpload: true,
  });

  it("shows the row, bar and Cancel with nothing reported, and says so", async () => {
    const instance = await mountRow(silent() as unknown as ReturnType<typeof makeUpload>);

    const row = document.body.querySelector(".ed-imgstatus");
    expect(row?.textContent).toContain(UPLOADING_IMAGE_MESSAGE);
    expect(row?.querySelector('[role="progressbar"]')).not.toBeNull();
    // Nothing to dismiss: the row lasts as long as the upload.
    expect([...row!.querySelectorAll("button")].map((b) => b.textContent?.trim())).toEqual([
      "Cancel",
    ]);
    expect(document.body.querySelector('[role="status"]')?.textContent).toBe(
      UPLOADING_IMAGE_MESSAGE,
    );
    await unmount(instance);
  });

  it("hands focus from Cancel to Dismiss when the upload finishes under it", async () => {
    let finish!: (result: { url: string }) => void;
    const editor = {
      isDestroyed: false,
      chain: () => ({ focus: () => ({ setImage: () => ({ run: () => {} }) }) }),
    };
    const upload = createUploadState({
      messages: DEFAULT_MESSAGES,
      canUpload: () => true,
      onUploadingChange: () => {},
      getEditor: () => editor as never,
      doUpload: () => new Promise((r) => (finish = r)),
      getWrapEl: () => null,
    });
    const instance = await mountRow(upload as unknown as ReturnType<typeof makeUpload>);
    const done = upload.uploadAndInsert([
      new File([new Uint8Array(1)], "a.png", { type: "image/png" }),
    ]);
    flushSync();
    const button = (name: string) =>
      [...document.body.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);
    button("Cancel")!.focus();
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));

    finish({ url: "/u.png" });
    await done;
    await tick();
    await tick();

    expect(button("Cancel")).toBeUndefined();
    expect(document.activeElement).toBe(button("Dismiss"));
    await unmount(instance);
    upload.destroy();
  });
});

describe("ImageStatusRow teardown", () => {
  it("releases the status holds on unmount", async () => {
    // The row's listeners TAKE the holds; a removed row fires no
    // `pointerleave`/`focusout`, so teardown has to give them back or the next
    // status row never fades. The release is an `$effect` keyed on the row's
    // presence — the `{#if}` the component renders around it — so removing the
    // row and destroying the component both land here. (A re-render test would
    // need a reactive stub; `Editor.svelte` mounts this component for the
    // editor's life, so unmount is the case a test can drive with a plain
    // object.)
    const upload = makeUpload();
    const instance = await mountRow(upload);
    unmount(instance);
    expect(upload.releaseStatusPauses).toHaveBeenCalledOnce();
  });
});
