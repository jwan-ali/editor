import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditorInstance } from "../mount-editor";
import { createEditorMount } from "./editor-mount.svelte";

const fakeInstance = () => ({ teardown: vi.fn() }) as unknown as EditorInstance;

function setup() {
  const attempts: {
    resolve: (instance: EditorInstance | null) => void;
    reject: (error: unknown) => void;
    isAlive: () => boolean;
  }[] = [];
  const onMounted = vi.fn();
  const mount = createEditorMount({
    wire: (isAlive) =>
      new Promise((resolve, reject) => attempts.push({ resolve, reject, isAlive })),
    onMounted,
  });
  return { mount, attempts, onMounted };
}

afterEach(() => vi.restoreAllMocks());

describe("createEditorMount", () => {
  it("goes from loading to ready and reports the instance once", async () => {
    const { mount, attempts, onMounted } = setup();
    const done = mount.start();
    expect(mount.state).toBe("loading");
    const instance = fakeInstance();
    attempts[0]!.resolve(instance);
    await done;
    expect(mount.state).toBe("ready");
    expect(mount.instance).toBe(instance);
    expect(onMounted).toHaveBeenCalledExactlyOnceWith(instance);
  });

  it("keeps the failure's message, and a retry clears it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { mount, attempts } = setup();
    const failed = mount.start();
    attempts[0]!.reject(new Error("chunk missing"));
    await failed;
    expect(mount.state).toBe("failed");
    expect(mount.failureDetail).toBe("chunk missing");

    const retried = mount.start();
    expect(mount.state).toBe("loading");
    expect(mount.failureDetail).toBe("");
    attempts[1]!.resolve(fakeInstance());
    await retried;
    expect(mount.state).toBe("ready");
  });

  it("fails without a message when nothing was wired", async () => {
    const { mount, attempts, onMounted } = setup();
    const done = mount.start();
    attempts[0]!.resolve(null);
    await done;
    expect(mount.state).toBe("failed");
    expect(mount.failureDetail).toBe("");
    expect(onMounted).not.toHaveBeenCalled();
  });

  it("tears down the instance of a superseded attempt", async () => {
    const { mount, attempts } = setup();
    const first = mount.start();
    const second = mount.start();
    expect(attempts[0]!.isAlive()).toBe(false);
    const [stale, live] = [fakeInstance(), fakeInstance()];
    attempts[1]!.resolve(live);
    attempts[0]!.resolve(stale);
    await Promise.all([first, second]);
    expect(stale.teardown).toHaveBeenCalledOnce();
    expect(live.teardown).not.toHaveBeenCalled();
    expect(mount.instance).toBe(live);
  });

  it("destroy tears down, drops a pending attempt and refuses a later start", async () => {
    const { mount, attempts, onMounted } = setup();
    const pending = mount.start();
    mount.destroy();
    const late = fakeInstance();
    attempts[0]!.resolve(late);
    await pending;
    expect(late.teardown).toHaveBeenCalledOnce();
    expect(onMounted).not.toHaveBeenCalled();
    await mount.start();
    expect(attempts).toHaveLength(1);
  });
});
