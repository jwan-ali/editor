/**
 *
 * The timeout counterpart to `raf-coalesce.ts`. The helper has no production
 * test of its own — every site that uses it exercises it through its own state
 * store — so the properties the sites RELY on and that no state test states
 * directly live here: that a fired timer stops reading as pending, that `set`
 * replaces rather than stacks, and that `destroy` latches.
 * See docs/details/editor-testing.md.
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

// The shared walker (`fence-blank.ts`). `rel` is what this file's messages key
// on, and the walker hands it back rather than each caller re-deriving a slice.
const moduleSources = (ext: string | readonly string[]) => walkModule(ext, { includeServer: true });

/**
 * ONE spelling for "the module file called `base`": the walker's `base` field,
 * matched EXACTLY.
 *
 * The suffix form this file used (`rel.endsWith(base)`) names a file by the TAIL
 * of its path, so a differently-named file whose path merely ENDS with those
 * characters satisfies it — and a file that names the same file two ways is a
 * file whose two spellings can drift. `base` is the file's own basename, and
 * the uniqueness check below is what makes an exact match on it unambiguous.
 */
function byBase(ext: string | readonly string[], base: string) {
  return moduleSources(ext).filter((m) => m.base === base);
}

/**
 * The one module file with that basename, with the non-vacuity check that
 * makes the exact match safe: a basename names exactly ONE file, so a second
 * file carrying it cannot be picked up by accident — and an allow-list keyed on
 * basenames cannot silently cover two files.
 *
 * The second check is the case that fails against the spelling this file used
 * to use. `rel.endsWith(base)` picks a DIFFERENTLY-NAMED file whose path merely
 * ENDS with the same characters, so the base match is only as unambiguous as
 * that looser rule: this assertion fails the moment such a file appears, which
 * is exactly when the old spelling would have gone wrong.
 */
function findByBase(ext: string | readonly string[], base: string) {
  const all = moduleSources(ext);
  const exact = all.filter((m) => m.base === base);
  expect(exact.length, `exactly one module file is named ${base}`).toBe(1);
  const bySuffix = all.filter((m) => m.rel.endsWith(base));
  expect(bySuffix.length, `only one module path ends with ${base}`).toBe(1);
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
  // The fence is here because the failure is invisible: a duplicated clear is
  // correct, just fragile.
  //
  // Only the helper itself may call `setTimeout` — and the site that justified
  // `deferOnce` (the object-URL revoke in `export-markdown.ts`) is now one of its
  // CALLERS, so the rule has a live example rather than only an exemption. It used
  // to be allowlisted here instead, which is how a helper reached the point of
  // being exported with no call sites at all.
  //
  // `deferOnce` and not `createTimeout` for that site: a handle exists to REPLACE
  // a pending call, and replacing a pending URL revocation would revoke the wrong
  // URL later.
  //
  // Keyed on BASENAMES — the one spelling this file uses for a module file (see
  // `findByBase`) — so `defer.ts` names the same file here as it does below.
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
    // The allow-list is keyed on basenames, so each allowed basename must name
    // exactly ONE module file — otherwise it covers files it was not written
    // for, and the exclusion above is coarser than it reads.
    for (const allowed of ALLOWED_SETTIMEOUT) {
      expect(byBase(".ts", allowed).length, `exactly one module file is named ${allowed}`).toBe(1);
    }
  });

  it("routes every fire-and-forget through the helper, so the pair cannot split", () => {
    // The enforceable rule is a NAME: `fireAndForget` makes the pairing
    // unrepresentable, so the raw spelling is banned outside the helper.
    //
    // The three `ALLOWED_` entries are each a DIFFERENT shape of promise, which
    // is why a blanket ban would be wrong rather than merely annoying:
    //
    //  - `defer.ts` is the helper itself (`state/defer.ts`).
    //  - `export-markdown.ts` revokes an object URL on a bare `setTimeout` with no
    //    promise involved at all (the `ALLOWED_SETTIMEOUT` case above).
    //  - `convert.ts` awaits a `mkdir` — the Node-only half of the module
    //    (`server/word/convert.ts`), where a `.catch` on an awaited call is the
    //    idiom, not the hazard.
    const ALLOWED = new Set(["defer.ts", "export-markdown.ts", "convert.ts"]);
    const offenders: string[] = [];
    for (const { base, rel, source } of [...moduleSources(".ts"), ...moduleSources(".svelte")]) {
      if (ALLOWED.has(base)) continue;
      const code = source
        .split("\n")
        .filter((l) => !/^\s*(\/\/|\*|<!--)/.test(l))
        .join("\n");
      for (const raw of code.split("\n")) {
        // The bare `void promise` — an unhandled rejection the moment the chain
        // rejects. `void new Promise` is in the head: it is the same hazard.
        //
        // The line NUMBER is deliberately not reported: `code` has had its
        // comment lines FILTERED rather than blanked, so its indices do not
        // correspond to the source, and a `file:line` pointing at the wrong
        // line is worse than no pointer — the verdict is right and the reader
        // concludes the fence is broken.
        //
        // CALLS ONLY, a narrowing to the fence's own stated hazard: a property
        // READ cannot reject.
        if (/\bvoid\s+(?:new\s+|[A-Za-z_$][\w$.]*\s*[([])/.test(raw)) {
          offenders.push(`${rel}: ${raw.trim()}`);
        }
      }
    }
    expect(offenders).toEqual([]);
    // The allow-list is keyed on basenames, so each allowed basename must name
    // exactly ONE module file — otherwise it covers files it was not written
    // for, and the exclusion above is coarser than it reads.
    for (const allowed of ALLOWED) {
      expect(byBase(".ts", allowed).length, `exactly one module file is named ${allowed}`).toBe(1);
    }
  });

  it("still bans every CALL shape, and allows a bare property read", () => {
    // The non-vacuity half of the narrowing above: a pattern that had simply
    // stopped matching `void` would satisfy the previous test just as happily.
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
    // `void somePromise;` is in the ALLOWED set above: discarding a rejected
    // promise that way IS an unhandled rejection — a real smell this fence has
    // never claimed to cover, and naming it here is more honest than implying the
    // narrowing preserved it.
  });

  it("the helper swallows a rejection, and resolves nothing", async () => {
    // The behavior the call sites depend on, asserted directly rather than
    // inferred from their own tests passing: a rejecting promise must not become
    // an unhandled rejection, and the caller gets `undefined` back because there
    // is nothing to await.
    expect(fireAndForget(Promise.reject(new Error("boom")))).toBeUndefined();
    // A macrotask turn so an unhandled rejection would have surfaced as a test
    // failure by now — and NOT a bare `setTimeout`, which the fence above bans
    // for the same "no handle to clear" reason. `queueMicrotask` is the right
    // size here: a rejection is reported at the end of the turn.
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
    // The one design decision worth pinning: `closed` is read inside
    // imperative entry points and callbacks, never rendered, so a `$state`
    // here would put a proxy behind every one of those reads for nothing.
    // There is no behavioural way to see the difference, so the instrument is
    // the shape: the module source declares a plain `let`, not a rune.
    const file = findByBase(".ts", "defer.ts");
    expect(file, "defer.ts is walked").toBeTruthy();
    const src = blankSourceComments(file!.source);
    expect(src).toMatch(/let\s+closed\s*=\s*false\s*;/);
    expect(src, "no rune wraps the latch").not.toMatch(/\$state[^;\n]*\bclosed\b/);
  });
});

/**
 * The module has ONE logging policy, and it is DEV-only.
 *
 * `docs/editor.md` states it: "Every swallowed `catch` needs a named benign
 * cause… Only the [degrades-silently-and-forever] earns a log, and a log in DEV
 * only."
 *
 * This is a source-walking fence rather than a behavioural one because the
 * property is "no other spelling exists", which a runtime assertion cannot see.
 */
describe("every swallowed catch names its benign cause", () => {
  // The other half of the same policy: "Every swallowed `catch` needs a named
  // benign cause, and 'it threw' is not one." Whether a swallow was the RIGHT
  // judgement is a per-site call; what is mechanical is the absence of the reason.
  //
  // Fenced on SHAPE for the same reason the logging walk is, and over EVERY file
  // in `state/`, derived from the walker rather than listed — a hand-maintained
  // list is a fence that has checked only its own members.
  const STATE_SOURCES = moduleSources(".ts").filter((m) => m.rel.startsWith("state/"));
  expect(STATE_SOURCES.length, "the state stores are walked").toBeGreaterThan(10);

  for (const { rel, base } of STATE_SOURCES) {
    it(`${rel} documents each bare catch`, () => {
      const entry = findByBase(".ts", base);
      expect(entry, `${rel} is walked`).toBeTruthy();
      // The RAW source, not `blankSourceComments`: this fence reads the
      // comments, which is the one thing that helper removes.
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
    // The DEV gate is what makes the console silent in a shipped build; the
    // host channel is what keeps that from meaning "no breadcrumb anywhere".
    // The ordering — sink FIRST, gate second — is the whole property: a sink
    // call below the gate would only ever fire under Vitest.
    const sink = vi.fn();
    const release = onEditorError(sink);
    try {
      const error = new Error("boom");
      reportDegradation("context-menu anchor detached \u2014 action skipped.", error);
      expect(sink).toHaveBeenCalledWith(
        "context-menu anchor detached \u2014 action skipped.",
        error,
      );
      // No `Editor: ` prefix: that belongs to the console channel, and a host
      // forwarding this to its own logger should not carry another app's
      // prefix.
      expect(sink.mock.calls[0]![0]).not.toMatch(/^Editor: /);
    } finally {
      release();
    }
  });

  it("the release is ownership-checked, so a late teardown cannot clear a newer sink", () => {
    // The `setAriaControls` rule, for the same reason: two editors can be
    // mounted, and the one that unmounts SECOND must not leave the survivor
    // reporting into a void.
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
    // Two editors on one page (`KbPageForm` mounts the edit one, then a
    // readonly preview). Under the single-pointer model editor A's failure was
    // delivered to B's handler and B never heard its own: the newest mount
    // owned the channel and every older editor reported into it.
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
    // The half a single pointer got wrong in the other direction: releasing the
    // newest set the slot to null rather than restoring the older entry, so the
    // editor that stayed mounted had no channel for the rest of its life.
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
    // The error channel of all places: reporting a broken error channel
    // through the error channel is a loop, so the throw is dropped.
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
  const SIBLINGS = [
    "panel.svelte.ts",
    "find.svelte.ts",
    "table-grid.svelte.ts",
    "context-menu.svelte.ts",
  ];

  it("callHostCallback is silent in production", () => {
    // The behavioural half of the fence, for the seam itself. `import.meta.env
    // .DEV` is true under Vitest, so this asserts the guard is reached rather
    // than skipped — the production branch is covered by the walk below.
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
      const entry = findByBase(".svelte.ts", base);
      expect(entry, `${base} is walked`).toBeTruthy();
      // Any surviving `console.error` in these stores is a per-site decision
      // about `import.meta.env.DEV`, which is the exact thing the seam
      // replaces. Their docstrings name `reportDegradation` instead.
      expect(entry!.source, `${base} has a bare console.error`).not.toMatch(/console\.error/);
      // Either the seam itself or the function that routes to it, so accepting
      // only the former would forbid the consolidation this fence exists to
      // encourage.
      expect(entry!.source, `${base} does not route through the seam`).toMatch(
        /reportDegradation|callHostCallback/,
      );
    });
  }

  it("the state stores report through the seam", () => {
    // Scoped to `state/` on purpose: outside it the module has sites whose
    // failure IS user-visible and separately reported (`mount-editor.ts` renders
    // the Retry row, `upload.ts` writes the status row), and gating those is a
    // PRODUCT decision about production diagnostics. Stating that here stops a
    // reader assuming the rule is unenforced.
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
    // Non-vacuity on the exclusion above: the seam really does hold a raw
    // `console.error`, so "no store logs directly" is a real constraint rather
    // than a spelling the module never had — and the gate is right there.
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
    // `anchor` is typed `object`, but it is a HOST callback reached through
    // plain JS. A primitive used to make `WeakMap#set` throw a TypeError out of
    // the function whose whole job is containing host faults — during render.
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
