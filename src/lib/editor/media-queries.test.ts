/**
 * The media-query blocks of the stylesheets, as textual fences, since jsdom evaluates no media
 * queries. See docs/details/editor-testing.md and docs/details/editor-styling-motion.md § "Media queries
 * are fenced textually".
 *
 * - `forced-colors`: swatches, cells, find decorations, tooltip, panels. - `@media print`: all
 * editor chrome is hidden. - `(pointer: coarse)`: larger touch targets. - `(max-width: 720px)` in
 * `editor-chrome.css`: the toolbar wraps, and every selector stays under `.tiptap-wrap`, because
 * other surfaces use `.ed-sep` too.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { blankSourceComments, moduleSources, stripMediaBlocks } from "./testing/fence-blank";
import { readSource } from "./testing/read-source";

const EDITOR_DIR = resolve(process.cwd(), "src/lib/editor");
const CHROME = readSource(`${EDITOR_DIR}/editor-chrome.css`);
const PROSE = readSource(`${EDITOR_DIR}/editor-prose.css`);
const TOKENS = readSource(`${EDITOR_DIR}/tokens.css`);

/**
 * Every stylesheet a media query can live in, derived from the directory. The order is the
 * cascade's, because `mediaBlock` takes the first match.
 */
const STYLESHEETS: Record<string, string> = (() => {
  const out: Record<string, string> = {};
  for (const name of readdirSync(EDITOR_DIR)
    .filter((f) => f.endsWith(".css"))
    .sort()) {
    out[name] = readSource(`${EDITOR_DIR}/${name}`);
  }
  return out;
})();

/** The floating module's parts, in the order `editor-floating.css` imports them. */
const FLOATING_PARTS = [
  "editor-floating-panels.css",
  "editor-floating-bubble.css",
  "editor-floating-tables.css",
  "editor-floating-chrome.css",
  "editor-floating-overrides.css",
];

/**
 * The floating stylesheet as the pipeline emits it, its `@import`s inlined, so the fences read the
 * cascade.
 */
const FLOATING = (() => {
  const barrel = STYLESHEETS["editor-floating.css"] ?? "";
  return barrel.replace(
    /@import\s+'\.\/(editor-floating-[a-z-]+\.css)';/g,
    (_m, name: string) => STYLESHEETS[name] ?? "",
  );
})();

/**
 * The body of the first `@media <query>` block, brace-matched, looked for in all stylesheets unless
 * `source` names one.
 */
function mediaBlock(query: string, source?: string): string {
  const haystacks = source ? [source] : Object.values(STYLESHEETS);
  for (const haystack of haystacks) {
    const start = haystack.indexOf(`@media ${query}`);
    if (start === -1) continue;
    let depth = 0;
    for (let i = haystack.indexOf("{", start); i < haystack.length; i++) {
      if (haystack[i] === "{") depth++;
      else if (haystack[i] === "}" && --depth === 0) return haystack.slice(start, i + 1);
    }
  }
  return "";
}

/**
 * The body of the first `@supports` block. Comments are blanked first, because `tokens.css` quotes
 * both conditions in prose.
 */
function supportsBlockAt(src: string, query: string): string {
  const blanked = blankComments(src);
  const at = blanked.indexOf(query);
  if (at < 0) return "";
  let depth = 0;
  for (let i = blanked.indexOf("{", at); i < blanked.length; i++) {
    if (blanked[i] === "{") depth++;
    else if (blanked[i] === "}" && --depth === 0) return src.slice(src.indexOf("{", at) + 1, i);
  }
  return "";
}

/** The height block, added with `--ed-vh` for the `vh`/`dvh` axis. */
function heightSupportsBlock(src: string): string {
  return supportsBlockAt(src, "@supports (height: 1dvh)");
}

/**
 * Comments blanked, length and lines kept. Brace-matched, because a string containing `/*` would
 * truncate a lazy regex.
 */
function blankComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, (whole) => whole.replace(/[^\n]/g, " "));
}

/** Every component `<style>` block, derived from the directory. */
function componentStyleBlocks(): [string, string][] {
  const out: [string, string][] = [];
  for (const entry of readdirSync(EDITOR_DIR, { withFileTypes: true })) {
    const files = entry.isDirectory()
      ? readdirSync(resolve(EDITOR_DIR, entry.name)).filter((f) => f.endsWith(".svelte"))
      : entry.name.endsWith(".svelte")
        ? [entry.name]
        : [];
    for (const file of files) {
      const source = readSource(resolve(EDITOR_DIR, entry.isDirectory() ? entry.name : "", file));
      for (const m of source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) {
        out.push([entry.isDirectory() ? `${entry.name}/${file}` : file, m[1]!]);
      }
    }
  }
  return out;
}

/** Escape a string for literal use inside a RegExp. */
function escapeRe(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

/**
 * Blank the FALLBACK ARGUMENT of every `var(…)`, preserving length and line
 * count, so a scan for a hand-written expression cannot match the defensive
 * copy a use site is entitled to carry beside its token.
 *
 * Brace-matched on the parenthesis, because the fallback value this has to
 * survive is itself `calc(100vw - (var(--ed-viewport-margin, 8px) * 2))` — a
 * lazy `[^)]*` would stop at the inner `)` of that nested `var()`.
 */
function withoutVarFallbacks(src: string): string {
  const out = src.split("");
  for (let i = 0; i < src.length; i++) {
    if (!src.startsWith("var(", i)) continue;
    let depth = 0;
    let comma = -1;
    let end = -1;
    for (let j = i + 3; j < src.length; j++) {
      if (src[j] === "(") depth++;
      else if (src[j] === ")") {
        if (--depth === 0) {
          end = j;
          break;
        }
      } else if (src[j] === "," && depth === 1 && comma === -1) comma = j;
    }
    if (comma === -1 || end === -1) continue;
    for (let k = comma + 1; k < end; k++) if (src[k] !== "\n") out[k] = " ";
    i = end;
  }
  return out.join("");
}

describe("the fence reads every stylesheet, not one", () => {
  // A stylesheet added or dropped must fail here, or the fence would read less than it claims. See
  // docs/details/editor-fences.md § "The obligation on every fence".
  it("names every stylesheet in the module", () => {
    // The set is derived, so it is checked to be non-empty and to hold the floating parts.
    expect(Object.keys(STYLESHEETS).length).toBeGreaterThan(0);
    for (const part of FLOATING_PARTS) {
      expect(STYLESHEETS[part], `${part} is in the read set`).toBeDefined();
    }
    for (const [name, source] of Object.entries(STYLESHEETS)) {
      expect(source.length, `${name} was not read`).toBeGreaterThan(0);
      // Each entry holds the file it names.
      expect(source, `${name} is the file it names`).toBe(readSource(resolve(EDITOR_DIR, name)));
    }
    // And the entries are distinct.
    expect(new Set(Object.values(STYLESHEETS)).size, "the map holds one source per file").toBe(
      Object.keys(STYLESHEETS).length,
    );
  });

  it("finds every media query in every one of them", () => {
    // A block that moved between files is reported. Comments are blanked, since one quotes `@media
    // print`.
    const blank = (source: string) =>
      source
        .replace(/\/\*[\s\S]*?\*\//g, (b) => " ".repeat(b.length))
        .replace(/^[ \t]*\/\/.*$/gm, (l) => " ".repeat(l.length));
    const seen: string[] = [];
    for (const [name, source] of Object.entries(STYLESHEETS)) {
      for (const m of blank(source).matchAll(/@media\s+([^{]+)\{/g)) {
        seen.push(`${name}: ${m[1]!.trim()}`);
      }
    }
    // A new media query is a legitimate failure: add it here, and add the
    // rule it is for, or delete the query.
    expect(seen.sort()).toEqual([
      "editor-chrome.css: (max-width: 720px)",
      "editor-floating-overrides.css: (forced-colors: active)",
      "editor-floating-overrides.css: (max-width: 380px)",
      "editor-floating-overrides.css: (pointer: coarse)",
      "editor-floating-overrides.css: (pointer: coarse)",
      "editor-floating-overrides.css: print",
      "tokens.css: (prefers-reduced-motion: reduce)",
    ]);
  });
});

describe("the toolbar wrap in editor-chrome.css", () => {
  const block = mediaBlock("(max-width: 720px)", CHROME);

  it("exists, and is scoped to the toolbar", () => {
    // The scope matters: `ContextBubble`, `TableHandles` and `FindPanel` render separators too, and
    // none of them wraps.
    expect(block).not.toBe("");
    expect(block).toContain(".tiptap-wrap .ed-tb");
    // Every selector carries the scope, so a second unscoped rule is caught. See
    // docs/details/editor-fences.md § "A substring test is not a selector test".
    const selectors = block
      .replace(/\{[^{}]*\}/g, "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    for (const selector of selectors) {
      if (!selector.startsWith(".")) continue;
      expect(selector.startsWith(".tiptap-wrap "), `${selector} is unscoped`).toBe(true);
    }
  });
});

/**
 * `.ed-tb` is the only sticky row, so it starts where the host's chrome ends: the header token, not
 * a literal. See docs/details/editor-styling-chrome.md § "The sticky row".
 */
describe("the sticky chrome row starts below the host chrome", () => {
  function stickyTop(selector: string): string | null {
    const css = readSource(resolve(process.cwd(), "src/lib/editor/editor-chrome.css"));
    const rule = new RegExp(`\\.${selector}\\s*\\{([^}]*)\\}`).exec(css);
    if (!rule) return null;
    return /\btop:\s*([^;]+);/.exec(rule[1]!)?.[1]!.trim() ?? null;
  }

  it("reads --ed-header-h rather than a bare 0", () => {
    const toolbar = stickyTop("ed-tb");
    expect(toolbar).not.toBeNull();
    // The `0px` FALLBACK is only the portable default: `--ed-header-h` is set
    // by `Editor.svelte` from its `headerHeight` prop. Asserting the token is
    // present is asserting the host still owns the number.
    expect(toolbar).toMatch(/var\(--ed-header-h,\s*0px\)/);
  });

  it("is the ONLY row stuck to the top, so the pair invariant cannot rot back in", () => {
    // A second sticky surface is a legitimate addition — but it inherits this
    // obligation. Naming the count makes the next one a deliberate edit.
    const css = readSource(resolve(process.cwd(), "src/lib/editor/editor-chrome.css"));
    const sticky = [...css.matchAll(/\.([\w-]+)\s*\{[^}]*position:\s*sticky/g)].map((m) => m[1]);
    // `.ed-tabhint` sticks to the BOTTOM, where the host's header is not.
    expect([...new Set(sticky)].sort()).toEqual(["ed-tabhint", "ed-tb"]);
    expect(stickyTop("ed-tabhint")).toBeNull();
  });
});

describe("forced-colors", () => {
  const block = mediaBlock("(forced-colors: active)");

  it("exists at all", () => {
    expect(block).not.toBe("");
  });

  it("opts the swatch out and gives it a border, because a shadow is not painted", () => {
    // forced-colors forces backgrounds to Canvas and paints no `box-shadow`, so the swatch opts out
    // and draws its ring as a border.
    expect(block).toMatch(/forced-color-adjust:\s*none/);
    expect(block).toMatch(/border/);
  });

  it("re-declares forced-color-adjust on the tooltip kbd chip", () => {
    // `forced-color-adjust` inherits, so the chip needs its own `auto`.
    expect(block).toMatch(/kbd[\s\S]*?forced-color-adjust:\s*auto/);
  });

  it("gives hover a visible outline, not only a background+color pair", () => {
    // Hover is background and color, both forced, so a shared outline carries it.
    expect(block).toMatch(/hover[\s\S]*?outline/);
  });

  it("covers the swatches, the grid cells, the find decorations, the tooltip and the panels", () => {
    for (const selector of [
      "button.ed-sw",
      "button.ed-tcell",
      "find-and-replace-result",
      ".ed-tip",
      ".ed-panel",
      ".ed-bubble",
      ".ed-tbb.is-on",
      ".tbl-preview",
    ]) {
      expect(block, selector).toContain(selector);
    }
  });

  it("covers the slash popup, the one portalled family that had nothing", () => {
    // The slash popup's own forced-colors rules, in its own scoped sheet: a Svelte-scoped rule has
    // one more class, so the module block's rule would lose to it.
    const popup = componentStyleBlocks().find(
      ([label]) => label === "components/SlashCommandList.svelte",
    );
    expect(popup, "the slash popup scoped sheet is in the read set").toBeDefined();
    const popupHcm = mediaBlock("(forced-colors: active)", popup![1]);
    expect(popupHcm, "the popup carries a forced-colors arm").not.toBe("");
    for (const selector of [
      ".sc-pop",
      ".sc-item:hover",
      ".sc-item:focus-visible",
      ".sc-item.is-on",
    ]) {
      expect(popupHcm, selector).toContain(selector);
    }
    // And the module block must not carry them. Comments are blanked, since its comment names the
    // popup.
    const moduleCode = blankComments(block);
    for (const selector of [
      ".sc-pop",
      ".sc-item:hover",
      ".sc-item:focus-visible",
      ".sc-item.is-on",
    ]) {
      expect(moduleCode, selector).not.toContain(selector);
    }
  });

  it("gives every SCOPED focus rule a forced-colors arm in its own sheet", () => {
    // Derived from the construct: the module's forced-colors block is unscoped and so can never
    // outrank a scoped rule. Every top-level `:focus-visible` rule of a component sheet needs a
    // forced-colors counterpart in the SAME sheet.
    for (const [label, raw] of componentStyleBlocks()) {
      const top = stripMediaBlocks(blankComments(raw));
      const focusClasses = new Set<string>();
      for (const rule of top.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        for (const selector of rule[1]!.split(",").map((s) => s.trim().replace(/\s+/g, " "))) {
          if (!selector.includes(":focus-visible")) continue;
          for (const m of selector.matchAll(/\.([\w-]+)/g)) focusClasses.add(m[1]!);
        }
      }
      if (!focusClasses.size) continue;
      const arm = mediaBlock("(forced-colors: active)", raw);
      for (const cls of focusClasses) {
        expect(arm, `${label}: .${cls}:focus-visible has no forced-colors arm`).toContain(
          `.${cls}:focus-visible`,
        );
      }
    }
  });

  it("carries a focus-visible rule, which the block comment claims and the block did not have", () => {
    expect(block).toMatch(/:focus-visible/);
  });

  it("covers every ON-state toggle the stylesheets paint, not a hand-listed subset", () => {
    // Derived from the stylesheets, not the markup (a class held in a constant, such as
    // `GHOST_BTN`, escapes the markup route): an `.is-on` rule that paints a forced property needs
    // a forced-colors counterpart.
    const baseCss = [FLOATING, CHROME, PROSE].map(stripMediaBlocks).join("\n");
    const painted = new Set<string>();
    for (const m of baseCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const [, selector, body] = m;
      if (!/\.is-on/.test(selector!)) continue;
      // A forced property. `background-color` and `color` are the two the
      // block's own comments name; `background` covers the shorthand.
      if (!/(^|[\s;])(background|background-color|color)\s*:/.test(body!)) continue;
      for (const c of selector!.matchAll(/\.([a-z0-9-]+)\.is-on/g)) painted.add(c[1]!);
    }
    expect(painted.size, "the derivation found painted ON-state rules").toBeGreaterThan(0);
    // With a boundary, so that a renamed rule does not satisfy the check.
    const missing = [...painted].filter(
      (token) => !new RegExp(`\\.${token}\\.is-on(?![a-z0-9-])`).test(block),
    );
    expect(missing, "every ON-state rule that paints a forced property").toEqual([]);
  });

  it("never marks an ON state with an outline, which is the focus ring", () => {
    const rules = [...block.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)];
    for (const selector of [".ed-tbb.is-on", "button.ed-sw.is-on"]) {
      const own = rules.filter((rule) => rule[1]!.includes(selector));
      expect(own, selector).toHaveLength(1);
      expect(own[0]![2], selector).not.toMatch(/outline/);
      expect(own[0]![2], selector).toMatch(/Highlight/);
    }
  });

  it("covers the destructive actions, whose only signal is a forced colour", () => {
    // `color` is forced, so destructive controls need their own rule to stay distinguishable.
    expect(block).toContain("ed-danger");
  });

  it("never uses Mark, a background colour, for text", () => {
    // `color: Mark` paints the highlighter colour on the page: yellow on white in a light
    // high-contrast theme. `Mark` goes behind, with `MarkText` on it.
    const rules = block.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(rules).not.toMatch(/(?<![\w-])color:\s*Mark;/);
    const marked = rules.match(/background:\s*Mark;\s*color:\s*MarkText;/g);
    expect(marked, "the destructive controls and the error text").toHaveLength(2);
    // The message only: on the whole row the opt-out would reach its buttons and bar.
    expect(rules).toContain(".ed-imgstatus:not(.is-ok) > .ed-grow");
  });

  it("covers the ANCHOR focus ring, which the light-mode ring covers and this did not", () => {
    // Anchors get the `Highlight` focus ring too.
    expect(block).toMatch(/\.tiptap-wrap a:focus-visible/);
  });

  it("reaches the TipWrap PROXY, which is what a DISABLED control exposes", () => {
    // The disabled proxy is a `span[role=button]`, which no element selector matches, so the block
    // names it for the `Highlight` ring. It is the focus ring of every disabled control. Comments
    // blanked.
    expect(block.replace(/\/\*[\s\S]*?\*\//g, "")).toContain(".ed-tbc[tabindex='0']:focus-visible");
  });

  it("leaves the upload bar to the kit's Progress, which paints its fill under forced colors", () => {
    // forced-colors paints a bar's fill like its track, and the bar is the upload's only progress.
    // It is the kit's, so the kit's rule is read.
    const row = readSource(`${EDITOR_DIR}/components/ImageStatusRow.svelte`);
    expect(row).toContain("<Progress");
    const kit = readFileSync(
      resolve(process.cwd(), "node_modules/@ja/ui/dist/components/ui/Progress.svelte"),
      "utf8",
    );
    const forced = mediaBlock("(forced-colors: active)", kit);
    expect(forced).toMatch(/\.ui-progress-bar\s*\{[^}]*forced-color-adjust:\s*none/);
    expect(forced).toMatch(/\.ui-progress-bar\s*\{[^}]*background-color:\s*Highlight/);
  });

  it("ties .tbl-preview to the DARK rules specificity, or loses the outline in dark HCM", () => {
    // The dark rule of the band preview outranks this block's selector, so the block repeats the
    // dark subjects: the OS setting and `.dark` are independent. Comments are blanked, because the
    // rule's comment quotes the selector. See docs/details/editor-fences.md § "A fence's READER is
    // a fence".
    const code = block.replace(/\/\*[\s\S]*?\*\//g, "");
    const previewRule =
      /\[data-theme='dark'\]\s*\.tiptap-wrap\s*\.tbl-preview[\s\S]*?outline:\s*2px solid Highlight/.test(
        code,
      );
    expect(previewRule, "the dark-scoped twin exists inside forced-colors").toBe(true);
  });

  it("covers the band preview in LIGHT mode too, not only under a dark theme", () => {
    // And the light subject stays in the rule too. Comments blanked for the same reason.
    const code = block.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(
      /\.tiptap-wrap\s+\.tbl-preview\s*,\s*\[data-theme='dark'\]/.test(code),
      "the plain light subject leads the forced-colors .tbl-preview rule",
    ).toBe(true);
  });
});

describe("print", () => {
  const block = mediaBlock("print");

  /**
   * The selectors of the print `display: none !important` rule. Read from the CSS and compared with
   * set EQUALITY, so that neither side can omit a selector unnoticed.
   */
  function hiddenSelectors(): string[] {
    // Comments first: one may contain a brace.
    const list = block.replace(/\/\*[\s\S]*?\*\//g, "");
    // `mediaBlock` returns the whole `@media print { … }`, so the selector
    // list is what sits between the query's own brace and the rule's.
    const open = list.indexOf("{");
    return list
      .slice(open + 1, list.indexOf("{", open + 1))
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .sort();
  }

  it("exists and hides the chrome with display: none", () => {
    expect(block).toMatch(/display:\s*none\s*!important/);
  });

  it("hides every floating surface and control, not just some", () => {
    // Only the document prints, so the list is compared for EQUALITY with the selectors of the
    // rule: containment could not see a selector missing from both. The portalled families
    // (`.sc-pop`, `.sc-portal`) are outside `.tiptap-wrap`, and `.ed-loadfail` is a reload prompt.
    const expected = [
      ".ed-tb",
      ".tbl-handle",
      ".tbl-preview",
      ".ed-bubble",
      // `.tbl-bubble` is not listed: it always carries `.ed-bubble`, which is.
      ".ed-panel",
      ".ed-tip",
      ".sc-pop",
      ".sc-pop-wrap",
      ".sc-portal",
      // Nor `.code-lang-menu`: it carries `.ed-panel`, which is.
      ".code-lang-btn",
      ".ed-imgstatus",
      ".ed-loadfail",
      ".ed-skel",
      // A view affordance that would print over every long document.
      ".ed-scrollmore",
      // Keyboard help, which paper has no use for.
      ".ed-tabhint",
    ].sort();
    expect(hiddenSelectors()).toEqual(expected);
  });

  it("hides nothing the module does not define a class for", () => {
    // The other half of the equality: every listed selector matches something.
    for (const selector of hiddenSelectors()) {
      expect(selector.startsWith("."), `${selector} is not a class selector`).toBe(true);
      const bare = selector.slice(1);
      expect(
        [CHROME, PROSE, FLOATING, TOKENS].some((sheet) =>
          new RegExp(`\\.${bare.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&")}\\b`).test(sheet),
        ),
        `${selector} is in the print list but no stylesheet defines it`,
      ).toBe(true);
    }
  });
});

describe("coarse pointer", () => {
  // WCAG 2.5.8. Two blocks, since the portalled code-language menu cannot be reached wrap-scoped.
  const all = [...FLOATING.matchAll(/@media \(pointer: coarse\) \{/g)].map((m) =>
    braceBody(m.index),
  );

  it("enlarges the swatch, cell and handle targets", () => {
    // The split is one of scope, so the count is pinned.
    expect(all.length).toBe(2);
    const wrapScoped = all[0];
    expect(wrapScoped).not.toBe("");
    for (const selector of ["button.ed-tcell", "button.ed-sw", ".tbl-handle"]) {
      expect(wrapScoped, selector).toContain(selector);
    }
    // A real enlargement: a rule reading the base token changes nothing under `pointer: coarse`. So
    // the touch TOKEN is asserted. `--ed-target` covers the icon boxes, and the control boxes take
    // `--ed-ctl-panel`.
    expect(wrapScoped).toMatch(/var\(--ed-target-touch\)/);
    expect(wrapScoped).not.toMatch(/var\(--ed-target\)/);
    const declared = (name: string) =>
      TOKENS.match(new RegExp(`${name}:\\s*([0-9.]+rem)`))?.[1] ?? "";
    expect(declared("--ed-target-touch")).not.toBe("");
    expect(declared("--ed-target-touch")).not.toBe(declared("--ed-target"));
    expect(wrapScoped).toMatch(/min-height:\s*var\(--ed-ctl-panel\)/);
    // …and the panel pitch must be a DIFFERENT value from the icon target, or
    // the token is the restatement this fence exists to catch wearing a name.
    expect(declared("--ed-ctl-panel")).not.toBe("");
    expect(declared("--ed-ctl-panel")).not.toBe(declared("--ed-target-touch"));
  });

  it("covers the sub-24px chrome, including the two that were missing", () => {
    // `.ed-clear` and `.ed-form-open` grow too; the latter is an `<a>`, so it is listed bare.
    const wrapScoped = all[0];
    for (const selector of ["ed-tbb", "ed-cmb", "ed-clear", ".ed-form-open"]) {
      expect(wrapScoped, selector).toContain(selector);
    }
  });

  it("keeps the code-language picker visible (no hover on touch)", () => {
    expect(all[0]).toMatch(/code-lang-btn[\s\S]*?opacity:\s*1/);
  });

  it("also sizes the body-portalled language options", () => {
    expect(all[1]).toContain(".code-lang-opt");
  });
});

function braceBody(start: number): string {
  let depth = 0;
  for (let i = FLOATING.indexOf("{", start); i < FLOATING.length; i++) {
    if (FLOATING[i] === "{") depth++;
    else if (FLOATING[i] === "}" && --depth === 0) return FLOATING.slice(start, i + 1);
  }
  return "";
}

/** Brace-matched, because the block nests a second selector list. */
function supportsBlock(src: string): string {
  return supportsBlockAt(src, "@supports (width: 1dvw)");
}

describe("no stylesheet sets a property an inline style already owns", () => {
  // THE MUTATION: restoring `.tiptap-wrap .tiptap [data-ed-highlight] { color: … }` in
  // `editor-prose.css`. `extensions.ts` sets `color` inline on highlights, so such a rule is dead.
  // A stylesheet cannot show a dead rule, so the invariant is read instead: what the extension sets
  // inline, no stylesheet declares. `[data-ed-color]` is not such a case, since it is only a custom
  // property inline. Comments blanked first.
  const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
  const printAt = PROSE.indexOf("@media print");
  const screen = stripComments(printAt < 0 ? PROSE : PROSE.slice(0, printAt));

  it("no plain (non-print) rule sets `color` on [data-ed-highlight]", () => {
    // PRINT is excluded on purpose: `@media print` overriding the inline ink
    // with `!important` is the one place it IS correct, because the whole point
    // is to put paper ink under a screen-oriented highlight.
    for (const m of screen.matchAll(/[^}]*\[data-ed-highlight\][^}]*\}/g)) {
      expect(
        m[0],
        "[data-ed-highlight]: extensions.ts sets `color` INLINE on the node, so a stylesheet rule cannot reach it",
      ).not.toMatch(/(^|[;{\s])color\s*:/);
    }
    // `editor-prose.css` has no print block, so the selector appears there not at all.
    expect(stripComments(PROSE), "editor-prose.css styles it nowhere").not.toContain(
      "[data-ed-highlight]",
    );
    // The one legitimate home is the print override, which needs `!important` to beat an inline
    // style.
    const floatingPrint = stripComments(FLOATING.slice(FLOATING.indexOf("@media print")));
    expect(floatingPrint, "print still overrides the inline ink").toContain("[data-ed-highlight]");
    expect(
      /\[data-ed-highlight\][^}]*color\s*:[^;]*!important/s.test(floatingPrint),
      "and does it with !important",
    ).toBe(true);
  });
});

describe("dynamic viewport units", () => {
  // Every clamp is a token (`--ed-clamp`, `--ed-clamp-lg`), redefined with `dvw` under `@supports`:
  // `vw` can exceed the visual viewport on a phone. See docs/details/editor-styling-values.md § "The
  // viewport clamp and its `@supports` gates".
  const TOKENS_SRC = TOKENS;

  /**
   * THE MUTATION: moving an `@supports` body out of its block, or renaming a token on one side. The
   * gate has to be `@supports`, a parse-time question: an unsupported unit inside a `var()` fails
   * only at computed-value time, after the cascade has dropped the `vw` line. See
   * docs/details/editor-styling-values.md § "The viewport clamp and its `@supports` gates".
   */
  it("the -dvw value is gated on @supports, which is the only mechanism that works", () => {
    // The tokens exist unconditionally, holding `vw`.
    expect(TOKENS_SRC).toMatch(/--ed-clamp:\s*calc\(100vw/);
    expect(TOKENS_SRC).toMatch(/--ed-clamp-lg:\s*calc\(100vw/);
    // And no `dvw` declaration outside the gate, which could not fall back.
    const outside = TOKENS_SRC.replace(supportsBlock(TOKENS_SRC), "");
    expect(
      outside.match(/--(ed-clamp[\w-]*):\s*calc\(100dvw/g) ?? [],
      "no unconditional dvw clamp",
    ).toEqual([]);
    // The block exists, on all four token roots, and redefines BOTH clamps.
    const block = supportsBlock(TOKENS_SRC);
    for (const root of [".tiptap-wrap", ".sc-portal", ".sc-pop", ".code-lang-menu"]) {
      expect(block, `${root} carries the dvw clamp`).toContain(root);
    }
    for (const name of ["--ed-clamp", "--ed-clamp-lg"]) {
      expect(block, `${name} is redefined to dvw`).toMatch(new RegExp(`${name}:\\s*calc\\(100dvw`));
    }
  });

  it("the dark token block does not re-declare a viewport token", () => {
    // A clamp declared in the dark block would beat the `@supports` override, which does not repeat
    // the dark roots.
    const outsideGate = TOKENS_SRC.replace(supportsBlock(TOKENS_SRC), "");
    const darkAt = outsideGate.indexOf("[data-theme='dark'] .tiptap-wrap,");
    expect(darkAt, "the dark token block exists").toBeGreaterThan(-1);
    const darkEnd = outsideGate.indexOf("\n}", darkAt);
    const dark = outsideGate.slice(darkAt, darkEnd);
    expect(dark, "the dark block must not restate a viewport token").not.toMatch(
      /--ed-(?:clamp|vh)/,
    );
  });

  it("no use site spends two declarations or names a retired token", () => {
    // Direction one: nothing reads the `-vw`/`-dvw` names, which `tokens.css` does not define.
    const retired = [...FLOATING.matchAll(/var\(--ed-clamp(?:-lg)?-(?:d?vw)\)/g)];
    expect(
      retired.map((m) => FLOATING.slice(Math.max(0, m.index - 40), m.index + 20)),
      "use the single --ed-clamp / --ed-clamp-lg token",
    ).toEqual([]);

    // Direction two: no use site declares the clamp twice.
    const decls = [...FLOATING.matchAll(/^\s*(width|min-width|max-width):[^;]*ed-clamp[^;]*;/gm)];
    const lines = decls.map((m) => FLOATING.slice(0, m.index).split("\n").length);
    expect(new Set(lines).size, "no two clamp declarations share a line").toBe(lines.length);

    // And the references still exist at all, or this suite would pass on a
    // stylesheet that had stopped clamping anything.
    expect(decls.length, "use sites still reference the clamp").toBeGreaterThan(5);
  });

  it("no use site spells the clamp as a bare calc() any more", () => {
    // No surface composes the `calc(100vw - …)` clamp by hand: the token is its one home.
    //
    // A `var()` fallback is not a use site (`placement.dom.test.ts` keeps those honest, and without
    // one an undeclared token removes the clamp), so the fallback argument is blanked before the
    // scan, brace-matched.
    const literal = [
      ...withoutVarFallbacks(FLOATING).matchAll(
        /calc\(100d?vw\s*-\s*\(\s*var\(--ed-viewport-margin/g,
      ),
    ];
    expect(
      literal.map((m) => FLOATING.slice(Math.max(0, m.index - 60), m.index + 20)),
      "spell the clamp with var(--ed-clamp / --ed-clamp-lg) instead",
    ).toEqual([]);
    // Non-vacuity: the blanker really does reach a fallback, or "no bare calc"
    // would also be true of a stylesheet that had stopped clamping at all.
    expect(withoutVarFallbacks(FLOATING), "the blanker removes something").not.toBe(FLOATING);

    // And in the components' scoped sheets.
    for (const [label, src] of componentStyleBlocks()) {
      expect(
        [
          ...withoutVarFallbacks(blankComments(src)).matchAll(
            /calc\(100d?vw\s*-\s*\(\s*var\(--ed-viewport-margin/g,
          ),
        ].map((m) => src.slice(Math.max(0, m.index - 60), m.index + 20)),
        `${label} spells the clamp as a bare calc`,
      ).toEqual([]);
    }
  });

  it("no @media block is positioned BEFORE a same-selector rule that overrides it", () => {
    // A media query adds no specificity, so an override has to come AFTER its base rule in the
    // sheet. Checked for every `(selector, property)` of every `@media` block.
    const sheets: [string, string][] = [...Object.entries(STYLESHEETS), ...componentStyleBlocks()];
    // Non-vacuity: the reader reaches the sheets, and there IS a media block
    // with a same-selector neighbour to reason about.
    expect(sheets.length, "the reader reached the sheets").toBeGreaterThan(4);
    // The scoped sheet is reached by name, so a walk that stopped descending cannot pass on
    // nothing.
    expect(
      sheets.find(([label]) => label === "components/SlashCommandList.svelte")?.[1] ?? "",
      "the slash popup scoped sheet is in the read set",
    ).toContain("@media (pointer: coarse)");

    const offenders: string[] = [];
    let pairs = 0;
    for (const [label, raw] of sheets) {
      const src = blankComments(raw);
      // Every media block as a range. A rule in another media block is another context and does not
      // compete.
      const mediaRanges: { start: number; end: number }[] = [];
      for (const m of src.matchAll(/@media[^{]*\{/g)) {
        const start = m.index;
        let depth = 0;
        let end = -1;
        for (let i = src.indexOf("{", start); i < src.length; i++) {
          if (src[i] === "{") depth++;
          else if (src[i] === "}" && --depth === 0) {
            end = i;
            break;
          }
        }
        if (end !== -1) mediaRanges.push({ start, end });
      }
      for (const block of src.matchAll(/@media[^{]*\{/g)) {
        const start = block.index;
        // The block body: brace-matched from the `@media`'s own brace.
        let depth = 0;
        let end = -1;
        for (let i = src.indexOf("{", start); i < src.length; i++) {
          if (src[i] === "{") depth++;
          else if (src[i] === "}" && --depth === 0) {
            end = i;
            break;
          }
        }
        if (end === -1) continue;
        const body = src.slice(src.indexOf("{", start) + 1, end);
        for (const rule of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
          const selectors = rule[1]!
            .split(",")
            .map((s) => s.trim().replace(/\s+/g, " "))
            .filter(Boolean);
          for (const prop of rule[2]!.matchAll(/(?:^|[;{\s])([a-z-]+)\s*:/g)) {
            pairs += 1;
            // Every top-level declaration of that property on that selector list. `String.raw`, so
            // that `\s` and `\{` survive.
            const elsewhere = new RegExp(
              String.raw`(?:^|[}\n])\s*(?:${selectors.map(escapeRe).join("|")})\s*(?:,[^{]*)?\{[^}]*?(?:[;{\s])${escapeRe(prop[1]!)}\s*:`,
              "g",
            );
            for (const hit of src.matchAll(elsewhere)) {
              if (hit.index === undefined) continue;
              // Inside this very @media block = the same declaration,
              // not a competing one.
              if (hit.index > start && hit.index < end) continue;
              // Inside ANOTHER media block = a different media
              // context, which does not compete with this one.
              if (mediaRanges.some((range) => hit.index! > range.start && hit.index! < range.end))
                continue;
              if (hit.index > start) {
                offenders.push(
                  `${label}: @media sets ${selectors.join(",")} { ${prop[1]} } and a later rule overwrites it`,
                );
              }
            }
          }
        }
      }
    }
    expect(offenders).toEqual([]);
    // The fence must not pass by finding nothing to check.
    expect(pairs).toBeGreaterThan(5);
  });

  it("no stylesheet or component spells the vh -> dvh pair by hand", () => {
    // `--ed-vh` is the only way to write a viewport height: a `vh`/`dvh` pair with a `var()` in it
    // cannot fall back, and the clamp would vanish. Component `<style>` blocks are scanned too.
    // `tokens.css` is excluded, as the token is defined there.
    for (const [label, src] of [
      ["editor-chrome.css", CHROME],
      ["editor-floating.css", FLOATING],
      ["editor-prose.css", PROSE],
      ...componentStyleBlocks(),
    ]) {
      expect(
        [...blankComments(src!).matchAll(/(?<![\w-])[\d.]*dvh\b/g)].map((m) => m[0]),
        `${label} spells a dvh literal; read --ed-vh instead`,
      ).toEqual([]);
    }
    // …and the one place that may, does, and is fenced on its own terms.
    expect(TOKENS, "the token is defined in tokens.css").toMatch(/--ed-vh:\s*100dvh/);
    // Non-vacuity: the reader reaches real component sheets.
    expect(componentStyleBlocks().length).toBeGreaterThan(0);
    expect(`${CHROME}${FLOATING}${PROSE}`).toContain("var(--ed-vh");
  });

  it("--ed-vh is gated on its own @supports, the only mechanism that works", () => {
    // `100vh`, redefined to `100dvh` under its own parse-time query, separate from the width one.
    expect(TOKENS_SRC).toMatch(/--ed-vh:\s*100vh/);
    const height = TOKENS_SRC.replace(heightSupportsBlock(TOKENS_SRC), "");
    expect([...height.matchAll(/--ed-vh:\s*100dvh/g)], "no unconditional dvh height token").toEqual(
      [],
    );
    const block = heightSupportsBlock(TOKENS_SRC);
    expect(block, "the height block exists and redefines --ed-vh").toMatch(/--ed-vh:\s*100dvh/);
    // On all four roots, as the width block.
    for (const root of [".tiptap-wrap", ".sc-portal", ".sc-pop", ".code-lang-menu"]) {
      expect(block, `${root} carries the dvh height token`).toContain(root);
    }
  });
});

describe("the shared form skeleton's action row is styled for EVERY form", () => {
  // `.ed-form-row` comes from `FormShell` for both dialogs, so no rule for it may hang on a
  // modifier only one of them has (`.ed-form--link`). A SHAPE fence on the emitted floating
  // stylesheet.
  const css = FLOATING.replace(/\/\*[\s\S]*?\*\//g, "");

  it("styles the action row on the shared class, not on the two-field modifier", () => {
    // The positive half: the layout the skeleton needs exists.
    expect(css).toMatch(/\.ed-form-row\s*\{[^}]*display:\s*flex/);
    expect(css).toMatch(/\.ed-form-row\s*\{[^}]*justify-content:\s*flex-end/);
    // The negative half: no `.ed-form-row` rule reachable only through `.ed-form--link`.
    expect(css).not.toContain(".ed-form--link .ed-form-row");
    // The open-link anchor, which the kit does not draw, stands on the kit fields' height.
    expect(css).toMatch(/\.ed-form-row\s+\.ed-form-open[^{]*\{[^}]*var\(--size-input-md/);
    expect(css).not.toMatch(/\.ed-form-row\s*>\s*\.ed-form-open/);
  });

  it("the open-link rule reaches a control wrapped in TipWrap", () => {
    // `TipWrap` puts two elements between the row and its button (`ed-tbc-inner` is `display:
    // contents`), so the rule has to be a descendant one.
    const tipWrap = readSource(`${EDITOR_DIR}/components/TipWrap.svelte`);
    const depth =
      (tipWrap.match(/class="ed-tbc"/) ? 1 : 0) + (tipWrap.match(/class="ed-tbc-inner"/) ? 1 : 0);
    expect(depth, "TipWrap wraps its child in exactly these two elements").toBe(2);
    expect(css).not.toMatch(/\.ed-form-row\s*>\s*\.ed-form-open/);
  });

  it("the compact form is a WIDTH variant, not a way to skip the row rules", () => {
    // `.ed-form--compact` sets width, so the row's layout belongs to neither modifier.
    const compact = /\.ed-form--compact\s*\{[^}]*\}/.exec(css)?.[0] ?? "";
    expect(compact, "the compact rule exists").not.toBe("");
    expect(compact).not.toContain("ed-form-row");
  });
});

describe("the monospace stack is one token, not four copies", () => {
  // The mono stack is one token, so that a `kbd` chip and a code block cannot fall back to
  // different fonts. Fenced on shape: no rule spells the stack out.
  const sheets: Array<[string, string]> = [
    ["editor-prose.css", PROSE],
    ["editor-floating.css", FLOATING],
    ["editor-chrome.css", CHROME],
  ];

  it("no stylesheet spells the stack out at a use site", () => {
    for (const [name, src] of sheets) {
      // Declarations, not lines: the formatter wraps a long `var()`.
      const bare = src.replace(/\/\*[\s\S]*?\*\//g, "");
      for (const m of bare.matchAll(/font-family:\s*([\s\S]*?);/g)) {
        const decl = m[1]!;
        // Only mono sites: ones that name a mono family or the token.
        if (
          !/(--ed-font-mono|ui-monospace|monospace|SFMono|Consolas|Menlo|Monaco|Courier New)/.test(
            decl,
          )
        )
          continue;
        expect(
          /--ed-font-mono/.test(decl),
          `${name} spells the monospace stack out instead of reading the token:\n${m[0].trim()}`,
        ).toBe(true);
      }
    }
  });

  it("the token declares the stack exactly once, with the fallback intact", () => {
    expect(TOKENS).toMatch(/--ed-font-mono:\s*var\(--font-mono\)/);
    // Every use site keeps the full fallback, `'Courier New'` included.
    for (const [name, src] of sheets) {
      for (const m of src.matchAll(/font-family:\s*var\(--ed-font-mono,\s*([^)]*\))/g)) {
        expect(m[1], `${name} reads --ed-font-mono with no fallback value`).toContain("monospace");
      }
    }
  });
});

describe("a size literal that restates a token", () => {
  // `.code-lang-opt`'s desktop height is a token, not a literal. The coarse arm's larger value has
  // no token.
  const prose = STYLESHEETS["editor-prose.css"]!.replace(/\/\*[\s\S]*?\*\//g, "");

  it("no stylesheet defines a module class the source never names", () => {
    // The inverse of `a11y.dom.test.ts`'s class fence: a rule whose element is gone still reads as
    // coverage. Only the module's own prefixes, and comments blanked on both sides.
    const PREFIX = /^(ed|tbl|sc|code)-[a-z0-9]/;
    const defined = new Set<string>();
    for (const css of Object.values(STYLESHEETS)) {
      for (const match of blankSourceComments(css).matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) {
        const name = match[1]!;
        // A trailing dash is a prefix inside a selector assembled at runtime,
        // not a class a component can be deleted from.
        if (name.endsWith("-")) continue;
        if (PREFIX.test(name)) defined.add(name);
      }
    }
    // Non-vacuity: a broken reader that collected nothing would report no
    // orphans and pass.
    expect(defined.size, "the reader found the module classes").toBeGreaterThan(50);

    const source = moduleSources(["svelte", "ts"], { includeServer: false })
      .map(({ source }) => blankSourceComments(source))
      .join("\n");
    const orphans = [...defined].filter((name) => {
      const bounded = new RegExp(`(^|[^\\w-])${name.replace(/[-]/g, "\\-")}([^\\w-]|$)`);
      return !bounded.test(source);
    });
    expect(orphans, "every class a stylesheet defines is named by the module").toEqual([]);
  });

  it("the code-language row reads --ed-target rather than restating it", () => {
    const tokenValue = /--ed-target:\s*([0-9.]+rem)/.exec(
      STYLESHEETS["tokens.css"]!.replace(/\/\*[\s\S]*?\*\//g, ""),
    )?.[1];
    expect(tokenValue, "--ed-target is declared in rem").toBe("1.5rem");
    expect(prose).toMatch(/\.code-lang-opt\s*\{[^}]*min-height:\s*var\(--ed-target\)/);
    // And the bare literal is gone from that rule, which is what a re-skin
    // would otherwise leave behind the token.
    expect(prose).not.toMatch(/\.code-lang-opt\s*\{[^}]*min-height:\s*1\.5rem/);
  });
});
