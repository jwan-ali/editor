/**
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  applyLink,
  isFetchableImageUrl,
  isRenderableHref,
  isSafeHref,
  markdownAlt,
  markdownDestination,
  markdownLinkText,
  normalizeUrl,
  openInNewTab,
  safeHrefOrNull,
  safeRenderableHrefOrNull,
} from "./link-url";
import { isAllowedUri } from "@tiptap/extension-link";
import { readSource } from "./testing/read-source";

describe("normalizeUrl", () => {
  it("leaves absolute http/https URLs untouched", () => {
    expect(normalizeUrl("https://example.com")).toBe("https://example.com");
    expect(normalizeUrl("http://example.com/x?y=1#z")).toBe("http://example.com/x?y=1#z");
  });

  it("leaves other known schemes untouched", () => {
    expect(normalizeUrl("mailto:a@b.com")).toBe("mailto:a@b.com");
    expect(normalizeUrl("tel:+123456")).toBe("tel:+123456");
    expect(normalizeUrl("ftp://files.example.com")).toBe("ftp://files.example.com");
    expect(normalizeUrl("file:///C:/doc.pdf")).toBe("file:///C:/doc.pdf");
  });

  it("prepends https:// to bare domains", () => {
    expect(normalizeUrl("weblars.com")).toBe("https://weblars.com");
    expect(normalizeUrl("www.weblars.com/kb/page")).toBe("https://www.weblars.com/kb/page");
    expect(normalizeUrl("example.co.uk/about#team")).toBe("https://example.co.uk/about#team");
  });

  it("prepends mailto: to email shapes", () => {
    expect(normalizeUrl("info@weblars.com")).toBe("mailto:info@weblars.com");
  });

  it("prepends mailto: to dotless hosts (user@localhost)", () => {
    expect(normalizeUrl("user@localhost")).toBe("mailto:user@localhost");
    expect(normalizeUrl("user@intranet")).toBe("mailto:user@intranet");
    expect(isSafeHref(normalizeUrl("user@localhost"))).toBe(true);
  });

  // ReDoS guards. `normalizeUrl` runs on every keystroke of the link form's URL
  // field and once per link token of an imported markdown document, so both
  // shape heuristics must stay linear. The assertions are a wall-clock budget
  // rather than an exact time, so they are not flaky on a loaded CI box. See
  // docs/details/editor-urls-and-content.md §Both shape heuristics are linear.
  describe("pathological inputs stay fast", () => {
    it("a long dotted bare-domain shape does not backtrack quadratically", () => {
      // Both magnitudes, because the old failure mode was growth and a
      // single sample cannot see growth (§15 of the audit lessons).
      for (const dots of [400, 12_800]) {
        const attack = `${"a".repeat(60)}${".".repeat(dots)}`;
        const started = performance.now();
        const out = normalizeUrl(attack);
        const elapsed = performance.now() - started;
        // Linear now, so there is no length gate: the value is normalized
        // rather than skipped.
        expect(out, `${dots} dots`).toBe(`https://${attack}`);
        expect(elapsed, `${dots} dots took ${elapsed.toFixed(1)}ms`).toBeLessThan(250);
      }
    });

    it("still accepts a real multi-label host of realistic length", () => {
      expect(normalizeUrl("info@mail.corp.weblars.co.uk")).toBe(
        "mailto:info@mail.corp.weblars.co.uk",
      );
      expect(normalizeUrl("a.b.c.d.example.com/deep/path?q=1#f")).toBe(
        "https://a.b.c.d.example.com/deep/path?q=1#f",
      );
    });

    // TWO magnitudes, because a single sample point cannot see growth.
    // §15 of docs/details/editor-audit-lessons.md.
    it("stays under budget across two magnitudes of dot count, not one", () => {
      for (const dots of [400, 12_800]) {
        // The `/x` tail is the FAILING shape: it is what forced the old
        // pattern to explore every decomposition rather than accept on
        // the first.
        const attack = `a@a${".a".repeat(dots)}/x`;
        const started = performance.now();
        const out = normalizeUrl(attack);
        const elapsed = performance.now() - started;
        expect(out, `${dots} dots`).not.toMatch(/^mailto:/);
        expect(elapsed, `${dots} dots took ${elapsed.toFixed(1)}ms`).toBeLessThan(250);
      }
    });

    it("normalizes a mailto shape past the old ceiling", () => {
      // The branch is linear now, so the length gate is gone. This is the
      // value the old test pinned as "skipped": it comes back with the
      // prefix, because the cost of deciding is one scan and the aggregate
      // case (thousands of links in one import) is what the gate could not
      // cover.
      const long = `a@a${".a".repeat(2000)}`;
      expect(long.length).toBeGreaterThan(2048);
      const started = performance.now();
      expect(normalizeUrl(long)).toBe(`mailto:${long}`);
      expect(performance.now() - started).toBeLessThan(250);
      const short = `a@a${".a".repeat(200)}`;
      expect(normalizeUrl(short)).toBe(`mailto:${short}`);
    });
  });

  // The linear shape tests replaced two quadratic patterns. Their whole
  // value is the SAME accept set, so this fences it: `REF_*` below are the
  // patterns that used to ship, reproduced here only as the reference, and
  // the corpus is short enough that a quadratic reference is harmless.
  describe("the linear shape tests accept exactly what the patterns did", () => {
    const REF_MAILTO = /^[^\s/@]+@[^\s@/]+(?:\.[^.\s@/]+)*$/;
    const REF_BARE = /^[^\s/]+\.[^\s/]{2,}([/?#].*)?$/;

    // `normalizeUrl`'s branch order, with the reference patterns standing in
    // for the two rewrites. The corpus excludes the branches that would run
    // first: it starts with `a` (not `#`, `/`, `./`, `../`) and contains no
    // `:`. It also excludes whitespace, because `normalizeUrl` strips the
    // whole ignored class BEFORE the shape test — a whitespace-free string
    // is the only kind the shape test ever sees.
    function refNormalize(s: string): string {
      if (REF_MAILTO.test(s)) return `mailto:${s}`;
      if (REF_BARE.test(s)) return `https://${s}`;
      return s;
    }

    it("agrees on every short string over the interesting alphabet", () => {
      const alphabet = ["a", "b", ".", "@", "/", "?", "#", "-"];
      const corpus: string[] = [];
      const walk = (prefix: string): void => {
        if (prefix.length > 0 && prefix.startsWith("a")) corpus.push(prefix);
        if (prefix.length === 5) return;
        for (const ch of alphabet) walk(prefix + ch);
      };
      walk("");
      expect(corpus.length).toBeGreaterThan(1000);
      for (const s of corpus) {
        expect(normalizeUrl(s), JSON.stringify(s)).toBe(refNormalize(s));
      }
    });

    it("pins the cases a hand-written reader would get wrong", () => {
      // The FIRST dot is the witness: the label after it may itself contain
      // dots, so `a.b.c` is accepted through the dot at index 1.
      expect(normalizeUrl("a.b.c")).toBe("https://a.b.c");
      // Two characters after the dot, minimum.
      expect(normalizeUrl("a.bc")).toBe("https://a.bc");
      expect(normalizeUrl("a.b")).toBe("a.b");
      expect(normalizeUrl("ab.c")).toBe("ab.c");
      expect(normalizeUrl(".ab")).toBe(".ab");
      // A `/` cuts the TOKEN, so the two-char floor applies before it.
      expect(normalizeUrl("a.b/c")).toBe("a.b/c");
      expect(normalizeUrl("a.bc/d")).toBe("https://a.bc/d");
      // A `?`/`#` is an ordinary token character — the tail may begin at one.
      expect(normalizeUrl("a.b?")).toBe("https://a.b?");
      expect(normalizeUrl("a?b.cd?")).toBe("https://a?b.cd?");
      // The DECISION runs on the space-stripped view, while the STORED value
      // keeps the interior space. `a.b x` decides on `a.bx` (two chars after
      // the dot), and `a. b` decides on `a.b` (one) — so the space cannot
      // rescue the floor.
      expect(normalizeUrl("a.b x")).toBe("https://a.b x");
      expect(normalizeUrl("a. b")).toBe("a. b");
    });
  });

  it("prepends http:// to schemeless loopback shapes", () => {
    expect(normalizeUrl("localhost:3000/kb/page")).toBe("http://localhost:3000/kb/page");
    expect(normalizeUrl("127.0.0.1:4000")).toBe("http://127.0.0.1:4000");
    expect(normalizeUrl("[::1]:4000/x")).toBe("http://[::1]:4000/x");
    // Bare loopback normalizes too (a verbatim "localhost" href would
    // resolve as a relative path, not the dev server).
    expect(normalizeUrl("localhost")).toBe("http://localhost");
    expect(isSafeHref(normalizeUrl("localhost:3000/kb/page"))).toBe(true);
  });

  it("keeps site-relative paths and anchors intact", () => {
    expect(normalizeUrl("/kb/page")).toBe("/kb/page");
    expect(normalizeUrl("../up/page")).toBe("../up/page");
    expect(normalizeUrl("./sibling")).toBe("./sibling");
    expect(normalizeUrl("#section")).toBe("#section");
  });

  it("trims whitespace and treats empty as remove", () => {
    expect(normalizeUrl("  https://example.com  ")).toBe("https://example.com");
    expect(normalizeUrl("")).toBe("");
    expect(normalizeUrl("   ")).toBe("");
    expect(normalizeUrl(null)).toBe("");
  });

  it("passes through single words that are not domains (intranet paths etc.)", () => {
    expect(normalizeUrl("intranet")).toBe("intranet");
  });

  it("preserves internal spaces in relative output (browser encodes on click)", () => {
    // The scheme TEST strips whitespace everywhere (so `java\tscript:`
    // cannot hide), but the RETURNED relative value keeps its spaces —
    // `my notes/page` is a filename, not an obfuscated scheme.
    expect(normalizeUrl("my notes/page")).toBe("my notes/page");
    expect(isSafeHref("my notes/page")).toBe(true);
  });

  it("rejects custom-host ports both ways (unknown scheme — use http:// explicitly)", () => {
    // normalizeUrl leaves it verbatim (no dot, not loopback)…
    expect(normalizeUrl("intranet:3000")).toBe("intranet:3000");
    // …and isSafeHref rejects the unknown scheme, so applyLink removes
    // instead of inserting an `href="intranet:…"`.
    expect(isSafeHref("intranet:3000")).toBe(false);
    expect(isSafeHref(normalizeUrl("intranet:3000"))).toBe(false);
    expect(normalizeUrl("http://intranet:3000/x")).toBe("http://intranet:3000/x");
    expect(isSafeHref("http://intranet:3000/x")).toBe(true);
  });

  it("leaves bare filenames verbatim instead of prefixing https", () => {
    expect(normalizeUrl("notes.md")).toBe("notes.md");
    expect(normalizeUrl("report.pdf")).toBe("report.pdf");
    expect(normalizeUrl("photo.JPG")).toBe("photo.JPG");
    // Domains (and domains with paths) still get https.
    expect(normalizeUrl("weblars.com")).toBe("https://weblars.com");
    expect(normalizeUrl("example.com/about")).toBe("https://example.com/about");
  });

  it("strips C0/whitespace before the scheme test (parity with isSafeHref)", () => {
    // Interior obfuscation must not dodge the scheme branch into a bogus
    // https:// host or a verbatim return.
    expect(normalizeUrl("https:\t//example.com")).toBe("https://example.com");
    expect(normalizeUrl("java\tscript:alert(1)")).toBe("java\tscript:alert(1)");
    expect(isSafeHref(normalizeUrl("java\tscript:alert(1)"))).toBe(false);
    // Control-only input is empty, not a link.
    expect(normalizeUrl("\x00")).toBe("");
  });
});

describe("openInNewTab", () => {
  it("clicks an attached anchor and cleans it up; empty urls are no-ops", () => {
    let connectedAtClick: boolean | null = null;
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      connectedAtClick = this.isConnected;
    });
    try {
      openInNewTab("https://example.com/x");
      expect(click).toHaveBeenCalledTimes(1);
      expect(connectedAtClick).toBe(true);
      expect(document.body.querySelector("a")).toBe(null);
      openInNewTab("");
      openInNewTab(null);
      openInNewTab(undefined);
      expect(click).toHaveBeenCalledTimes(1);
    } finally {
      click.mockRestore();
    }
  });

  it("refuses javascript:/data:/vbscript:/blob: URLs (DOM-XSS sink)", () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      for (const bad of [
        "javascript:alert(1)",
        "  javascript:alert(1)",
        "JAVASCRIPT:alert(1)",
        "\x01javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "vbscript:msgbox(1)",
        "blob:https://example.com/x",
      ]) {
        openInNewTab(bad);
      }
      expect(click).not.toHaveBeenCalled();
    } finally {
      click.mockRestore();
    }
  });

  it("mounts the transient anchor under an explicit container (shadow-root seam)", () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      const mount = document.createElement("div");
      document.body.append(mount);
      openInNewTab("https://example.com/x", mount);
      expect(click).toHaveBeenCalledTimes(1);
      expect(mount.querySelector("a")).toBe(null); // cleaned up after click
      mount.remove();
    } finally {
      click.mockRestore();
    }
  });

  it("no-ops instead of throwing when there is no mount target (null body)", () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const body = document.body;
    // Simulate head-phase SSR/hydration with a null body.
    Object.defineProperty(document, "body", { value: null, configurable: true });
    try {
      expect(() => openInNewTab("https://example.com/x")).not.toThrow();
      expect(click).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(document, "body", { value: body, configurable: true });
      click.mockRestore();
    }
  });
});

describe("isSafeHref", () => {
  it("allows allowlisted schemes, anchors, relative paths and bare domains", () => {
    for (const ok of [
      "https://example.com",
      "mailto:a@b.com",
      "#section",
      "/kb/page",
      "./sibling",
      "../up",
      "file:///C:/doc.pdf",
      "example.com",
      "intranet",
      "localhost",
      "localhost:3000",
      "localhost:3000/kb/page",
      "127.0.0.1",
      "127.0.0.1:4000/kb/page",
      "[::1]:3000/kb",
    ]) {
      expect(isSafeHref(ok)).toBe(true);
    }
  });

  it("still rejects unknown schemes (the loopback widening is not a blanket pass)", () => {
    for (const bad of ["evil:payload", "foo:bar"]) {
      expect(isSafeHref(bad)).toBe(false);
    }
    // Scheme-less IPs have no executable scheme — the browser resolves
    // them relative to the page, so they stay in the relative bucket.
    expect(isSafeHref("192.168.1.10")).toBe(true);
  });

  it("rejects executable schemes case-insensitively and with C0 prefixes", () => {
    for (const bad of [
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "\x01javascript:alert(1)",
      "data:text/html,x",
      "vbscript:x",
      "blob:x",
      "evil:payload",
    ]) {
      expect(isSafeHref(bad)).toBe(false);
    }
    expect(isSafeHref("")).toBe(false);
    expect(isSafeHref(null)).toBe(false);
  });

  it("classifies backslash and whitespace-obfuscated relatives as the parser does", () => {
    // The prefix branches test the parser view (C0/DEL/space removed, `\`
    // folded to `/`), so these are recognized as what they really are. A single
    // leading backslash is a separator (same-origin); TWO are an authority
    // marker and go off-origin.
    const oneBackslash = String.raw`\evil.com/x`;
    const twoBackslashes = String.raw`\\evil.com/x`;
    for (const relative of [
      "/kb/page",
      "/kb/my page",
      "/\n//evil.com/x",
      oneBackslash,
      twoBackslashes,
      String.raw`/\/evil.com/x`,
    ]) {
      expect(isSafeHref(relative)).toBe(true);
    }
    // …but the off-origin ones are not, which is the distinction
    // `isFetchableImageUrl` exists to make.
    expect(isFetchableImageUrl("/kb/page")).toBe(true);
    expect(isFetchableImageUrl("/kb/my page")).toBe(true);
    expect(isFetchableImageUrl(oneBackslash)).toBe(true);
    expect(isFetchableImageUrl("//evil.com/x")).toBe(false);
    expect(isFetchableImageUrl(String.raw`/\/evil.com/x`)).toBe(false);
    expect(isFetchableImageUrl("/\n//evil.com/x")).toBe(false);
    expect(isFetchableImageUrl(twoBackslashes)).toBe(false);
    expect(isFetchableImageUrl("https://cdn.example.com/a.png")).toBe(true);
  });

  it("never lets a backslash smuggle a scheme past the gate", () => {
    // A `\` can never *start* a scheme, so this is relative, not
    // executable — and it stays root-relative (`/javascript:alert(1)`).
    expect(isSafeHref(String.raw`\javascript:alert(1)`)).toBe(true);
    expect(isSafeHref(String.raw`\\javascript:alert(1)`)).toBe(true);
    expect(isFetchableImageUrl(String.raw`\javascript:alert(1)`)).toBe(true);
    // `normalizeUrl` returns the two-backslash form verbatim (it IS
    // protocol-relative) rather than letting the bare-domain branch
    // prepend `https://` and produce a value that displays as a path but
    // navigates off-origin.
    const offOrigin = String.raw`\\evil.com/x`;
    expect(normalizeUrl(offOrigin)).toBe(offOrigin);
    expect(new URL(normalizeUrl(offOrigin), "https://host.example/kb/x").host).toBe("evil.com");
  });
});

describe("isRenderableHref", () => {
  it("refuses file:, which stays storable so it can round-trip", () => {
    // The store gate keeps `file:` for markdown export → import. The render and
    // open gates must not: a local path or a UNC share (`file://server/share`)
    // is a navigation the reader never asked for, and a live one in the
    // desktop build.
    expect(isSafeHref("file:///etc/passwd")).toBe(true);
    expect(isRenderableHref("file:///etc/passwd")).toBe(false);
    expect(isRenderableHref("file://server/share/x")).toBe(false);
    expect(isRenderableHref("FILE:///C:/x.pdf")).toBe(false);
    // The obfuscated spellings the store gate already sees through.
    expect(isRenderableHref("file\t:///etc/passwd")).toBe(false);
    expect(safeRenderableHrefOrNull("file:///C:/x.pdf")).toBeNull();
  });

  it("accepts every navigable shape the store gate accepts", () => {
    for (const ok of [
      "https://example.com",
      "mailto:a@b.com",
      "/kb/x",
      "#frag",
      "localhost:4000",
    ]) {
      expect(isRenderableHref(ok), ok).toBe(true);
    }
    expect(safeRenderableHrefOrNull("example.com")).toBe("https://example.com");
  });

  it("refuses a UNC path, which stays storable", () => {
    // A browser resolves these as `//host`; Word and a `file:` page open a network share.
    for (const unc of [
      "\\\\host\\share",
      "\\/host/share",
      "/\\host/share",
      " \t\\\\host\\share",
      "\\\u00a0\\host\\share",
    ]) {
      expect(isSafeHref(unc), unc).toBe(true);
      expect(isRenderableHref(unc), unc).toBe(false);
      expect(safeRenderableHrefOrNull(unc), unc).toBeNull();
    }
    for (const ok of ["//example.com/x", "\\kb", "/kb\\x", "https://example.com/a\\\\b"]) {
      expect(isRenderableHref(ok), ok).toBe(true);
    }
  });

  it("is the gate openInNewTab consults", () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    openInNewTab("file:///etc/passwd");
    expect(click).not.toHaveBeenCalled();
    openInNewTab("https://example.com");
    expect(click).toHaveBeenCalledOnce();
    click.mockRestore();
  });
});

describe("isSafeHref / normalizeUrl agreement", () => {
  // The two must agree on values `String.prototype.trim()` strips but the C0/DEL
  // parser view does not — otherwise a value clears the gate and still
  // normalizes to an empty destination. `isSafeHref` rejects what trims away.
  for (const blank of ["\u00A0", "\u3000", "\uFEFF", "\u202F", " \t "]) {
    it(`rejects a whitespace-only value (${JSON.stringify(blank)})`, () => {
      expect(isSafeHref(blank)).toBe(false);
      expect(normalizeUrl(blank)).toBe("");
      expect(safeHrefOrNull(blank)).toBe(null);
    });
  }
});

describe("safeHrefOrNull", () => {
  it("rejects an unallowlisted protocol", () => {
    expect(safeHrefOrNull("javascript:alert(1)")).toBe(null);
    expect(safeHrefOrNull("data:text/html,<script>")).toBe(null);
  });
  it("normalizes what it accepts", () => {
    expect(safeHrefOrNull("example.com/x")).toBe("https://example.com/x");
    expect(safeHrefOrNull("user@host.com")).toBe("mailto:user@host.com");
    expect(safeHrefOrNull("https://example.com/x")).toBe("https://example.com/x");
    // Internal spaces survive in a returned relative value (the browser
    // encodes on click) — the gate must not strip them.
    expect(safeHrefOrNull("my notes/page")).toBe("my notes/page");
  });
  it("rejects non-string input instead of coercing it", () => {
    // A non-string is refused rather than coerced: the coercion would make it a
    // DESTINATION (`safeHrefOrNull({a:1})` returned `'[object Object]'`, which
    // the image renderer wrote as `![alt](<%5Bobject%20Object%5D>)`). The
    // `unknown` parameter also let `node.attrs?.src` (typed `any` by tiptap)
    // through with no compile error. See
    // docs/details/editor-urls-and-content.md §Three href gates.
    expect(safeHrefOrNull(undefined)).toBe(null);
    expect(safeHrefOrNull(null)).toBe(null);
    expect(safeHrefOrNull(42)).toBe(null);
    expect(safeHrefOrNull({})).toBe(null);
    expect(safeHrefOrNull({ toString: () => "javascript:alert(1)" })).toBe(null);
    expect(safeHrefOrNull(["https://example.com"])).toBe(null);
    // And the positive control: a string is unaffected.
    expect(safeHrefOrNull("https://example.com")).toBe("https://example.com");
  });
});

describe("applyLink", () => {
  // Minimal chain stub: records the command sequence + payloads so the
  // collapsed-vs-range branching is pinned without loading tiptap.
  function mockEditor(opts: {
    empty: boolean;
    selectedText?: string;
    inLink?: boolean;
    linkRange?: { from: number; to: number };
    runResult?: boolean;
  }) {
    const calls: string[] = [];
    const seen: { setLink?: unknown; insert?: unknown; insertAt?: unknown[] } = {};
    let selection = opts.empty ? { from: 2, to: 2, empty: true } : { from: 0, to: 5, empty: false };
    const editor = {
      state: {
        get selection() {
          return selection;
        },
        set selection(v: { from: number; to: number; empty: boolean }) {
          selection = v;
        },
        doc: { textBetween: () => opts.selectedText ?? "" },
      },
      isActive: () => !!opts.inLink,
      chain: () => {
        const api: Record<string, (...args: never[]) => unknown> = {};
        api.focus = () => {
          calls.push("focus");
          return api;
        };
        api.extendMarkRange = () => {
          calls.push("extend");
          // Simulate ProseMirror expanding a collapsed link caret to
          // the whole link range.
          if (selection.empty && opts.inLink && opts.linkRange) {
            selection = { ...opts.linkRange, empty: false };
          }
          return api;
        };
        api.setLink = (...args: never[]) => {
          calls.push("setLink");
          seen.setLink = args[0];
          return api;
        };
        api.unsetLink = () => {
          calls.push("unset");
          return api;
        };
        api.insertContent = (...args: never[]) => {
          calls.push("insert");
          seen.insert = args[0];
          return api;
        };
        api.insertContentAt = (...args: never[]) => {
          calls.push("insertAt");
          seen.insertAt = args;
          return api;
        };
        api.setTextSelection = () => {
          calls.push("caret");
          return api;
        };
        api.run = () => opts.runResult ?? true;
        return api;
      },
    };
    return { editor: editor as never, calls, seen };
  }

  it("inserts a new linked node on a collapsed caret (never a stored mark)", () => {
    const { editor, calls, seen } = mockEditor({ empty: true });
    expect(applyLink(editor, "https://example.com", "Docs")).toBe("applied");
    expect(calls).toContain("insert");
    expect(calls).not.toContain("setLink");
    expect(seen.insert).toMatchObject({ text: "Docs" });
    expect((seen.insert as { marks: { attrs: { href: string } }[] }).marks[0]!.attrs.href).toBe(
      "https://example.com",
    );
  });

  it("falls back to the URL as text when the label is empty on insert", () => {
    const { editor, seen } = mockEditor({ empty: true });
    applyLink(editor, "https://example.com", "   ");
    expect(seen.insert).toMatchObject({ text: "https://example.com" });
  });

  it("links a range in place when the text is unchanged", () => {
    const { editor, calls, seen } = mockEditor({ empty: false, selectedText: "Docs" });
    applyLink(editor, "https://example.com", "Docs");
    expect(calls).toContain("setLink");
    expect(calls).not.toContain("insert");
    expect(seen.setLink).toMatchObject({ href: "https://example.com" });
  });

  it("replaces a range when the display text was edited", () => {
    const { editor, calls, seen } = mockEditor({ empty: false, selectedText: "Docs" });
    applyLink(editor, "https://example.com", "Guide");
    expect(calls).toContain("insertAt");
    expect(calls).not.toContain("setLink");
    expect(seen.insertAt?.[1]).toMatchObject({ text: "Guide" });
  });

  it("treats whitespace-only differences as unchanged (no replace churn)", () => {
    // textBetween joins block gaps with spaces while the dialog holds the
    // raw newlines — an exact compare mis-detected an untouched
    // multi-line selection as edited and replaced the range.
    const { editor, calls } = mockEditor({ empty: false, selectedText: "Docs Guide" });
    applyLink(editor, "https://example.com", "Docs\nGuide");
    expect(calls).toContain("setLink");
    expect(calls).not.toContain("insertAt");
  });

  it("replaces the whole link when a collapsed link caret edits the text", () => {
    const { editor, calls } = mockEditor({
      empty: true,
      inLink: true,
      linkRange: { from: 0, to: 4 },
    });
    applyLink(editor, "https://example.com", "Guide");
    expect(calls).toContain("extend");
    expect(calls).toContain("insertAt");
  });

  it("empty URL removes the link", () => {
    const { editor, calls } = mockEditor({ empty: false, selectedText: "Docs" });
    expect(applyLink(editor, "", "Docs")).toBe("removed");
    expect(calls).toContain("unset");
  });

  it("returns failed when the editor command rejects the change", () => {
    const { editor } = mockEditor({ empty: false, selectedText: "Docs", runResult: false });
    expect(applyLink(editor, "https://example.com", "Docs")).toBe("failed");
  });
});

/**
 * A bare filename with an interior space must survive normalization.
 *
 * `parserView` strips every `\x00-\x20`, so a FILE-LIKE branch returning that
 * view turned `normalizeUrl('my notes.md')` into `'mynotes.md'` — and through
 * `safeHrefOrNull` that corrupted path is what got stored. The two halves were
 * fenced separately, so only the conjunction was untested. See
 * docs/details/editor-urls-and-content.md §Which view a branch TESTS with.
 */
describe("a spaced filename is left verbatim, not space-stripped", () => {
  it("keeps the interior space in normalizeUrl", () => {
    expect(normalizeUrl("my notes.md")).toBe("my notes.md");
    expect(normalizeUrl("report final.pdf")).toBe("report final.pdf");
    expect(normalizeUrl("a b.json")).toBe("a b.json");
  });

  it("keeps it through safeHrefOrNull, which is what gets stored", () => {
    // The half with the consequence: this is the value a pasted or imported
    // link is written as.
    expect(safeHrefOrNull("my notes.md")).toBe("my notes.md");
  });

  it("still refuses an unsafe spaced value", () => {
    // Non-vacuity for the fix: returning `value` must not open the door the
    // stripped `view` was closed against. A space cannot START a scheme, so
    // these were already relative before and stay relative.
    expect(isSafeHref("my notes.md")).toBe(true);
    expect(normalizeUrl("java\tscript:alert(1) notes.md")).not.toMatch(/^javascript:/i);
  });

  it("the unspaced filename and the relative path are unchanged", () => {
    // Two neighbouring cases that must not move, so the change is shown to be
    // narrow.
    expect(normalizeUrl("notes.md")).toBe("notes.md");
    expect(normalizeUrl("my notes/page")).toBe("my notes/page");
    // The THIRD case is the defect this repair is about: the bare-domain
    // branch rewrote the VIEW, and the view has every space removed, so
    // `example.com/a b` became `https://example.com/ab` — a link to a
    // different resource, stored without an error anywhere. The branch
    // rewrites the STORED value now, so the path the user typed is the
    // path they get (the browser percent-encodes the space on click).
    expect(normalizeUrl("example.com/a b")).toBe("https://example.com/a b");
  });
});

/**
 * An ABSOLUTE url keeps its interior spaces too.
 *
 * The file-like branch had this repaired first (see the describe above) and
 * the other branches did not, so the two answers disagreed: a spaced FILENAME
 * survived and a spaced ABSOLUTE url did not. The absolute case is the one
 * with the consequence — `https://example.com/my doc.pdf` became
 * `https://example.com/mydoc.pdf`, a link to a different resource, stored
 * without an error anywhere.
 */
describe("a spaced absolute url keeps its spaces", () => {
  it("keeps the interior space in normalizeUrl", () => {
    expect(normalizeUrl("https://example.com/my doc.pdf")).toBe("https://example.com/my doc.pdf");
    expect(normalizeUrl("https://example.com/a?x=1 2")).toBe("https://example.com/a?x=1 2");
  });

  it("keeps it through safeHrefOrNull, which is what gets stored", () => {
    expect(safeHrefOrNull("https://example.com/my doc.pdf")).toBe("https://example.com/my doc.pdf");
  });

  it("still refuses an obfuscated scheme, and does not resolve it", () => {
    // Non-vacuity for the fix: stripping the ignored code points must not
    // turn a hidden scheme into a plain one. The shape is UNKNOWN here, so
    // the raw value comes back — and the gate still rejects it.
    expect(normalizeUrl("java\tscript:alert(1)")).toBe("java\tscript:alert(1)");
    expect(isSafeHref(normalizeUrl("java\tscript:alert(1)"))).toBe(false);
  });
});

/**
 * The two bracketed markdown positions are ONE escaper, and the alias is the
 * thing that says so.
 *
 * `markdownAlt` (image alt) and `markdownLinkText` (link text) are the same
 * function under two names — two copies of an answer are two answers, and the
 * drift lands in the half with the security consequence (the link-text copy is
 * what stops a code-marked label from re-parsing as a link). Both names are kept
 * so each call site reads as the position it writes to.
 */
describe("markdownDestination and character references", () => {
  /** What an HTML parser reads from the `href` of a reader that copies it unescaped. */
  const asHref = (destination: string) => {
    const box = document.createElement("div");
    box.innerHTML = `<a href="${destination.slice(1, -1)}">x</a>`;
    return box.querySelector("a")!.getAttribute("href")!;
  };

  it.each([
    "javascript&colon;alert%281%29",
    "&#106;avascript:alert%281%29",
    "&#x6A;avascript:alert%281%29",
    "javascript&#58alert%281%29",
    "java&Tab;script&colon;alert%281%29",
    "/&sol;evil.example/a",
  ])("leaves nothing to decode in %s", (href) => {
    expect(isSafeHref(href)).toBe(true);
    const destination = markdownDestination(href);
    expect(destination).not.toMatch(/&(?:#\d|#x[\da-f]|[a-z][a-z\d]*;)/i);
    expect(asHref(destination)).not.toMatch(/^(?:javascript:|\/\/)/i);
  });

  it.each([
    "https://example.com/?a=1&copy;=2",
    "mailto:a@example.com?subject=a&amp;b",
    "/search?a=1&b=2",
    "/a&b",
  ])("keeps %s", (href) => {
    expect(markdownDestination(href)).toBe(`<${href}>`);
  });
});

describe("markdownAlt and markdownLinkText are one escaper under two names", () => {
  it("are the same function, not two copies", () => {
    expect(markdownLinkText).toBe(markdownAlt);
    // …and the source has no second body to drift: ONE `escapeMarkdownBracketed`
    // definition, and no exported wrapper spelling its own chain of replaces.
    const src = readSource(join(import.meta.dirname, "link-url.ts"));
    expect([...src.matchAll(/function escapeMarkdownBracketed/g)]).toHaveLength(1);
  });

  it("escape the bracketed positions identically", () => {
    // The cases the escaping exists for, in both names: a `]` that would close
    // the position, a `[` that would open a label, a backslash that would
    // escape the escape, and a line end that several markdown readers treat as
    // a break.
    for (const raw of ["a]b", "a[b", "a\\]b", "](javascript:alert(1))", "a\nb", "a\r\nb", ""]) {
      expect(markdownLinkText(raw), raw).toBe(markdownAlt(raw));
    }
    expect(markdownAlt("a]b")).toBe("a\\]b");
    expect(markdownAlt("a[b")).toBe("a\\[b");
    expect(markdownAlt("a\\b")).toBe("a\\\\b");
    // Interior spaces survive; only the LINE-END set collapses.
    expect(markdownAlt("a b")).toBe("a b");
    expect(markdownAlt("a\nb")).toBe("a b");
  });
});

/**
 * An `<img>` may not carry a same-page anchor.
 *
 * `<img src="#x">` resolves against the document URL exactly as `<img src="">`
 * does, so the browser fetches the current page and tries to decode it as an
 * image. The LINK gate keeps the `#`, so the pair pins the split rather than one
 * side of it. See docs/details/editor-urls-and-content.md §Three href gates.
 */
describe("isFetchableImageUrl", () => {
  it("accepts the relative shapes that resolve same-origin", () => {
    for (const src of [
      "/uploads/a.png",
      "./icon.png",
      "../icon.png",
      "https://cdn/x.png",
      "http://cdn/x.png",
    ]) {
      expect(isFetchableImageUrl(src), src).toBe(true);
    }
  });

  it("rejects a same-page anchor", () => {
    expect(isFetchableImageUrl("#x")).toBe(false);
    expect(isFetchableImageUrl("#")).toBe(false);
    // …after the parser view, so the padded and control-character spellings the
    // rest of this module works on are covered too.
    expect(isFetchableImageUrl("  #x  ")).toBe(false);
    expect(isFetchableImageUrl("#\tjavascript:alert(1)")).toBe(false);
  });

  it("still rejects the shapes the link gate also rejects", () => {
    for (const src of ["javascript:alert(1)", "//evil.example/x", "data:image/png;base64,AA"]) {
      expect(isFetchableImageUrl(src), src).toBe(false);
    }
    expect(isFetchableImageUrl("")).toBe(false);
    expect(isFetchableImageUrl(null)).toBe(false);
  });

  it("leaves the LINK gate with its anchor allowance", () => {
    // The negative half, and the reason this is a separate predicate rather than
    // a tightening of the shared prefix list: `#id` is correct for a jump link.
    expect(isSafeHref("#section")).toBe(true);
  });
});

/**
 * The STORE gate must never be narrower than the RENDER gate.
 *
 * `isSafeHref` decides what may be persisted; `@tiptap/extension-link`'s
 * `UNICODE_WHITESPACE_PATTERN` decides what reaches the attribute at render.
 * The concrete gap was U+200B: `javascript\u200B:alert(1)` fails this module's
 * scheme test, so it read as a relative path and was ACCEPTED, while
 * `SafeLink.isAllowedUri` rejected the identical string. See
 * docs/details/editor-urls-and-content.md §Three href gates.
 */
describe("every code point tiptap strips is stripped here too", () => {
  // Read from the installed package rather than transcribed, so a tiptap bump that
  // widens the set is caught by this test instead of by a reader. Both build
  // outputs are tried because the class is INTERNAL — it cannot be imported, only
  // read — and only one of the two carries the named declaration verbatim. The
  // search starts at the resolved entry (already inside `dist/`, because the
  // package's `exports` map rejects a deeper subpath specifier).
  const distDir = dirname(require.resolve("@tiptap/extension-link"));
  const tiptapClass = ["index.js", "index.cjs"]
    .map((file) => {
      const path = join(distDir, file);
      if (!existsSync(path)) return undefined;
      const source = readSource(path) as string;
      return /UNICODE_WHITESPACE_PATTERN\s*=\s*("|')(\[[^\]]*\])\1/.exec(source)?.[2];
    })
    .find(Boolean);
  expect(tiptapClass, "tiptap still declares its whitespace class").toBeTruthy();

  /** What a browser reading `href` would see after tiptap's own stripping. */
  const tiptapView = (raw: string): string => raw.replace(new RegExp(tiptapClass!, "g"), "");

  // Cases tiptap's OWN class strips, so its render gate resolves them to a live
  // scheme. Both gates must refuse.
  const OBFUSCATED_SCHEMES = [
    "javascript\u200B:alert(1)", // ZWSP
    "java\u200Bscript:alert(1)", // interior ZWSP — the reported gap
    "java\u000Bscript:alert(1)", // LINE TAB
    "java\u180Escript:alert(1)", // MONGOLIAN VOWEL SEPARATOR
    "java\u00A0script:alert(1)", // NBSP
    "java\u3000script:alert(1)", // IDEOGRAPHIC SPACE
    "\u200Bjavascript:alert(1)", // leading ZWSP
    "java\u2028script:alert(1)", // LINE SEPARATOR
  ];

  // Cases this module strips and tiptap does NOT. The store gate is STRICTER
  // here, which is the safe direction and the reason the class is a superset —
  // but the two gates legitimately disagree, so the invariant below is
  // one-directional.
  const EXTRA_STRIPPED = ["java\uFEFFscript:alert(1)", "java\u202Fscript:alert(1)"];

  for (const raw of OBFUSCATED_SCHEMES) {
    it(`refuses ${JSON.stringify(raw).slice(1, -1)}`, () => {
      // Non-vacuity on the premise: tiptap's strip really does turn this into
      // an executable scheme. Without that the test would pass on a gate that
      // strips nothing at all.
      expect(tiptapView(raw)).toMatch(/^javascript:/i);
      expect(isSafeHref(raw), "store gate refuses what the render gate resolves").toBe(false);
      expect(safeHrefOrNull(raw), "and nothing gets persisted").toBe(null);
    });
  }

  for (const raw of EXTRA_STRIPPED) {
    it(`refuses ${JSON.stringify(raw).slice(1, -1)}, which the render gate still allows`, () => {
      // Stated rather than asserted as agreement: tiptap keeps the code point,
      // so its `isAllowedUri` accepts the string as scheme-less. The
      // disagreement is deliberate and in the safe direction, so this test's
      // job is to keep it deliberate.
      expect(tiptapView(raw)).not.toMatch(/^javascript:/i);
      expect(isSafeHref(raw)).toBe(false);
      expect(safeHrefOrNull(raw)).toBe(null);
    });
  }

  it("agrees with the RENDER gate on every shape both can be asked about", () => {
    // Two independent implementations of one policy: this module decides what is
    // STORED, `isAllowedUri` decides what is RENDERED. Where both can be asked
    // the same question they must answer alike — so the table is deliberately
    // wider than the scheme cases.
    const probe = (url: string) => !!isAllowedUri(url, []);
    for (const raw of [
      ...OBFUSCATED_SCHEMES,
      "https://example.com",
      "/rel",
      "notes.md",
      "//host/x",
      "#anchor",
      "mailto:a@b.c",
    ]) {
      expect(isSafeHref(raw), `disagreement on ${JSON.stringify(raw)}`).toBe(probe(raw));
    }
  });

  it("leaves the legitimate shapes the widened class could have caught", () => {
    // The widened class is a superset; non-vacuity in the other direction. A
    // space, a non-breaking space in prose and a normal URL must all survive.
    expect(normalizeUrl("my notes.md")).toBe("my notes.md");
    expect(isSafeHref("https://example.com/a b")).toBe(true);
    expect(normalizeUrl("https://example.com/x?y=1#z")).toBe("https://example.com/x?y=1#z");
    // A path that legitimately contains a U+00A0 between segments is unusual but
    // legal; the gate must not reject the SCHEME-LESS form on that account.
    expect(isSafeHref("/docs/a\u00A0b")).toBe(true);
  });
});
