/**
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { UPLOAD_FETCH_TIMEOUT_MS, uploadFailedMessage, uploadImageFile } from "./upload";
import { uploadAndInsertImageAt } from "./upload-insert";
import { PICKER_CEILING_MS, pickImageFile } from "./upload-picker";
import { UPLOAD_NOT_CONFIGURED_HINT } from "./constants";
import { DEFAULT_MESSAGES } from "./messages";

describe("uploadImageFile", () => {
  let origFetch: typeof fetch;

  beforeEach(() => {
    origFetch = globalThis.fetch;
  });
  afterEach(() => {
    globalThis.fetch = origFetch;
    vi.restoreAllMocks();
  });

  it("rejects non-image types", async () => {
    const file = new File(["hi"], "a.txt", { type: "text/plain" });
    await expect(uploadImageFile(file, "/api/kb/images")).resolves.toEqual({
      error: DEFAULT_MESSAGES.notAnImage,
    });
  });

  it("accepts an uppercase image MIME type", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ url: "/uploads/x.png" }) } as Response);
    const file = new File([new Uint8Array(1)], "x.png", { type: "IMAGE/PNG" });
    await expect(uploadImageFile(file, "/api/kb/images")).resolves.toEqual({
      url: "/uploads/x.png",
    });
  });

  it("refuses a same-page fragment as an image url, on both transports", async () => {
    // `#x` satisfies the LOOSER link gate, `isSafeHref` (a `#` prefix is one
    // of the four shapes `isRelativeRef` accepts, because it is the correct
    // href for a jump link) but is the wrong answer for an image `src`: the
    // browser resolves it against the document URL exactly as `<img src="">`
    // does and re-requests the page the reader is on. Asserted on BOTH
    // transports because the gate is spelled at three sites.
    const file = new File([new Uint8Array(1)], "x.png", { type: "image/png" });

    globalThis.fetch = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ url: "#x" }) } as Response);
    await expect(uploadImageFile(file, "/api/kb/images")).resolves.toEqual({
      error: DEFAULT_MESSAGES.uploadBadResponse,
    });

    // And the positive control on the same predicate, so the pair cannot be
    // satisfied by refusing everything: a root-relative path still lands.
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ url: "/uploads/x.png" }) } as Response);
    await expect(uploadImageFile(file, "/api/kb/images")).resolves.toEqual({
      url: "/uploads/x.png",
    });
  });

  it("rejects GIF before the server rejects its unsupported format", async () => {
    const file = new File(["hi"], "a.gif", { type: "image/gif" });
    await expect(uploadImageFile(file, "/api/kb/images")).resolves.toEqual({
      error: DEFAULT_MESSAGES.unsupportedImage,
    });
  });

  it("rejects every image/* format outside the shared allow-list, without a POST", async () => {
    // A deny-list of svg + gif lets these pass the client, be POSTed, and come
    // back as a generic 415 — while `safe-content.ts` and the server both use a
    // png/jpeg/webp allow-list. Asserted against the same alternation those
    // two share.
    for (const mime of [
      "image/bmp",
      "image/avif",
      "image/tiff",
      "image/heic",
      "image/x-icon",
      "image/jpg ", // trailing space: the anchored allow-list must not match
    ]) {
      const fetchSpy = vi.fn();
      globalThis.fetch = fetchSpy as never;
      const file = new File(["hi"], "a.bin", { type: mime });
      await expect(uploadImageFile(file, "/api/kb/images"), mime).resolves.toEqual({
        error: DEFAULT_MESSAGES.unsupportedImage,
      });
      expect(fetchSpy, `${mime} must not reach the network`).not.toHaveBeenCalled();
    }
  });

  it("still gives SVG its own message", async () => {
    const file = new File(["hi"], "a.svg", { type: "image/svg+xml" });
    await expect(uploadImageFile(file, "/api/kb/images")).resolves.toEqual({
      error: DEFAULT_MESSAGES.svgNotSupported,
    });
  });

  it("still separates a non-image from an unsupported image", async () => {
    const file = new File(["hi"], "a.txt", { type: "text/plain" });
    await expect(uploadImageFile(file, "/api/kb/images")).resolves.toEqual({
      error: DEFAULT_MESSAGES.notAnImage,
    });
  });

  it("accepts empty file.type (server sniffs; client check is UX-only)", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ url: "/uploads/x.png" }) } as Response);
    const file = new File([new Uint8Array(10)], "x.png", { type: "" });
    await expect(uploadImageFile(file, "/api/kb/images")).resolves.toEqual({
      url: "/uploads/x.png",
    });
  });

  it("accepts size exactly at MAX_IMAGE_BYTES (boundary)", async () => {
    const { MAX_IMAGE_BYTES } = await import("./constants");
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ url: "/u.png" }) } as Response);
    const file = new File([new Uint8Array(MAX_IMAGE_BYTES)], "x.png", { type: "image/png" });
    await expect(uploadImageFile(file, "/api/kb/images")).resolves.toEqual({ url: "/u.png" });
  });

  it("rejects oversized files", async () => {
    const big = new File([new Uint8Array(6 * 1024 * 1024)], "big.png", { type: "image/png" });
    await expect(uploadImageFile(big, "/api/kb/images")).resolves.toEqual({
      error: expect.stringContaining("5 MB"),
    });
  });

  it("returns url on success", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ url: "/uploads/x.png" }) } as Response);
    const file = new File([new Uint8Array(10)], "x.png", { type: "image/png" });
    await expect(uploadImageFile(file, "/api/kb/images")).resolves.toEqual({
      url: "/uploads/x.png",
    });
  });

  it("reports the HTTP status but not the server body on failure", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 413,
      json: async () => ({ message: "too big" }),
    } as Response);
    const file = new File([new Uint8Array(10)], "x.png", { type: "image/png" });
    const res = await uploadImageFile(file, "/api/kb/images");
    expect(res).toEqual({ error: expect.stringContaining("413") });
    // The body is drained but never concatenated into the message: it is
    // unbounded server-controlled text and this string is announced in a
    // polite live region.
    expect(res).toEqual({ error: expect.not.stringContaining("too big") });
  });

  it("times out a stalled upload", async () => {
    vi.useFakeTimers();
    globalThis.fetch = vi.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }),
    );
    try {
      const file = new File([new Uint8Array(10)], "x.png", { type: "image/png" });
      const pending = uploadImageFile(file, "/api/kb/images");
      await vi.advanceTimersByTimeAsync(UPLOAD_FETCH_TIMEOUT_MS);
      await expect(pending).resolves.toEqual({ error: "Image upload timed out." });
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns generic error on network failure", async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error("net"));
    const file = new File([new Uint8Array(10)], "x.png", { type: "image/png" });
    await expect(uploadImageFile(file, "/api/kb/images")).resolves.toEqual({
      error: "Image upload failed.",
    });
  });

  it("returns config error when no upload url is supplied", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const file = new File([new Uint8Array(10)], "x.png", { type: "image/png" });
    await expect(uploadImageFile(file, "")).resolves.toEqual({
      error: DEFAULT_MESSAGES.uploadNotConfigured,
    });
    expect(warn).toHaveBeenCalledWith(UPLOAD_NOT_CONFIGURED_HINT);
    warn.mockRestore();
  });

  it("rejects a 200 with a malformed body instead of inserting src=undefined", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) } as Response);
    const file = new File([new Uint8Array(10)], "x.png", { type: "image/png" });
    await expect(uploadImageFile(file, "/api/kb/images")).resolves.toEqual({
      error: expect.stringContaining("unexpected server response"),
    });
  });

  it("rejects an unsafe returned image URL", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ url: "javascript:alert(1)" }),
    } as Response);
    const file = new File([new Uint8Array(1)], "x.png", { type: "image/png" });
    await expect(uploadImageFile(file, "/api/kb/images")).resolves.toEqual({
      error: expect.stringContaining("unexpected server response"),
    });
  });
  it("rejects a 200 with a non-string url", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ url: 42 }) } as Response);
    const file = new File([new Uint8Array(10)], "x.png", { type: "image/png" });
    await expect(uploadImageFile(file, "/api/kb/images")).resolves.toEqual({
      error: expect.stringContaining("unexpected server response"),
    });
  });

  it("settles silent on an aborted signal (no fetch, no error UI)", async () => {
    const fetch = vi.fn();
    globalThis.fetch = fetch;
    const file = new File([new Uint8Array(10)], "x.png", { type: "image/png" });
    const controller = new AbortController();
    controller.abort();
    await expect(
      uploadImageFile(file, "/api/kb/images", { signal: controller.signal }),
    ).resolves.toEqual({
      aborted: true,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("forwards the signal to fetch so teardown stops the network", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ url: "/u.png" }) } as Response);
    globalThis.fetch = fetch;
    const file = new File([new Uint8Array(10)], "x.png", { type: "image/png" });
    const controller = new AbortController();
    await uploadImageFile(file, "/api/kb/images", { signal: controller.signal });
    expect(fetch).toHaveBeenCalledWith(
      "/api/kb/images",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("uploadAndInsertImageAt stays silent on abort (no onError, no insert)", async () => {
    const file = new File([new Uint8Array(10)], "x.png", { type: "image/png" });
    const onError = vi.fn();
    const setImage = vi.fn(() => ({ run: vi.fn() }));
    const editor = {
      isDestroyed: false,
      chain: () => ({ focus: () => ({ setImage }) }),
    } as never;
    const controller = new AbortController();
    controller.abort();
    await expect(
      uploadAndInsertImageAt(editor, file, {
        upload: () => Promise.resolve({ url: "/u.png" }),
        onError,
        signal: controller.signal,
      }),
    ).resolves.toBe(false);
    expect(onError).not.toHaveBeenCalled();
    expect(setImage).not.toHaveBeenCalled();
  });

  // A host-supplied uploadImage that throws must not escape as an unhandled
  // rejection — the throw folds into the same onError path as any failure.
  it("uploadAndInsertImageAt catches a throwing host upload callback", async () => {
    const file = new File([new Uint8Array(10)], "x.png", { type: "image/png" });
    const onError = vi.fn();
    const setImage = vi.fn();
    const editor = {
      chain: () => ({ focus: () => ({ setImage: () => ({ run: () => {} }) }) }),
    } as never;
    await expect(
      uploadAndInsertImageAt(editor, file, {
        upload: () => Promise.reject(new Error("boom")),
        onError,
      }),
    ).resolves.toBe(false);
    expect(onError).toHaveBeenCalledWith("Image upload failed.");
    expect(setImage).not.toHaveBeenCalled();
  });

  it("uploadAndInsertImageAt inserts on success and skips insert on error result", async () => {
    const file = new File([new Uint8Array(10)], "x.png", { type: "image/png" });
    const onError = vi.fn();
    const editor = {
      chain: () => ({ focus: () => ({ setImage: () => ({ run: () => {} }) }) }),
    } as never;
    await expect(
      uploadAndInsertImageAt(editor, file, {
        upload: () => Promise.resolve({ url: "/u.png" }),
        onError,
      }),
    ).resolves.toBe(true);
    await expect(
      uploadAndInsertImageAt(editor, file, {
        upload: () => Promise.resolve({ error: "nope" }),
        onError,
      }),
    ).resolves.toBe(false);
    expect(onError).toHaveBeenCalledWith("nope");
  });

  it("uploadAndInsertImageAt keeps the URL a host returned beside an empty error", async () => {
    // A host uploader that always sets `error` hands back an empty one beside a good
    // URL. That is no error: the image is inserted and nothing is reported.
    const file = new File([new Uint8Array(10)], "x.png", { type: "image/png" });
    const onError = vi.fn();
    const run = vi.fn(() => {});
    const editor = {
      chain: () => ({ focus: () => ({ setImage: () => ({ run }) }) }),
    } as never;
    await expect(
      uploadAndInsertImageAt(editor, file, {
        upload: () => Promise.resolve({ url: "/u.png", error: "" }),
        onError,
      }),
    ).resolves.toBe(true);
    expect(run, "the image was inserted").toHaveBeenCalled();
    expect(onError, "and nothing was reported").not.toHaveBeenCalled();
  });

  it("uploadAndInsertImageAt forwards the progress channel to the transport as its third argument", async () => {
    // The transport READS that argument to CHOOSE its transport: `uploadImageFile`
    // runs the XHR arm (real progress) when a channel is present and the `fetch` arm
    // when it is not. So the channel is not decoration.
    const file = new File([new Uint8Array(10)], "x.png", { type: "image/png" });
    const onProgress = vi.fn();
    const transport = vi.fn(
      (
        _file: File,
        _signal?: AbortSignal,
        report?: (p: { loaded: number; total: number }) => void,
      ) => {
        report?.({ loaded: 5, total: 10 });
        return Promise.resolve({ url: "/u.png" });
      },
    );
    const editor = {
      isDestroyed: false,
      chain: () => ({ focus: () => ({ setImage: () => ({ run: () => true }) }) }),
    } as never;
    await uploadAndInsertImageAt(editor, file, {
      upload: transport as never,
      onError: vi.fn(),
      onProgress,
    });
    expect(onProgress).toHaveBeenCalledWith({ loaded: 5, total: 10 });
  });

  it("the timeout ceiling CANCELS the request, not just the answer", async () => {
    // The caller's `signal` is an `AbortSignal`, and there is no `abort()`
    // on one — so the ceiling could not cancel anything through it. The
    // host's upload kept running, the user was told "Image upload timed
    // out.", and the file could still land in the host's storage with
    // nothing inserted.
    //
    // The attempt therefore runs on its OWN controller, which the ceiling
    // aborts. A host that ignores the signal is the case this exists for.
    const file = new File([new Uint8Array(10)], "x.png", { type: "image/png" });
    const onError = vi.fn();
    const editor = {
      isDestroyed: false,
      chain: () => ({ focus: () => ({ setImage: () => ({ run: () => true }) }) }),
    } as never;
    let attemptSignal: AbortSignal | undefined;
    const transport = vi.fn((_f: File, signal?: AbortSignal) => {
      attemptSignal = signal;
      // A host that never settles on its own — the exact case the ceiling
      // is for.
      return new Promise<never>(() => {});
    });
    vi.useFakeTimers();
    try {
      const pending = uploadAndInsertImageAt(editor, file, { upload: transport as never, onError });
      await vi.advanceTimersByTimeAsync(UPLOAD_FETCH_TIMEOUT_MS + 10);
      await pending;
    } finally {
      vi.useRealTimers();
    }
    expect(attemptSignal, "the transport was handed a signal").toBeDefined();
    expect(attemptSignal?.aborted, "and the ceiling aborted it").toBe(true);
    expect(onError, "the timeout was reported").toHaveBeenCalled();
  });

  it("stops waiting when the session aborts, for a host that ignores the signal", async () => {
    const file = new File([new Uint8Array(10)], "x.png", { type: "image/png" });
    const onError = vi.fn();
    const editor = {
      isDestroyed: false,
      chain: () => ({ focus: () => ({ setImage: () => ({ run: () => true }) }) }),
    } as never;
    const session = new AbortController();
    let progress: ((p: { loaded: number; total: number }) => void) | undefined;
    const transport = vi.fn((_f: File, _signal?: AbortSignal, onProgress?: typeof progress) => {
      progress = onProgress;
      return new Promise<never>(() => {});
    });
    vi.useFakeTimers();
    try {
      let outcome: boolean | undefined;
      void uploadAndInsertImageAt(editor, file, {
        upload: transport as never,
        onError,
        onProgress: vi.fn(),
        signal: session.signal,
      }).then((ok) => (outcome = ok));
      session.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(outcome).toBe(false);
      // A transfer the host never stopped keeps reporting.
      progress?.({ loaded: 5, total: 10 });
      expect(vi.getTimerCount(), "no ceiling left armed").toBe(0);
    } finally {
      vi.useRealTimers();
    }
    expect(onError).not.toHaveBeenCalled();
  });

  it("validates custom upload result shape and URL before insertion", async () => {
    const file = new File([new Uint8Array(10)], "x.png", { type: "image/png" });
    const onError = vi.fn();
    const editor = {
      isDestroyed: false,
      chain: () => ({ focus: () => ({ setImage: () => ({ run: vi.fn(() => true) }) }) }),
    } as never;
    await expect(
      uploadAndInsertImageAt(editor, file, {
        upload: () => Promise.resolve(null as never),
        onError,
      }),
    ).resolves.toBe(false);
    await expect(
      uploadAndInsertImageAt(editor, file, {
        upload: () => Promise.resolve({ url: "javascript:alert(1)" } as never),
        onError,
      }),
    ).resolves.toBe(false);
    expect(onError).toHaveBeenCalledTimes(2);
  });

  it("keeps a host error result even when the object also carries a url key", async () => {
    // Short-circuiting on `'url' in result` means the natural shape a host
    // reaches for — `{ url: undefined, error: '…' }` — takes the url branch,
    // fails the string check, and is reported as
    // `DEFAULT_MESSAGES.uploadBadResponse`: the size-specific message the
    // uploader produced was discarded. The converse dropped the error on
    // `{url: '/ok.png', error: '…'}` and inserted anyway.
    const file = new File([new Uint8Array(10)], "x.png", { type: "image/png" });
    const run = vi.fn(() => true);
    const onError = vi.fn();
    const editor = {
      isDestroyed: false,
      chain: () => ({ focus: () => ({ setImage: () => ({ run }) }) }),
    } as never;
    const sizeMessage = "Image too large (6.0 MB — maximum 5 MB).";

    // (a) url present but not a usable string, error present: the ERROR wins,
    // and its own text is what the user is told.
    await expect(
      uploadAndInsertImageAt(editor, file, {
        upload: () => Promise.resolve({ url: undefined, error: sizeMessage } as never),
        onError,
      }),
    ).resolves.toBe(false);
    expect(onError).toHaveBeenCalledWith(sizeMessage);

    // (b) both usable: an error is still an error, so nothing is inserted.
    onError.mockClear();
    await expect(
      uploadAndInsertImageAt(editor, file, {
        upload: () => Promise.resolve({ url: "/ok.png", error: sizeMessage } as never),
        onError,
      }),
    ).resolves.toBe(false);
    expect(onError).toHaveBeenCalledWith(sizeMessage);
    expect(run).not.toHaveBeenCalled();
  });

  it("does not read an INHERITED url as the result", async () => {
    // `'url' in` walks the prototype chain, so a result built on an object
    // with an inherited `url` took the url branch and reported a
    // bad-response for what was really an error result.
    const file = new File([new Uint8Array(10)], "x.png", { type: "image/png" });
    const onError = vi.fn();
    const editor = {
      isDestroyed: false,
      chain: () => ({ focus: () => ({ setImage: () => ({ run: vi.fn(() => true) }) }) }),
    } as never;
    const inherited = Object.create({ url: "/from-prototype.png" }) as Record<string, unknown>;
    inherited.error = "nope";
    await expect(
      uploadAndInsertImageAt(editor, file, {
        upload: () => Promise.resolve(inherited as never),
        onError,
      }),
    ).resolves.toBe(false);
    expect(onError).toHaveBeenCalledWith("nope");
  });

  it("maps the initiating position and avoids focus theft", async () => {
    const file = new File([new Uint8Array(10)], "x.png", { type: "image/png" });
    const focus = vi.fn();
    const insertContentAt = vi.fn(() => ({ command: () => ({ run: vi.fn(() => true) }) }));
    let transactionHandler: ((payload: unknown) => void) | undefined;
    const editor = {
      isDestroyed: false,
      isFocused: false,
      state: { selection: { from: 4 }, doc: { content: { size: 20 } } },
      on: vi.fn((_event: string, handler: (payload: unknown) => void) => {
        transactionHandler = handler;
      }),
      off: vi.fn(),
      chain: () => ({ focus, insertContentAt }),
    } as never;
    let resolveUpload!: (result: { url: string }) => void;
    const pending = uploadAndInsertImageAt(editor, file, {
      upload: () => new Promise((resolve) => (resolveUpload = resolve)),
      onError: vi.fn(),
    });
    transactionHandler?.({
      transaction: { mapping: { map: (position: number) => position + 2 } },
    });
    resolveUpload({ url: "/u.png" });
    await expect(pending).resolves.toBe(true);
    expect(focus).not.toHaveBeenCalled();
    expect(insertContentAt).toHaveBeenCalledWith(
      { from: 6, to: 6 },
      expect.objectContaining({ type: "image" }),
      { updateSelection: false },
    );
  });

  it("uploadAndInsertImageAt skips the insert when the editor was destroyed mid-upload", async () => {
    const file = new File([new Uint8Array(10)], "x.png", { type: "image/png" });
    const onError = vi.fn();
    const run = vi.fn();
    const editor = {
      isDestroyed: true,
      chain: () => ({ focus: () => ({ setImage: () => ({ run }) }) }),
    } as never;
    await expect(
      uploadAndInsertImageAt(editor, file, {
        upload: () => Promise.resolve({ url: "/u.png" }),
        onError,
      }),
    ).resolves.toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });
});

/**
 * The XHR transport, which is the one PRODUCTION takes.
 *
 * `onProgress` is not an opt-in in this app: `state/upload.svelte.ts` always
 * supplies `progressChannel(signal)`, and `uploadImageFile` selects the XHR arm
 * whenever `onProgress` is present. So this branch is the shipped path — and it
 * had NO test, because every test in the file stubs `globalThis.fetch` and
 * nothing in the repo stubbed `XMLHttpRequest`. That gap is what let the 30s
 * timeout ship inert here (see the timeout test below).
 */
describe("uploadImageFile (XHR transport)", () => {
  interface FakeXhr {
    open: ReturnType<typeof vi.fn>;
    send: ReturnType<typeof vi.fn>;
    abort: ReturnType<typeof vi.fn>;
    status: number;
    response: unknown;
    responseType: string;
    upload: { onprogress: ((e: unknown) => void) | null };
    onload: (() => void) | null;
    onerror: (() => void) | null;
    onabort: (() => void) | null;
  }

  function installXhrDouble(opts: { sendThrows?: boolean } = {}): {
    last: () => FakeXhr;
    restore: () => void;
  } {
    const orig = globalThis.XMLHttpRequest;
    let captured: FakeXhr | null = null;
    class Fake {
      open = vi.fn();
      send = opts.sendThrows
        ? vi.fn(() => {
            throw new Error("blocked");
          })
        : vi.fn();
      abort = vi.fn(() => {
        // A real abort fires `onabort`; the module's `onAbort` handler
        // calls `xhr.abort()`, so without this the fake would deadlock
        // the very test that is trying to observe the abort.
        queueMicrotask(() => captured?.onabort?.());
      });
      status = 0;
      response: unknown = null;
      responseType = "";
      upload: FakeXhr["upload"] = { onprogress: null };
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onabort: (() => void) | null = null;
      constructor() {
        captured = this as unknown as FakeXhr;
      }
    }
    globalThis.XMLHttpRequest = Fake as unknown as typeof XMLHttpRequest;
    return {
      last: () => captured as unknown as FakeXhr,
      restore: () => {
        globalThis.XMLHttpRequest = orig;
      },
    };
  }

  const png = () => new File([new Uint8Array(10)], "x.png", { type: "image/png" });

  it("refuses a same-page fragment from the XHR transport too", async () => {
    // The sibling of the fetch-transport case above, and the one that
    // mattered more: XHR is the transport PRODUCTION takes. This arm spells
    // its own copy of the gate, which is exactly why the gate is asserted at
    // both.
    const xhr = installXhrDouble();
    try {
      const pending = uploadImageFile(png(), "/api/kb/images", { onProgress: () => {} });
      const req = xhr.last();
      req.status = 200;
      req.response = { url: "#x" };
      req.onload?.();
      await expect(pending).resolves.toEqual({
        error: DEFAULT_MESSAGES.uploadBadResponse,
      });
    } finally {
      xhr.restore();
    }
  });

  it("aborts the in-flight request when the upload ceiling fires", async () => {
    // The regression. `uploadImageFile` created a `requestController` and armed
    // `UPLOAD_FETCH_TIMEOUT_MS` against it, but handed the XHR arm the CALLER's
    // signal instead — so the timeout aborted a controller nothing was
    // listening to, `timedOut()` flipped with no transfer cancelled, and
    // `UPLOAD_FETCH_TIMEOUT_MS` was a lie for the transport production uses.
    vi.useFakeTimers();
    const xhr = installXhrDouble();
    try {
      const pending = uploadImageFile(png(), "/api/kb/images", { onProgress: () => {} });
      await vi.advanceTimersByTimeAsync(UPLOAD_FETCH_TIMEOUT_MS);
      await expect(pending).resolves.toEqual({ error: "Image upload timed out." });
      expect(xhr.last().abort).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      xhr.restore();
    }
  });

  it("reports a timeout when the transfer stalls rather than hangs the caller", async () => {
    // The user-visible half of the same defect, asserted without touching
    // the abort: a stalled XHR settles at the ceiling.
    vi.useFakeTimers();
    const xhr = installXhrDouble();
    try {
      const pending = uploadImageFile(png(), "/api/kb/images", { onProgress: () => {} });
      await vi.advanceTimersByTimeAsync(UPLOAD_FETCH_TIMEOUT_MS);
      await expect(pending).resolves.toEqual({ error: "Image upload timed out." });
    } finally {
      vi.useRealTimers();
      xhr.restore();
    }
  });

  it("counts the ceiling from the last progress, so a slow upload survives", async () => {
    vi.useFakeTimers();
    const xhr = installXhrDouble();
    try {
      let settled = false;
      const pending = uploadImageFile(png(), "/api/kb/images", { onProgress: () => {} });
      void pending.then(() => (settled = true));
      const step = UPLOAD_FETCH_TIMEOUT_MS - 1000;
      for (const loaded of [2, 4, 6]) {
        await vi.advanceTimersByTimeAsync(step);
        xhr.last().upload.onprogress?.({ loaded, total: 10, lengthComputable: true });
      }
      expect(settled).toBe(false);
      // A repeated figure is not progress.
      await vi.advanceTimersByTimeAsync(step);
      xhr.last().upload.onprogress?.({ loaded: 6, total: 10, lengthComputable: true });
      await vi.advanceTimersByTimeAsync(1000);
      await expect(pending).resolves.toEqual({ error: "Image upload timed out." });
    } finally {
      vi.useRealTimers();
      xhr.restore();
    }
  });

  it("settles silent on an outer abort, and cancels the request", async () => {
    const xhr = installXhrDouble();
    try {
      const controller = new AbortController();
      const pending = uploadImageFile(png(), "/api/kb/images", {
        signal: controller.signal,
        onProgress: () => {},
      });
      controller.abort();
      await expect(pending).resolves.toEqual({ aborted: true });
      expect(xhr.last().abort).toHaveBeenCalled();
    } finally {
      xhr.restore();
    }
  });

  it("returns the url on a 2xx, and rejects a bad body shape", async () => {
    const xhr = installXhrDouble();
    try {
      const good = uploadImageFile(png(), "/api/kb/images", { onProgress: () => {} });
      const h1 = xhr.last();
      h1.status = 200;
      h1.response = { url: "/uploads/x.png" };
      h1.onload?.();
      await expect(good).resolves.toEqual({ url: "/uploads/x.png" });

      const bad = uploadImageFile(png(), "/api/kb/images", { onProgress: () => {} });
      const h2 = xhr.last();
      h2.status = 200;
      h2.response = { url: "javascript:alert(1)" };
      h2.onload?.();
      await expect(bad).resolves.toEqual({ error: expect.any(String) });
    } finally {
      xhr.restore();
    }
  });

  it("reports the HTTP status on a non-2xx, and status 0 as a failure", async () => {
    const xhr = installXhrDouble();
    try {
      const denied = uploadImageFile(png(), "/api/kb/images", { onProgress: () => {} });
      const h1 = xhr.last();
      h1.status = 413;
      h1.onload?.();
      await expect(denied).resolves.toEqual({ error: expect.stringContaining("413") });

      const dead = uploadImageFile(png(), "/api/kb/images", { onProgress: () => {} });
      const h2 = xhr.last();
      h2.status = 0;
      h2.onload?.();
      await expect(dead).resolves.toEqual({ error: "Image upload failed." });
    } finally {
      xhr.restore();
    }
  });

  it("forwards upload progress from the transport", async () => {
    // `onProgress` is what SELECTS this arm in production, so the selection
    // and the progress event are one contract.
    const xhr = installXhrDouble();
    try {
      const onProgress = vi.fn();
      const pending = uploadImageFile(png(), "/api/kb/images", { onProgress });
      const h = xhr.last();
      h.upload.onprogress?.({ loaded: 5, total: 10, lengthComputable: true });
      h.status = 200;
      h.response = { url: "/u.png" };
      h.onload?.();
      await expect(pending).resolves.toEqual({ url: "/u.png" });
      expect(onProgress).toHaveBeenCalledWith({ loaded: 5, total: 10 });
    } finally {
      xhr.restore();
    }
  });

  it("reports a send() throw as a failure rather than an unhandled rejection", async () => {
    // `send` throws after `open`, so the request is never in flight — the
    // arm's own try/catch has to settle the promise.
    const xhr = installXhrDouble({ sendThrows: true });
    try {
      await expect(
        uploadImageFile(png(), "/api/kb/images", { onProgress: () => {} }),
      ).resolves.toEqual({
        error: "Image upload failed.",
      });
    } finally {
      xhr.restore();
    }
  });
});

describe("pickImageFile", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.replaceChildren();
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  /** The transient input the picker mounts under body. */
  function pickerInput(): HTMLInputElement {
    const input = document.body.querySelector('input[type="file"]');
    expect(input).not.toBeNull();
    return input as HTMLInputElement;
  }

  function setFiles(input: HTMLInputElement, files: File[]) {
    Object.defineProperty(input, "files", { value: files, configurable: true });
  }

  it("resolves the chosen file on change", async () => {
    const p = pickImageFile("image/*");
    const file = new File([new Uint8Array(1)], "x.png", { type: "image/png" });
    const input = pickerInput();
    setFiles(input, [file]);
    input.dispatchEvent(new Event("change"));
    await expect(p).resolves.toBe(file);
  });

  it("resolves null on the cancel event", async () => {
    const p = pickImageFile("image/*");
    pickerInput().dispatchEvent(new Event("cancel"));
    await expect(p).resolves.toBe(null);
  });

  it("resolves null via the focus-grace check (picker closed empty, no cancel event)", async () => {
    const p = pickImageFile("image/*");
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(300);
    await expect(p).resolves.toBe(null);
  });

  it("no events at all: the pick stays PENDING past the grace window", async () => {
    // This is the no-blur topology — a webview that swallows `blur` while the
    // native dialog is up, so the open never gets a close signal. The picker
    // used to settle `null` here at 2 s (a `fallbackTimer` armed at OPEN),
    // which removed the input and dropped the file the user then chose.
    // Nothing about an open pick is a cancel, so the ceiling is the only
    // silent settlement.
    const p = pickImageFile("image/*");
    await vi.advanceTimersByTimeAsync(2000);
    let settled: File | null | undefined;
    void p.then((f) => (settled = f ?? null));
    await Promise.resolve();
    expect(settled).toBeUndefined();
    // …and the eventual selection still lands, because the input is still there.
    const file = new File([new Uint8Array(1)], "late.png", { type: "image/png" });
    const input = pickerInput();
    setFiles(input, [file]);
    input.dispatchEvent(new Event("change"));
    await expect(p).resolves.toBe(file);
  });

  it("the ceiling settles null when no event ever arrives", async () => {
    const p = pickImageFile("image/*");
    await vi.advanceTimersByTimeAsync(PICKER_CEILING_MS);
    await expect(p).resolves.toBe(null);
    expect(document.body.querySelector('input[type="file"]')).toBeNull();
  });

  it("window blur defuses the fallback timer so a long browse is not cut off", async () => {
    const p = pickImageFile("image/*");
    // Blur = the native dialog has the focus (user is still browsing).
    window.dispatchEvent(new Event("blur"));
    await vi.advanceTimersByTimeAsync(10_000);
    let settled: File | null | undefined;
    void p.then((f) => (settled = f ?? null));
    await Promise.resolve();
    expect(settled).toBeUndefined(); // still pending — not cancelled mid-browse
    // The dialog closes empty: refocus arms the fallback grace and the
    // focus-grace check, so the pick settles null without waiting out the
    // ceiling.
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(300);
    await expect(p).resolves.toBe(null);
  });

  it("a change during the focus grace window wins over the cancel check", async () => {
    const p = pickImageFile("image/*");
    const file = new File([new Uint8Array(1)], "y.png", { type: "image/png" });
    const input = pickerInput();
    window.dispatchEvent(new Event("focus")); // arms the 300ms grace check
    setFiles(input, [file]);
    input.dispatchEvent(new Event("change")); // settles first
    await vi.advanceTimersByTimeAsync(400); // grace check fires later
    await expect(p).resolves.toBe(file); // first settlement wins
  });

  it("picks inside a shadow-root-provided container mount the input there", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const shadow = host.attachShadow({ mode: "open" });
    const mount = document.createElement("div");
    shadow.append(mount);
    void pickImageFile("image/*", mount);
    expect(mount.querySelector('input[type="file"]')).not.toBeNull();
  });

  it("an aborted pick settles null and releases its input", async () => {
    const controller = new AbortController();
    const p = pickImageFile("image/*", undefined, controller.signal);
    expect(document.body.querySelector('input[type="file"]')).not.toBeNull();
    controller.abort();
    await expect(p).resolves.toBe(null);
    expect(document.body.querySelector('input[type="file"]')).toBeNull();
  });

  it("an already-aborted signal resolves null without mounting an input", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(pickImageFile("image/*", undefined, controller.signal)).resolves.toBe(null);
    expect(document.body.querySelector('input[type="file"]')).toBeNull();
  });

  it("picks a populated file when the change event is lost", async () => {
    const p = pickImageFile("image/*");
    const file = new File([new Uint8Array(1)], "lost.png", { type: "image/png" });
    setFiles(pickerInput(), [file]);
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(300);
    await expect(p).resolves.toBe(file);
  });

  it("reports insertion failure after a successful upload", async () => {
    const file = new File([new Uint8Array(1)], "x.png", { type: "image/png" });
    const onError = vi.fn();
    const editor = {
      isDestroyed: false,
      isFocused: false,
      state: { selection: { from: 0 }, doc: { content: { size: 4 } } },
      on: vi.fn(),
      off: vi.fn(),
      chain: () => ({
        focus: () => ({ insertContentAt: () => ({ command: () => ({ run: () => false }) }) }),
      }),
    } as never;
    await expect(
      uploadAndInsertImageAt(editor, file, {
        upload: () => Promise.resolve({ url: "/uploads/x.png" }),
        onError,
      }),
    ).resolves.toBe(false);
    expect(onError).toHaveBeenCalledWith(expect.stringContaining("could not be inserted"));
  });
});

describe("upload failure logging", () => {
  // A network failure inside the built-in uploader and a host `uploadImage` that
  // THREW were both logged as the same byte-identical literal, twice in one
  // file. The console could not tell a server problem from a bug in the host's
  // callback — two different fixes behind one message. The `source` is the whole
  // point, so it is a function rather than a constant.
  it("names the source, and the two sources differ", () => {
    expect(uploadFailedMessage("fetch")).toContain("fetch");
    // The XHR arm reports the transport it actually used: it used to log
    // 'fetch' from inside `uploadImageFileViaXhr`, which pointed a reader at
    // the wrong transport's code.
    expect(uploadFailedMessage("xhr")).toContain("xhr");
    expect(uploadFailedMessage("host-callback")).toContain("host-callback");
    expect(uploadFailedMessage("fetch")).not.toBe(uploadFailedMessage("host-callback"));
  });

  it("logs a THROWN host callback distinctly from a network failure", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const onError = vi.fn();
    const editor = {
      isDestroyed: false,
      isFocused: false,
      state: { selection: { from: 0 }, doc: { content: { size: 4 } } },
      on: vi.fn(),
      off: vi.fn(),
      chain: () => ({
        focus: () => ({ insertContentAt: () => ({ command: () => ({ run: () => true }) }) }),
      }),
    } as never;
    const file = new File([new Uint8Array(1)], "x.png", { type: "image/png" });
    await expect(
      uploadAndInsertImageAt(editor, file, {
        upload: () => Promise.reject(new Error("host boom")),
        onError,
      }),
    ).resolves.toBe(false);
    expect(onError).toHaveBeenCalledOnce();
    // The fault is reported, and the report says which path faulted.
    expect(error).toHaveBeenCalledWith(uploadFailedMessage("host-callback"), expect.any(Error));
  });

  it("stays quiet about the transaction listener when the editor cannot register", async () => {
    // The benign case the guard exists for: a minimal editor double with no
    // event API. A DEV breadcrumb is right for a REAL registration failure
    // (which misplaces the image) but must not fire on every test double.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const onError = vi.fn();
    const editor = {
      isDestroyed: false,
      isFocused: false,
      state: { selection: { from: 0 }, doc: { content: { size: 4 } } },
      on: () => {
        throw new Error("no event API");
      },
      off: () => {
        throw new Error("no event API");
      },
      // Both entry points, because the real path takes `chain` directly when
      // `isFocused` is false and `chain.focus()` when it is not.
      chain: () => {
        const done = { command: () => ({ run: () => true }) };
        return { focus: () => ({ insertContentAt: () => done }), insertContentAt: () => done };
      },
    } as never;
    const file = new File([new Uint8Array(1)], "x.png", { type: "image/png" });
    await expect(
      uploadAndInsertImageAt(editor, file, {
        upload: () => Promise.resolve({ url: "/uploads/x.png" }),
        onError,
      }),
    ).resolves.toBe(true);
    // Never throws, and never logs in a production build.
    expect(onError).not.toHaveBeenCalled();
    if (!import.meta.env.DEV) expect(warn).not.toHaveBeenCalled();
  });
});

describe("the upload ceiling covers the HOST transport, not only the built-in one", () => {
  // `uploadAndInsertImageAt` takes an ARBITRARY host callback, and `Editor.svelte`
  // PREFERS a host `uploadImage` over `uploadImageFile` whenever one is passed.
  // The MIME and size checks live inside `uploadImageFile`, so a host using the
  // documented extension point silently opts out of both — and the result URL is
  // still validated, which is why the defect reads as harmless: what was
  // unbounded was the REQUEST.
  //
  // Enough of an editor that `uploadAndInsertImageAt` runs to the transport: the
  // caret read, the transaction listener pair and the chain.
  const editor = () =>
    ({
      isDestroyed: false,
      state: { selection: { from: 1 }, doc: { content: { size: 10 } } },
      on: vi.fn(),
      off: vi.fn(),
      chain: () => ({ focus: () => ({ setImage: () => ({ run: () => true }) }) }),
    }) as never;
  const file = (type: string, size: number) => ({ type, size }) as File;
  const ok = () => ({ url: "https://example.test/x.png" });

  it("refuses an over-ceiling file before the host callback is reached", async () => {
    const upload = vi.fn(async () => ok());
    const onError = vi.fn();
    await expect(
      uploadAndInsertImageAt(editor(), file("image/png", 8 * 1024 * 1024), { upload, onError }),
    ).resolves.toBe(false);
    expect(upload, "the host transport must not be called").not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(expect.stringContaining("5 MB"));
  });

  it("refuses a type outside the shared allow-list", async () => {
    // `image/gif` and `image/svg+xml` are the two the original deny-list named;
    // `image/avif` is the one it let through to a generic 415 from the server.
    for (const type of ["image/gif", "image/svg+xml", "image/avif", "text/plain"]) {
      const upload = vi.fn(async () => ok());
      const onError = vi.fn();
      await expect(
        uploadAndInsertImageAt(editor(), file(type, 1024), { upload, onError }),
      ).resolves.toBe(false);
      expect(upload, type).not.toHaveBeenCalled();
      expect(onError, type).toHaveBeenCalled();
    }
  });

  it("passes an acceptable file through to the host callback", async () => {
    // The accept direction (§3): a real png under the ceiling still uploads, so
    // the gate cannot be satisfied by refusing everything.
    //
    // Asserted on the CALLBACK running and nothing being refused, not on the
    // return value: that depends on the insert succeeding, which is a different
    // question with its own tests (§16 — assert what the property under test
    // is).
    const upload = vi.fn(async () => ok());
    const onError = vi.fn();
    await uploadAndInsertImageAt(editor(), file("image/png", 1024), { upload, onError });
    expect(upload, "the host transport ran").toHaveBeenCalledTimes(1);
    // The refusal messages are the GATE's output, so asserting none of them is
    // the gate passing — without claiming the whole upload succeeded, which
    // depends on an insert this bare double does not model (§16).
    const refusals = onError.mock.calls.map(([m]) => String(m));
    expect(
      refusals.some((m) => /too large|5 MB|unsupported|not an image|SVG/i.test(m)),
      `no ceiling refusal, got: ${refusals.join(" | ")}`,
    ).toBe(false);
  });

  it("accepts an empty MIME, which some OS/browser combos send for real images", async () => {
    const upload = vi.fn(async () => ok());
    await uploadAndInsertImageAt(editor(), file("", 1024), { upload, onError: vi.fn() });
    expect(upload, "an empty type still defers to the server, as before").toHaveBeenCalledTimes(1);
  });
});
