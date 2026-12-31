/**
 */
import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { createCopyFlash } from "./copy-flash.svelte";
import { COPY_FLASH_MS } from "../clipboard";

/**
 * The confirmation flash of the readonly copy bar and the bubble's copy buttons: re-flashing
 * replaces the window, and `destroy()` latches, so that a copy resolving after teardown cannot arm
 * it.
 */
describe("createCopyFlash", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  // `valueFor` owns the KEY half of the ownership rule and takes the rest as a
  // callback, so the rule has one home: both real consumers need the key AND
  // their own identity (the anchor element and the anchor's "extra").
  it("starts with nothing live and reports it as such", () => {
    const flash = createCopyFlash<string>();
    expect(flash.value).toBe(null);
    expect(flash.valueFor("anything")).toBe(null);
    flash.destroy();
  });

  it("holds a keyed payload for the window, then retires it", () => {
    const flash = createCopyFlash<string>();
    flash.flash("copy", "Copied");
    expect(flash.value).toEqual({ key: "copy", value: "Copied" });
    expect(flash.valueFor("copy")).toBe("Copied");
    // A different key does NOT own it — the bubble shows one row, so two
    // simultaneous flashes would have to be told apart.
    expect(flash.valueFor("copyLink")).toBe(null);

    vi.advanceTimersByTime(COPY_FLASH_MS - 1);
    expect(flash.value).not.toBe(null);
    vi.advanceTimersByTime(1);
    expect(flash.value).toBe(null);
    expect(flash.valueFor("copy")).toBe(null);
    flash.destroy();
  });

  it("the identity callback decides ownership, not just the key", () => {
    // A flash must not survive a move to another anchor.
    type Payload = { el: object; extra: string };
    const flash = createCopyFlash<Payload>();
    const a = {};
    const b = {};
    flash.flash("copy", { el: a, extra: "https://a.example" });
    const owns = (el: object, extra: string) => (v: Payload) => v.el === el && v.extra === extra;
    expect(flash.valueFor("copy", owns(a, "https://a.example"))).not.toBe(null);
    expect(flash.valueFor("copy", owns(b, "https://a.example")), "wrong element").toBe(null);
    expect(flash.valueFor("copy", owns(a, "https://b.example")), "wrong identity").toBe(null);
    // Key right, identity right, but a DIFFERENT key — still not ours.
    expect(flash.valueFor("copyLink", owns(a, "https://a.example"))).toBe(null);
    flash.destroy();
  });

  it("REPLACES the window on a re-flash rather than stacking", () => {
    // One timer: with one per flash, the first expiry would clear the second's value.
    const flash = createCopyFlash<string>();
    flash.flash("copy", "First");
    vi.advanceTimersByTime(COPY_FLASH_MS - 100);
    flash.flash("copyLink", "Second");

    // The first window's expiry passes…
    vi.advanceTimersByTime(100);
    expect(flash.value).toEqual({ key: "copyLink", value: "Second" });

    // The second flash gets a full window from its own start.
    vi.advanceTimersByTime(COPY_FLASH_MS - 101);
    expect(flash.value).not.toBe(null);
    vi.advanceTimersByTime(1);
    expect(flash.value).toBe(null);
    flash.destroy();
  });

  it("clears without arming anything", () => {
    const flash = createCopyFlash<string>();
    flash.flash("copy", "Copied");
    flash.clear();
    expect(flash.value).toBe(null);
    // No pending window either: advancing past it must not write again.
    vi.advanceTimersByTime(COPY_FLASH_MS * 2);
    expect(flash.value).toBe(null);
    flash.destroy();
  });

  it("destroy latches: a flash after teardown can never arm", () => {
    // `destroy`, not `cancel`: a cancelled timer could be re-armed.
    const flash = createCopyFlash<string>();
    flash.flash("copy", "Copied");
    flash.destroy();
    expect(flash.value).toBe(null);

    flash.flash("copy", "Too late");
    expect(flash.value).toBe(null);
    vi.advanceTimersByTime(COPY_FLASH_MS * 2);
    expect(flash.value).toBe(null);
  });

  it("is idempotent on destroy", () => {
    const flash = createCopyFlash<string>();
    expect(() => {
      flash.destroy();
      flash.destroy();
    }).not.toThrow();
  });
});
