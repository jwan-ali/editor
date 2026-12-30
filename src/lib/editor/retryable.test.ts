import { describe, expect, it, vi } from "vitest";
import { retryable } from "./retryable";

describe("retryable", () => {
  it("runs the load once for every caller", async () => {
    const load = vi.fn(async () => ({}));
    const get = retryable(load);
    const [first, second] = await Promise.all([get(), get()]);
    expect(second).toBe(first);
    expect(await get()).toBe(first);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("does not keep a failure", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue("ready");
    const get = retryable<string>(load);
    await expect(get()).rejects.toThrow("offline");
    await expect(get()).resolves.toBe("ready");
  });
});
