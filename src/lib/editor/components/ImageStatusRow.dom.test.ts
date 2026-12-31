/**
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, tick, unmount } from "svelte";
import ImageStatusRow from "./ImageStatusRow.svelte";
import { createUploadState, type UploadState } from "../state/upload.svelte";
import { DEFAULT_MESSAGES } from "../messages";

// The row is a view over `UploadState`, so a stub is enough to pin when the expiry timer is held
// and released.

function makeUpload() {
  return {
    imageStatus: "Image upload failed.",
    imageStatusKind: "error" as const,
    uploadProgressKnown: false,
    uploadPercent: null,
    imageUploading: false,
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
    // The row is gated on a status, but the regions are not: a region that enters the tree with its
    // text announces nothing.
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
    // A cancel is something the user asked for, so it is not presented as an error.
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
    // `focusout` fires on the button being left, so resuming on each would let the row fade while a
    // keyboard user tabs through it.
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
    // A `pointerleave` always releases the pointer hold, or the row would never fade after the
    // focus hold ends.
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
    // A batch's counters survive its end, so without a gate a finished batch would keep a bar at
    // 100%.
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
  });

  it("shows the row, bar and Cancel with nothing reported, and says so", async () => {
    const instance = await mountRow(silent() as unknown as ReturnType<typeof makeUpload>);

    const row = document.body.querySelector(".ed-imgstatus");
    expect(row?.textContent).toContain(DEFAULT_MESSAGES.uploadingImage);
    expect(row?.querySelector('[role="progressbar"]')).not.toBeNull();
    // Nothing to dismiss: the row lasts as long as the upload.
    expect([...row!.querySelectorAll("button")].map((b) => b.textContent?.trim())).toEqual([
      "Cancel",
    ]);
    expect(document.body.querySelector('[role="status"]')?.textContent).toBe(
      DEFAULT_MESSAGES.uploadingImage,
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
    // A removed row fires no `pointerleave` or `focusout`, so an `$effect` keyed on the row
    // releases its holds. Unmount is the case a plain stub can drive.
    const upload = makeUpload();
    const instance = await mountRow(upload);
    unmount(instance);
    expect(upload.releaseStatusPauses).toHaveBeenCalledOnce();
  });
});
