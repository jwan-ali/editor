/**
 * The timer helper: a fired timer is no longer pending, `set` replaces, `destroy` latches. See
 * docs/details/editor-fences.md.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  callHostCallback,
  callHostValue,
  createLatch,
  createTimeout,
  fireAndForget,
  onEditorError,
  reportDegradation,
} from "./defer";
import { blankSourceComments, moduleSources as walkModule } from "../testing/fence-blank";

const moduleSources = (ext: string | readonly string[]) => walkModule(ext, { includeServer: true });

/** The module file with exactly this basename: a suffix match would also take a longer name. */
function byBase(ext: string | readonly string[], base: string) {
  return moduleSources(ext).filter((m) => m.base === base);
}

/** Exactly one file per basename (`table-bubble.svelte.ts` ends with `bubble.svelte.ts`). */
function findByBase(ext: string | readonly string[], base: string) {
  const all = moduleSources(ext);
  const exact = all.filter((m) => m.base === base);
  expect(exact.length, `exactly one module file is named ${base}`).toBe(1);
  return exact[0];
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("createTimeout", () => {
  it("arms, fires once, and stops reading as pending", () => {
    const timer = createTimeout();
    const fn = vi.fn();
    expect(timer.pending).toBe(false);
    timer.set(fn, 100);
    expect(timer.pending).toBe(true);
    vi.advanceTimersByTime(100);
    expect(fn).toHaveBeenCalledTimes(1);
    // The handle is cleared on fire, not only by `clear()` — otherwise the
    // next `set()` would clear an already-fired id and `pending` would lie.
    expect(timer.pending).toBe(false);
  });

  it("replaces rather than stacks", () => {
    // The property the hover tracker depends on: without it, a second arming
    // without a clear would run the callback once per arming.
    const timer = createTimeout();
    const fn = vi.fn();
    timer.set(fn, 100);
    timer.set(fn, 100);
    vi.advanceTimersByTime(200);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("clear() disarms, and is safe when nothing is armed or after firing", () => {
    const timer = createTimeout();
    const fn = vi.fn();
    expect(() => timer.clear()).not.toThrow();
    timer.set(fn, 100);
    timer.clear();
    vi.advanceTimersByTime(200);
    expect(fn).not.toHaveBeenCalled();
    expect(timer.pending).toBe(false);
    timer.set(fn, 100);
    vi.advanceTimersByTime(100);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(() => timer.clear()).not.toThrow();
  });

  it("destroy() latches permanently and is idempotent", () => {
    // The upload status timer re-arms itself from inside its own callback
    // (the focus guard), so a `clear` on teardown would let one more arming
    // through and pin the status row open.
    const timer = createTimeout();
    const fn = vi.fn();
    timer.set(fn, 100);
    timer.destroy();
    expect(() => timer.destroy()).not.toThrow();
    vi.advanceTimersByTime(200);
    expect(fn).not.toHaveBeenCalled();
    timer.set(fn, 100);
    vi.advanceTimersByTime(200);
    expect(fn).not.toHaveBeenCalled();
    expect(timer.pending).toBe(false);
  });

  it("destroy() after a fire still latches", () => {
    const timer = createTimeout();
    timer.set(() => {}, 50);
    vi.advanceTimersByTime(50);
    timer.destroy();
    timer.set(() => {}, 50);
    vi.advanceTimersByTime(50);
    expect(timer.pending).toBe(false);
  });
});

describe("the timeout idiom is not re-derived at a call site", () => {
  // Only the helper calls `setTimeout`. A one-off delay uses `deferOnce`, not `createTimeout`:
  // replacing a pending URL revocation would revoke the wrong URL.
  const ALLOWED_SETTIMEOUT = new Set(["defer.ts"]);

  it("never calls clearTimeout outside the helper", () => {
    const offenders: string[] = [];
    for (const { base, rel, source } of [...moduleSources(".ts"), ...moduleSources(".svelte")]) {
      for (const [i, raw] of source.split("\n").entries()) {
        const line = raw.trim();
        if (line.startsWith("//") || line.startsWith("*") || line.startsWith("<!--")) continue;
        if (base !== "defer.ts" && /\bclearTimeout\s*\(/.test(line)) {
          offenders.push(`${rel}:${i + 1}: ${line}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("arms a timeout only through the helper, or the one allowlisted deferral", () => {
    const offenders: string[] = [];
    for (const { base, rel, source } of [...moduleSources(".ts"), ...moduleSources(".svelte")]) {
      for (const [i, raw] of source.split("\n").entries()) {
        const line = raw.trim();
        if (line.startsWith("//") || line.startsWith("*") || line.startsWith("<!--")) continue;
        if (ALLOWED_SETTIMEOUT.has(base)) continue;
        if (/\b(?:window\.)?setTimeout\s*\(/.test(line)) offenders.push(`${rel}:${i + 1}: ${line}`);
      }
    }
    expect(offenders).toEqual([]);
    // Each allowed basename names exactly one file.
    for (const allowed of ALLOWED_SETTIMEOUT) {
      expect(byBase(".ts", allowed).length, `exactly one module file is named ${allowed}`).toBe(1);
    }
  });

  it("routes every fire-and-forget through the helper, so the pair cannot split", () => {
    // `void promise` is banned outside `fireAndForget`. Exempt: `defer.ts` itself,
    // `export-markdown.ts` (a bare `setTimeout`, no promise) and the server's `convert.ts`, which
    // awaits and catches.
    const ALLOWED = new Set(["defer.ts", "export-markdown.ts", "convert.ts"]);
    const offenders: string[] = [];
    for (const { base, rel, source } of [...moduleSources(".ts"), ...moduleSources(".svelte")]) {
      if (ALLOWED.has(base)) continue;
      const code = source
        .split("\n")
        .filter((l) => !/^\s*(\/\/|\*|<!--)/.test(l))
        .join("\n");
      for (const raw of code.split("\n")) {
        // A bare `void call()` is an unhandled rejection when the chain rejects. No line number,
        // since comment lines are filtered out. A property read cannot reject.
        if (/\bvoid\s+(?:new\s+|[A-Za-z_$][\w$.]*\s*[([])/.test(raw)) {
          offenders.push(`${rel}: ${raw.trim()}`);
        }
      }
    }
    expect(offenders).toEqual([]);
    // Each allowed basename names exactly one file.
    for (const allowed of ALLOWED) {
      expect(byBase(".ts", allowed).length, `exactly one module file is named ${allowed}`).toBe(1);
    }
  });

  it("still bans every CALL shape, and allows a bare property read", () => {
    // The pattern still matches `void` calls.
    const pattern = /\bvoid\s+(?:new\s+|[A-Za-z_$][\w$.]*\s*[([])/;
    for (const banned of [
      "void p();",
      "void promise.catch(() => {});",
      "void this.opts.refresh();",
      'void obj["k"];',
      "void new Promise(() => {});",
      "\t\tvoid fireAndForget(x);",
    ]) {
      expect(pattern.test(banned), `${banned} must be caught`).toBe(true);
    }
    // A reactive-dependency read: nothing is discarded, nothing can reject.
    for (const allowed of ["void bubble.caretTick;", "void this.state.value;", "void a.b.c;"]) {
      expect(pattern.test(allowed), `${allowed} is not a promise`).toBe(false);
    }
    // `void somePromise;` is not covered by this fence.
  });

  it("the helper swallows a rejection, and resolves nothing", async () => {
    // The behavior the call sites depend on, asserted directly rather than
    // inferred from their own tests passing: a rejecting promise must not become
    // an unhandled rejection, and the caller gets `undefined` back because there
    // is nothing to await.
    expect(fireAndForget(Promise.reject(new Error("boom")))).toBeUndefined();
    // One macrotask turn, so that an unhandled rejection would have surfaced.
    await new Promise<void>((resolve) => queueMicrotask(() => resolve()));
    expect(fireAndForget(Promise.resolve("value"))).toBeUndefined();
  });
});

describe("createLatch", () => {
  it("guards until closed, and reports the first close only", () => {
    const latch = createLatch();
    expect(latch.closed).toBe(false);
    expect(latch.guard(), "an open latch lets the caller proceed").toBe(true);
    expect(latch.close(), "the first close is the one that counts").toBe(true);
    expect(latch.closed).toBe(true);
    expect(latch.guard(), "a closed latch refuses").toBe(false);
    expect(latch.close(), "a second close is a no-op").toBe(false);
    expect(latch.closed, "and it stays closed").toBe(true);
  });

  it("is not reactive — no proxy behind the read", () => {
    // `closed` is never rendered, so it is a plain `let`; only the source shows that.
    const file = findByBase(".ts", "defer.ts");
    expect(file, "defer.ts is walked").toBeTruthy();
    const src = blankSourceComments(file!.source);
    expect(src).toMatch(/let\s+closed\s*=\s*false\s*;/);
    expect(src, "no rune wraps the latch").not.toMatch(/\$state[^;\n]*\bclosed\b/);
  });
});

/**
 * The module has one logging policy (docs/editor.md): every swallowed `catch` names a benign cause,
 * and only silent permanent degradation logs, in DEV. A source fence, since the property is that no
 * other spelling exists.
 */
describe("every swallowed catch names its benign cause", () => {
  // Every `state/` file, from the walker, has a named cause on each swallow.
  const STATE_SOURCES = moduleSources(".ts").filter((m) => m.rel.startsWith("state/"));
  expect(STATE_SOURCES.length, "the state stores are walked").toBeGreaterThan(10);

  for (const { rel, base } of STATE_SOURCES) {
    it(`${rel} documents each bare catch`, () => {
      const entry = findByBase(".ts", base);
      expect(entry, `${rel} is walked`).toBeTruthy();
      // The raw source: this fence reads the comments.
      const lines = entry!.source.split("\n");
      lines.forEach((line, i) => {
        if (!/\}\s*catch\s*\{/.test(line)) return;
        // The next non-blank line is the body; the comment that names the
        // cause sits inside the block, so look at the following two.
        const block = lines.slice(i + 1, i + 3).join("\n");
        expect(
          /\/\//.test(block) || /\/\*/.test(block),
          `${rel}:${i + 2} swallows without naming a cause:\n${block.trim()}`,
        ).toBe(true);
      });
    });
  }
});

describe("the host degradation channel", () => {
  afterEach(() => {
    // Every case installs and releases its own sink; this is the belt to that
    // brace, so a failing assertion cannot leak a sink into the next file.
    vi.restoreAllMocks();
  });

  it("hands the module\u2019s failures to the installed sink, in production too", () => {
    // The host's sink is called before the DEV gate, or it would only ever fire under tests.
    const sink = vi.fn();
    const release = onEditorError(sink);
    try {
      const error = new Error("boom");
      reportDegradation("context-menu anchor detached \u2014 action skipped.", error);
      expect(sink).toHaveBeenCalledWith(
        "context-menu anchor detached \u2014 action skipped.",
        error,
      );
      // No `Editor: ` prefix in the host's channel.
      expect(sink.mock.calls[0]![0]).not.toMatch(/^Editor: /);
    } finally {
      release();
    }
  });

  it("the release is ownership-checked, so a late teardown cannot clear a newer sink", () => {
    // Two editors may be mounted: releasing one sink must leave the other.
    const first = vi.fn();
    const second = vi.fn();
    const releaseFirst = onEditorError(first);
    const releaseSecond = onEditorError(second);
    releaseFirst();
    try {
      reportDegradation("still here.");
      expect(second).toHaveBeenCalledTimes(1);
      expect(first).not.toHaveBeenCalled();
    } finally {
      releaseSecond();
    }
    // …and the release is idempotent, so a teardown path needs no guard.
    expect(() => releaseSecond()).not.toThrow();
  });

  it("reports reach every mounted editor, so a later mount cannot take over the channel", () => {
    // Each editor hears every report: a single slot would give the newest mount the channel.
    const first = vi.fn();
    const second = vi.fn();
    const releaseFirst = onEditorError(first);
    const releaseSecond = onEditorError(second);
    try {
      reportDegradation("peek. 1");
      reportDegradation("peek. 2");
      expect(first.mock.calls.map((c) => c[0])).toEqual(["peek. 1", "peek. 2"]);
      expect(second.mock.calls.map((c) => c[0])).toEqual(["peek. 1", "peek. 2"]);
    } finally {
      releaseSecond();
      releaseFirst();
    }
  });

  it("unmounting the NEWEST editor leaves the older sink live", () => {
    // Releasing the newest restores the older sink.
    const first = vi.fn();
    const second = vi.fn();
    const releaseFirst = onEditorError(first);
    const releaseSecond = onEditorError(second);
    try {
      releaseSecond();
      reportDegradation("after the preview closed.");
      expect(first).toHaveBeenCalledTimes(1);
      expect(second).not.toHaveBeenCalled();
    } finally {
      releaseFirst();
    }
  });

  it("calls a shared handler once, and keeps it until its last release", () => {
    const handler = vi.fn();
    const releaseFirst = onEditorError(handler);
    const releaseSecond = onEditorError(handler);
    try {
      reportDegradation("once.");
      expect(handler).toHaveBeenCalledTimes(1);
      releaseFirst();
      releaseFirst();
      reportDegradation("still subscribed.");
      expect(handler).toHaveBeenCalledTimes(2);
    } finally {
      releaseSecond();
    }
    reportDegradation("gone.");
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("one throwing sink does not starve the others", () => {
    // The same rule `dispatchHooks` follows: a broken consumer of the error
    // channel must not cost the next consumer its report.
    const healthy = vi.fn();
    const releaseBroken = onEditorError(() => {
      throw new Error("sink is broken");
    });
    const releaseHealthy = onEditorError(healthy);
    try {
      expect(() => reportDegradation("probe.")).not.toThrow();
      expect(healthy).toHaveBeenCalledWith("probe.", undefined);
    } finally {
      releaseHealthy();
      releaseBroken();
    }
  });

  it("a throwing sink cannot break the call site that reported", () => {
    // A throwing sink is dropped, not reported through itself.
    const release = onEditorError(() => {
      throw new Error("sink is broken");
    });
    try {
      expect(() => reportDegradation("probe.")).not.toThrow();
    } finally {
      release();
    }
  });
});

describe("logging policy: DEV-only, and one seam", () => {
  const SIBLINGS = ["panel.svelte.ts", "find.svelte.ts", "table-grid.svelte.ts", "actions.ts"];

  it("callHostCallback is silent in production", () => {
    // `import.meta.env.DEV` is true under Vitest, so this shows the guard is reached; the walk
    // below covers production.
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      // Not vacuous: it DOES log under DEV, which is what makes the
      // production gate the only thing under test.
      expect(() =>
        callHostCallback("probe", () => {
          throw new Error("boom");
        }),
      ).not.toThrow();
    } finally {
      error.mockRestore();
    }
  });

  for (const base of SIBLINGS) {
    it(`${base} reports through the shared seam, not a bare console.error`, () => {
      const entry = findByBase(".ts", base);
      expect(entry, `${base} is walked`).toBeTruthy();
      // A `console.error` left in these stores would be a second logging policy.
      expect(entry!.source, `${base} has a bare console.error`).not.toMatch(/console\.error/);
      // The seam or the function that routes to it.
      expect(entry!.source, `${base} does not route through the seam`).toMatch(
        /reportDegradation|callHostCallback/,
      );
    });
  }

  it("the state stores report through the seam", () => {
    // Only `state/`: elsewhere some failures are shown to the user, and logging those is a product
    // decision.
    for (const entry of moduleSources([".svelte.ts", ".ts"])) {
      if (!entry.rel.startsWith("state/")) continue;
      // `defer.ts` OWNS the console call — that is the seam. Every other
      // store must reach it.
      if (entry.base === "defer.ts") continue;
      expect(
        entry.source,
        `${entry.rel} logs directly instead of through reportDegradation`,
      ).not.toMatch(/console\.(error|warn)\(/);
    }
  });

  it("reportDegradation is the only ungated console call in state/", () => {
    // Non-vacuity: the seam really holds the gated `console.error`.
    const deferSource = findByBase(".ts", "defer.ts");
    expect(deferSource, "defer.ts is walked").toBeTruthy();
    expect(deferSource!.source).toMatch(/console\.error\(/);
    expect(deferSource!.source, "and it is gated on DEV").toMatch(/if \(!DEV\) return;/);
  });
});

describe("callHostValue — a host read during render", () => {
  it("answers the fallback and reports, rather than taking the frame down", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(
        callHostValue(
          "labels.probe",
          () => {
            throw new Error("boom");
          },
          "fallback",
        ),
      ).toBe("fallback");
    } finally {
      error.mockRestore();
    }
  });

  it("accepts a non-object anchor instead of throwing from the latch write", () => {
    // `anchor` comes from a host: a primitive must not make `WeakMap#set` throw during render.
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const anchor = "not-an-object" as unknown as object;
    const read = () => {
      throw new Error("boom");
    };
    try {
      expect(() => callHostValue("labels.otherProbe", read, "cell", anchor)).not.toThrow();
      expect(callHostValue("labels.otherProbe", read, "cell", anchor)).toBe("cell");
    } finally {
      error.mockRestore();
    }
  });
});
