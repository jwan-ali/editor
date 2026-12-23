/**
 *
 * `copyText` is the shared clipboard helper (the editor's context-menu copy
 * actions and the app's markdown copy button both route through it). Its
 * fallback path is the interesting half: it is what runs in a Tauri webview
 * with no async Clipboard API.
 */
import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { copyText, COPY_FLASH_MS } from "./clipboard";

/** Install a `navigator.clipboard` whose `writeText` we control. */
function stubClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: vi.fn(writeText) },
    configurable: true,
  });
  return navigator.clipboard.writeText as ReturnType<typeof vi.fn>;
}

function removeClipboard() {
  Reflect.deleteProperty(navigator, "clipboard");
}

/**
 * The off-screen textarea the fallback mounts, captured at `execCommand` time
 * — including its parent, because the field is removed in the `finally` before
 * the assertion runs, so containment has to be read while it is still mounted.
 */
function captureFallback() {
  let el: HTMLTextAreaElement | null = null;
  let parent: Node | null = null;
  document.execCommand = vi.fn(() => {
    el = document.querySelector("textarea");
    parent = el?.parentNode ?? null;
    return true;
  }) as unknown as typeof document.execCommand;
  return () => ({ el, parent });
}

beforeEach(() => {
  document.body.replaceChildren();
  removeClipboard();
});

afterEach(() => {
  document.body.replaceChildren();
  removeClipboard();
  vi.restoreAllMocks();
});

describe("copyText", () => {
  it("uses the async Clipboard API when it works", async () => {
    const writeText = stubClipboard(() => Promise.resolve());
    expect(await copyText("hello")).toBe(true);
    expect(writeText).toHaveBeenCalledWith("hello");
    expect(document.querySelector("textarea")).toBe(null);
  });

  it("falls back to an off-screen textarea when the API rejects", async () => {
    stubClipboard(() => Promise.reject(new Error("denied")));
    const seen = captureFallback();
    expect(await copyText("hello")).toBe(true);
    expect(seen().el?.value).toBe("hello");
    // Removed in the `finally`, so no transient field is left in the DOM.
    expect(document.querySelector("textarea")).toBe(null);
  });

  it("keeps the fallback field unfocusable and hidden from AT", async () => {
    // iOS pops a keyboard for a focusable field, and an unhidden one can
    // land in the tab order or the a11y tree for the life of the fallback.
    stubClipboard(() => Promise.reject(new Error("denied")));
    const seen = captureFallback();
    await copyText("x");
    const ta = seen().el!;
    expect(ta.getAttribute("readonly")).toBe("");
    expect(ta.getAttribute("aria-hidden")).toBe("true");
    expect(ta.tabIndex).toBe(-1);
    // Off-screen rather than display:none — some engines refuse to select
    // and copy from a non-rendered field.
    expect(ta.style.position).toBe("fixed");
    expect(ta.style.opacity).toBe("0");
    expect(ta.style.display).not.toBe("none");
  });

  it("mounts the fallback in the caller-supplied container (shadow-root seam)", async () => {
    // document.body sits OUTSIDE a shadow root, so a fallback mounted there
    // is not in the host's tree — this is the seam `pickImageFile` and
    // `openInNewTab` share.
    stubClipboard(() => Promise.reject(new Error("denied")));
    const shadow = document.createElement("div");
    const host = document.createElement("div");
    shadow.appendChild(host);
    document.body.appendChild(shadow);
    const seen = captureFallback();
    expect(await copyText("x", shadow)).toBe(true);
    const { el, parent } = seen();
    expect(el).not.toBe(null);
    expect(parent).toBe(shadow);
  });

  it("reports failure when the fallback execCommand refuses", async () => {
    stubClipboard(() => Promise.reject(new Error("denied")));
    // `execCommand` returns boolean in spec and undefined in older WebKit;
    // only an explicit `false` is a failure.
    document.execCommand = vi.fn(() => false) as unknown as typeof document.execCommand;
    expect(await copyText("x")).toBe(false);
    document.execCommand = vi.fn(() => undefined) as unknown as typeof document.execCommand;
    expect(await copyText("x")).toBe(true);
  });

  it("reports failure when the fallback throws", async () => {
    stubClipboard(() => Promise.reject(new Error("denied")));
    document.execCommand = vi.fn(() => {
      throw new Error("blocked by policy");
    }) as unknown as typeof document.execCommand;
    expect(await copyText("x")).toBe(false);
    // …and still cleans the field up.
    expect(document.querySelector("textarea")).toBe(null);
  });

  it("rejects empty input without touching the clipboard", async () => {
    const writeText = stubClipboard(() => Promise.resolve());
    expect(await copyText("")).toBe(false);
    expect(await copyText(null)).toBe(false);
    expect(await copyText(undefined)).toBe(false);
    expect(writeText).not.toHaveBeenCalled();
  });
});

describe("COPY_FLASH_MS", () => {
  it("is the one confirmation duration, and placement.ts does NOT re-export it", async () => {
    // The bubble imports it from this module; the app's copy button imports
    // it from `pure.ts` (which re-exports this one). One number, so the two
    // surfaces cannot show different "Copied" windows.
    //
    // The negative half is the load-bearing part: a re-export from
    // `placement.ts` gives one value four import paths (owner, a
    // placement re-export, `internals.ts`, `pure.ts`). This asserts the
    // geometry module stays out of it.
    expect(COPY_FLASH_MS).toBe(1500);
    const placement = await import("./placement");
    expect("COPY_FLASH_MS" in placement).toBe(false);
    const pure = await import("./pure");
    expect(pure.COPY_FLASH_MS).toBe(COPY_FLASH_MS);
  });
});
