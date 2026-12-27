/**
 * The media-query blocks in the module's stylesheets, as TEXTUAL fences.
 *
 * jsdom evaluates no media queries, so these cannot be behavioural tests. What
 * they do instead is make the rules' EXISTENCE and their selector lists
 * reviewable, so the contracts the module's docs state as fact cannot silently
 * evaporate. See docs/details/editor-testing.md and
 * docs/details/editor-placement.md § "Media queries are fenced textually".
 *
 * The four blocks pinned here:
 *
 *   - `forced-colors` covers the swatches, cells, find decorations, the tooltip
 *     and the panels. Without the swatch block "14 overlapping swatches
 *     collapsed into one blob and a core feature became unusable" — a real
 *     regression, found by reading CSS, that no test could have caught.
 *   - `@media print` hides every piece of editor chrome, so only the document
 *     prints.
 *   - `@media (pointer: coarse)` enlarges the touch targets.
 *   - `@media (max-width: 720px)` in `editor-chrome.css` wraps the toolbar, and
 *     every selector in it must stay scoped to `.tiptap-wrap`: an unscoped rule
 *     there stripped the group separators from all three on every phone, and
 *     `ContextBubble`, `TableHandles` and `FindPanel` all render `.ed-sep`.
 *
 * That last block is why this file reads `editor-chrome.css` and not only
 * `editor-floating.css`. The `z-index` scale and the token rules these depend
 * on are pinned elsewhere (`state/table-grid.dom.test.ts` for `--ed-tgrid-size`,
 * `placement.dom.test.ts` for `--ed-viewport-margin`, `a11y.dom.test.ts` for the
 * `is-on` rules).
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
 * The stylesheets a media query can live in — ALL of them, DERIVED.
 *
 * **Derived from the directory, not enumerated.** The list this replaces named
 * four files, and the module's own rule is that a fence over an ENUMERATED
 * list has checked the list, not the space: the floating module is now five
 * files (the cascade, in five parts — see `editor-floating.css`), and a fourth
 * `editor-*.css` would have been outside the set. `a11y.dom.test.ts` already reads
 * its stylesheets the same way, so the two fences now agree on the set by
 * construction rather than by a list that has to be edited in two places.
 *
 * The ORDER is the cascade order — tokens first, then chrome, prose, and the
 * floating parts in the order `editor-floating.css` imports them — because
 * `mediaBlock` searches the set in order and the first match wins.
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
 * The floating module AS THE PIPELINE EMITS IT.
 *
 * A CSS-native `@import` is INLINED, so the emitted sheet is the barrel's own
 * text with each `@import` replaced by the part it names, in the order the
 * barrel writes them. Reproducing that here means every fence below reads the
 * CASCADE rather than one file of it — the forced-colors block and the print
 * block live in the last part, and the bare-class-wins-by-order rules span all
 * five.
 */
const FLOATING = (() => {
  const barrel = STYLESHEETS["editor-floating.css"] ?? "";
  return barrel.replace(
    /@import\s+'\.\/(editor-floating-[a-z-]+\.css)';/g,
    (_m, name: string) => STYLESHEETS[name] ?? "",
  );
})();

/**
 * The body of the first `@media <query> { … }` block, brace-matched.
 *
 * With no `source`, the block is looked for in the WHOLE module — every
 * stylesheet, in cascade order — because a media query can live in any of
 * them, and the floating module is five files. A caller that needs a
 * SPECIFIC sheet's block (a component's scoped sheet, say) names it.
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
 * The body of the first `@supports <condition> { … }` block, brace-matched.
 *
 * Comments are blanked before the lookup: `tokens.css`'s `--ed-clamp` note
 * quotes BOTH conditions in prose, so a plain `indexOf` finds the PROSE, braces
 * from inside a comment, and returns a block containing no declarations. The
 * reader is part of the fence — see docs/details/editor-testing.md § "A fence's
 * READER is a fence".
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
 * Blank every comment, preserving length and line count.
 *
 * A comment that quotes the construct under fence (`dvh`, `@media print`) reads
 * as a violation, so the failure is silent in the dangerous direction. Brace and
 * asterisk matched rather than lazy-regexed, because a string literal
 * containing `/*` silently truncates a lazy reader.
 */
function blankComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, (whole) => whole.replace(/[^\n]/g, " "));
}

/**
 * Every component `<style>` block in the module, as `[file, css]`.
 *
 * A Svelte-scoped sheet is outside the four MODULE stylesheets, so a reader
 * that stops at the module root reads most of the CSS and calls itself
 * covered. Derived from the directory rather than from a name list, so a new
 * component that opens a `<style>` block is covered for free.
 */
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
  // Adding or dropping a stylesheet must narrow the fence loudly: nothing
  // fails otherwise, and the header goes on claiming coverage the reader does
  // not have. See docs/details/editor-testing.md § "The obligation on every
  // fence".
  it("names every stylesheet in the module", () => {
    // The set is DERIVED, so the assertion is that it is not empty and that
    // the floating module's five parts are in it — the parts are the ones a
    // hand-written list would have to be edited for, so they are the ones
    // worth naming.
    expect(Object.keys(STYLESHEETS).length).toBeGreaterThan(0);
    for (const part of FLOATING_PARTS) {
      expect(STYLESHEETS[part], `${part} is in the read set`).toBeDefined();
    }
    for (const [name, source] of Object.entries(STYLESHEETS)) {
      expect(source.length, `${name} was not read`).toBeGreaterThan(0);
      // The map holds the file it NAMES: a fresh read of that path is
      // byte-identical to the map's value. This is the assertion the old
      // `expect(dir).toBeDefined()` was reaching for and could not make —
      // `readFileSync` is ALWAYS defined, so that check could never fail.
      //
      // It fails when the map is STALE (an entry read before the file
      // changed) and when an entry was read from the WRONG file.
      expect(source, `${name} is the file it names`).toBe(readSource(resolve(EDITOR_DIR, name)));
    }
    // …and the four entries are DISTINCT: a map holding one file four times
    // would satisfy every per-entry check above while the fence read ONE
    // stylesheet and called it four.
    expect(new Set(Object.values(STYLESHEETS)).size, "the map holds one source per file").toBe(
      Object.keys(STYLESHEETS).length,
    );
  });

  it("finds every media query in every one of them", () => {
    // A cross-check, so a block that MOVED between files is reported by the
    // reader rather than by whichever describe forgot to look. Comments are
    // blanked first and NOT by index — `tokens.css` carries a long comment
    // that quotes `@media print` in prose, and matching it put a paragraph of
    // documentation in the list below as though it were a rule.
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
    // The scope is the load-bearing half. The classes it touches are shared:
    // `ContextBubble` (the danger group AND the whole table section),
    // `TableHandles` and `FindPanel` all render separators, and none of them
    // wrap. An unscoped rule here stripped the group separators from all three
    // on every phone.
    expect(block).not.toBe("");
    expect(block).toContain(".tiptap-wrap .ed-tb");
    // Every selector in the block carries the scope. Read the selectors
    // rather than a substring, so a second unscoped rule in the same block is
    // caught rather than hidden behind the one that happens to be scoped —
    // see docs/details/editor-testing.md § "A substring test is not a selector
    // test".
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
 * The one STICKY chrome row starts where the host's chrome ends, and this is the
 * fence for it.
 *
 * `.ed-tb` (the edit-mode toolbar) is the module's only sticky row, so it is
 * the only surface a bare `top: 0` can hide under a host's chrome: on the
 * readonly view page the row stuck to the viewport top and slid UNDER the
 * header the reader was scrolling past.
 *
 * Derived rather than pinned to a literal, because the invariant is "the header
 * token", not "the value `var(--ed-header-h, 0px)`" — a host that stacks three
 * bars still wants the row to start below all of them. See
 * docs/details/editor-styling.md § "`.ed-tb` is the module's only sticky row".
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
    // forced-colors forces `background-color` to Canvas and does not paint
    // box-shadow, so a swatch's separation ring vanished and the swatches
    // merged into one blob. The swatch is opted OUT (its colour IS the content)
    // and the ring is re-expressed as a border, which paints.
    expect(block).toMatch(/forced-color-adjust:\s*none/);
    expect(block).toMatch(/border/);
  });

  it("re-declares forced-color-adjust on the tooltip kbd chip", () => {
    // `forced-color-adjust` INHERITS, so without its own `auto` the chip
    // inherits the pill's opt-out and vanishes into it.
    expect(block).toMatch(/kbd[\s\S]*?forced-color-adjust:\s*auto/);
  });

  it("gives hover a visible outline, not only a background+color pair", () => {
    // The module expresses hover as background + color, and forced-colors
    // forces BOTH — so a pointer user got no hover feedback on any control
    // until the block carried a shared outline.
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
    // `.sc-*` is named as a genuinely portalled family by the block's own
    // header, and the popup carries its own scoped `(pointer: coarse)` sheet
    // in `SlashCommandList.svelte` that this reader does not open. Under HCM
    // its selected row (`.is-on`) lost both halves of its background+color
    // accent and became identical to every unselected row.
    //
    // `.sc-pop` is the surface flatten (shadow + border), `.sc-item` the row
    // states, and both the hover and focus halves of a row are named because
    // the module's own `a11y.dom.test.ts` `is-on` derivation cannot reach a class
    // emitted from a `.svelte` scoped sheet.
    //
    // **In the popup's OWN scoped sheet, not in the module block.** A
    // Svelte-scoped rule carries one more class than the same selector
    // written unscoped, so the module block's `.sc-item:focus-visible`
    // (0,2,0) was outranked by the popup's own `.sc-item.svelte-<hash>
    // :focus-visible` (0,3,0) and the `Highlight` focus ring never applied.
    // The arm therefore lives beside the rules it amends — the same shape
    // the popup's `(pointer: coarse)` arm already had, and the same reason.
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
    // …and the module block must NOT carry them: a rule there is dead
    // weight that reads as coverage. A second spelling of one rule is how
    // the two drift. COMMENTS BLANKED FIRST — the block's own comment names
    // the popup to explain why the rule MOVED, and a fence reading prose
    // would call the explanation a rule.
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
    // THE fence for the defect above, and it is derived from the CONSTRUCT
    // rather than from a list of known rules.
    //
    // The module's forced-colors block is UNSCOPED, and a Svelte-scoped
    // sheet adds one class to every one of its rules. So an unscoped
    // forced-colors rule can never outrank the scoped rule it means to
    // override — the override is silently inert, and the control falls back
    // to a ring the block's own comment calls the one whose path is "least
    // predictable". The slash popup's focus ring was dead for exactly this
    // reason, and nothing in the suite could see it: the fences read the
    // four module stylesheets and the popup lives in a component sheet.
    //
    // So: every top-level `:focus-visible` rule in a component sheet must
    // have a forced-colors counterpart in the SAME sheet. The arm belongs
    // to the component that owns the class, and the module's block cannot
    // stand in for it.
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
    // A comment that describes a rule the file does not contain is the exact
    // shape this module treats as the defect, so the rule is here now and the
    // claim can be checked.
    expect(block).toMatch(/:focus-visible/);
  });

  it("covers every ON-state toggle the stylesheets paint, not a hand-listed subset", () => {
    // **Derived from the STYLESHEETS, not the markup.** The markup route
    // cannot see the ghost variant: its class reaches the button through a
    // local `const GHOST_BTN = 'ed-btn ed-btn--icon ed-btn--ghost'` in
    // `FindPanel.svelte`, and `a11y.dom.test.ts`'s toggle-class derivation reads
    // a button's STATIC `class` plus the classes a shared component's `class`
    // PROP carries — so a local constant falls out of both.
    //
    // The CSS route sees it directly: a rule that paints a FORCED property
    // (`background` / `color`) on an `.is-on` state is a state that HCM
    // erases, so it needs a forced-colors counterpart. That is the rule's
    // own criterion, read from the rule.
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
    // A BOUNDARY-aware match, not `block.includes(...)`: a substring test
    // answers yes for `.ed-btn--ghost.is-on-removed` as readily as for
    // `.ed-btn--ghost.is-on`, so renaming the rule to something else would
    // satisfy the check while removing the coverage. The trailing boundary
    // is what makes it a selector test rather than a text search — the same
    // lesson `a11y.dom.test.ts`'s `definesClass` records.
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
    // `button.ed-danger` paints `color: var(--ed-destructive)` and nothing
    // else, and `color` is a FORCED property under HCM — so every
    // destructive control rendered in `CanvasText`, indistinguishable from
    // every other button. The block covers purely STATEFUL differences and
    // even purely decorative ones, so the one SEMANTIC difference was the
    // one it left out.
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
    // The light-mode ring lists `:where(button, input, a)`, so an anchor DID
    // get a ring — but `--ed-ring-outline` resolves to `CanvasText` under
    // HCM, and this block exists to move focus indication onto `Highlight`.
    // The anchors were the one subject it left behind, while its own HOVER
    // group already carried an anchor (`.ed-form-open:hover`).
    expect(block).toMatch(/\.tiptap-wrap a:focus-visible/);
  });

  it("reaches the TipWrap PROXY, which is what a DISABLED control exposes", () => {
    // The proxy is the `<span class="ed-tbc" role="button" tabindex={disabled
    // ? 0 : undefined}>` in `components/TipWrap.svelte`, so it is matched by
    // no element-shaped subject — not `button:focus-visible`, not the
    // light-mode ring's list in `editor-chrome.css` (`button, input, a` — the
    // document surface paints no ring). It kept its own rule there, whose
    // `--ed-ring-outline` resolves to `CanvasText` under HCM: the ring painted,
    // but not through `Highlight`, which is the system colour this block's
    // own comment says HCM focus indication is built around.
    //
    // The population is the reason it matters: `tabindex="0"` exists on the
    // proxy ONLY in the disabled state, so this is the focus ring for the
    // toolbar's disabled actions, the find steppers and the form buttons —
    // every control the proxy exists for.
    // Comments blanked for the same reason as the `.tbl-preview` rule below.
    expect(block.replace(/\/\*[\s\S]*?\*\//g, "")).toContain(".ed-tbc[tabindex='0']:focus-visible");
  });

  it("leaves the upload bar to the kit's Progress, which paints its fill under forced colors", () => {
    // forced-colors makes a bar's fill identical to its track, and this is the upload's
    // only visual indication. The bar is the kit's, so the rule is read from the kit.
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
    // The one selector in this block whose base is out-specified by a dark
    // rule, and the only place both blocks write the SAME property. Its dark
    // subject is (0,3,0) against this block's (0,2,0), and WebLARS puts `.dark`
    // on `<html>` independently of the OS HCM setting — so under forced colors
    // AND a dark theme the dark rule won outright and the band preview's
    // outline became a 1px `color-mix()` that HCM rewrites to `CanvasText`.
    //
    // COMMENTS ARE BLANKED FIRST, and that is not belt-and-braces — it is the
    // only reason this assertion is worth anything. The rule's own comment
    // quotes the selector it is describing (wrapped across two lines, which
    // `\s*` spans), so a fence reading the raw block matched its own prose and
    // passed with the rule deleted. See docs/details/editor-testing.md § "A
    // fence's READER is a fence".
    const code = block.replace(/\/\*[\s\S]*?\*\//g, "");
    const previewRule =
      /\[data-theme='dark'\]\s*\.tiptap-wrap\s*\.tbl-preview[\s\S]*?outline:\s*2px solid Highlight/.test(
        code,
      );
    expect(previewRule, "the dark-scoped twin exists inside forced-colors").toBe(true);
  });

  it("covers the band preview in LIGHT mode too, not only under a dark theme", () => {
    // The fix for the dark case raised the rule to the dark subjects — and
    // that DROPPED the light one, so a light-mode table's band preview fell
    // back to the base rule's `1px solid color-mix(…)` outline, which
    // forced-colors rewrites to `CanvasText`. The rule that exists to
    // supply `2px solid Highlight` applied in dark mode and nowhere else.
    //
    // So the light subject has to be in the RULE, not only in the comment
    // that explains the rule — and the comment is blanked first, because a
    // fence reading the raw block matches its own prose.
    const code = block.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(
      /\.tiptap-wrap\s+\.tbl-preview\s*,\s*\[data-theme='dark'\]/.test(code),
      "the plain light subject leads the forced-colors .tbl-preview rule",
    ).toBe(true);
  });
});

describe("print", () => {
  const block = mediaBlock("print");

  /** The selectors the `display: none !important` rule is written with,
   * comments and whitespace stripped. Read from the CSS rather than asserted
   * one way, because the fence that only checks CSS ⊇ list lets BOTH sides
   * omit the same selector and pass — which is how `.ed-scrollmore` shipped
   * printing "More below" across the last line of every document. The
   * comparison below is set EQUALITY, so the list and the stylesheet have to
   * agree about what chrome is. */
  function hiddenSelectors(): string[] {
    // Comments FIRST: a comment in the selector list may itself contain a
    // brace, and slicing on braces before stripping would cut mid-comment.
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
    // The contract is "only the document prints", so the list IS the
    // assertion — and it is compared for EQUALITY against the selectors the
    // rule actually names, because the containment direction cannot see a
    // selector missing from BOTH. That gap shipped: `.ed-scrollmore` was in
    // neither list, so an `absolute; bottom: 0` gradient and the words "More
    // below" printed over the document.
    //
    // The body-portalled families (`.sc-pop`, `.sc-portal`) live outside
    // `.tiptap-wrap` and so cannot be reached by a wrap-scoped rule, and
    // `.ed-loadfail` is a reload prompt rather than content.
    const expected = [
      ".ed-tb",
      ".tbl-handle",
      ".tbl-preview",
      ".ed-bubble",
      // `.tbl-bubble` is deliberately absent: every `.tbl-bubble` also
      // carries `.ed-bubble`, which is in the list, so the entry could never
      // have matched anything `.ed-bubble` does not.
      ".ed-panel",
      ".ed-tip",
      ".sc-pop",
      ".sc-pop-wrap",
      ".sc-portal",
      // `.code-lang-menu` is deliberately absent too, for the same reason:
      // the code-language menu is portalled and `.ed-panel` — a BARE
      // selector in this very list — already matches it. Naming it made the
      // list imply a coverage it did not have: a reader could not tell
      // whether the portalled menu was hidden by its OWN name or by
      // `.ed-panel`'s.
      ".code-lang-btn",
      ".ed-imgstatus",
      ".ed-loadfail",
      ".ed-skel",
      // A view affordance rather than chrome, and the one that prints
      // worst: it renders whenever the document is taller than the clamp,
      // which is every document worth printing.
      ".ed-scrollmore",
      // Keyboard help, which paper has no use for.
      ".ed-tabhint",
    ].sort();
    expect(hiddenSelectors()).toEqual(expected);
  });

  it("hides nothing the module does not define a class for", () => {
    // The other half of the equality: a selector can be "right" in the list
    // and still match nothing, which is a rule that reads as coverage and is
    // not. `a11y.dom.test.ts` fences the reverse direction (a class in markup that
    // no stylesheet defines); this closes this one.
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
  // WCAG 2.5.8. The block is split in two because the portalled code-language
  // menu mounts at `document.body` and cannot be reached wrap-scoped — the same
  // two-scope policy the rest of the file documents.
  // `mediaBlock` returns the FIRST match each time, so collect them by index.
  const all = [...FLOATING.matchAll(/@media \(pointer: coarse\) \{/g)].map((m) =>
    braceBody(m.index),
  );

  it("enlarges the swatch, cell and handle targets", () => {
    // Two blocks, and that is a SCOPE split rather than a duplicate: the
    // first is wrap-scoped and the second carries the body-portalled
    // `.code-lang-opt`, which no wrap-scoped rule can reach. They sit four
    // lines apart and would merge into one mixed-selector block, which is
    // why the count is pinned rather than merely described.
    expect(all.length).toBe(2);
    const wrapScoped = all[0];
    expect(wrapScoped).not.toBe("");
    for (const selector of ["button.ed-tcell", "button.ed-sw", ".tbl-handle"]) {
      expect(wrapScoped, selector).toContain(selector);
    }
    // A real enlargement, not a restatement of the base values: grid rules that
    // restate them verbatim change nothing under `pointer: coarse`.
    //
    // Asserted as the TOKEN rather than a spelled literal, because a literal
    // is exactly the thing that rots: the assertion passed while the two
    // pitches were indistinguishable if a re-skin moved the base. The second
    // half is the one that carries the meaning — a block reading the BASE
    // token is a restatement, and a token pair that happens to hold the same
    // value is the same defect wearing a token.
    //
    // `--ed-target` and `--ed-target-touch` cover the ICON boxes. The CONTROL
    // boxes take `--ed-ctl-panel` here; the desktop height is the kit's.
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
    // `.ed-clear` (the palette's "None" row) and `.ed-form-open` (an `<a>`,
    // hence listed BARE — a `button.` prefix would make the rule inert) were
    // both absent, so those two stayed under 24px on a phone while every
    // sibling around them grew.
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

/** The body of the `@supports (width: 1dvw)` block, brace-matched rather
 * than regexed: the block nests a second selector list, so a `[^}]*` scan stops
 * at the first inner brace and a non-greedy `\n\}` match depends on formatting.
 * A fence whose READER is approximate is the lesson this file keeps
 * re-learning, and the reader here would silently report an empty block if the
 * CSS were reformatted. */
function supportsBlock(src: string): string {
  return supportsBlockAt(src, "@supports (width: 1dvw)");
}

describe("no stylesheet sets a property an inline style already owns", () => {
  // THE MUTATION: restoring `.tiptap-wrap .tiptap [data-ed-highlight] { color: … }`
  // in `editor-prose.css` fails the `data-ed-highlight` row.
  //
  // `extensions.ts` emits `style: "background-color: …; color: var(--ed-on-tint, …)"`
  // on every rendered highlight node, so the stylesheet's `[data-ed-highlight]`
  // rule is DEAD for these nodes — an inline `color` beats any stylesheet rule.
  // The rule was there anyway, so `--ed-on-tint` had two homes and the second
  // could never apply.
  //
  // **No fence can tell a live rule from a dead one by reading the stylesheet**,
  // so this one reads the INVARIANT instead: where the extension sets a property
  // INLINE on a node, no stylesheet may declare it.
  //
  // The list is EXACTLY one entry, and writing a second one is how this fence
  // earns its keep. `[data-ed-color]` looks like the same shape and is not: the
  // extension sets a CUSTOM PROPERTY inline (`--ed-authored-color`) and the
  // stylesheet's `color: color-mix(…)` is the only rule that ever applies it.
  // A fence asserting a false invariant is worse than no fence — it makes the
  // next pass skip the area.
  //
  // Comments are blanked first: this very file's explanation of the rule mentions
  // `color`, and a reader is the one thing this scan must not mistake for a
  // declaration.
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
    // `editor-prose.css` has no `@media print` block at all, so after the
    // deletion the selector appears in it not at all. That IS the outcome, and
    // asserting it is what stops the rule creeping back with a new justification.
    expect(stripComments(PROSE), "editor-prose.css styles it nowhere").not.toContain(
      "[data-ed-highlight]",
    );
    // The one place it legitimately appears is the print override, in
    // `editor-floating.css` — a different file, under a media query, with
    // `!important`, which is the only thing that CAN outrank an inline style.
    const floatingPrint = stripComments(FLOATING.slice(FLOATING.indexOf("@media print")));
    expect(floatingPrint, "print still overrides the inline ink").toContain("[data-ed-highlight]");
    expect(
      /\[data-ed-highlight\][^}]*color\s*:[^;]*!important/s.test(floatingPrint),
      "and does it with !important",
    ).toBe(true);
  });
});

describe("dynamic viewport units", () => {
  // Every clamp is a TOKEN now (`tokens.css` holds `--ed-clamp` and
  // `--ed-clamp-lg`), redefined to `dvw` inside an `@supports` block. The rule
  // is unchanged and still load-bearing: a surface sized in `vw` can exceed the
  // VISUAL viewport on a phone with collapsed browser chrome, which is exactly
  // where the floating surfaces live. See docs/details/editor-styling.md §
  // "That tokenization shipped a fallback that did not work".
  const TOKENS_SRC = TOKENS;

  /**
   * THE MUTATION: moving either `@supports` body out of its block, or renaming a
   * token so a use site reads a name the `@supports` never redefines, fails the
   * rows below.
   *
   * **The gate has to be `@supports`, which is a PARSE-TIME question.** The
   * cascade runs first: within one rule the later declaration wins outright and
   * the `vw` line is discarded — it is never a candidate. Only then is the
   * winner's value computed, and a `var()` substituting an unsupported unit
   * makes the DECLARATION invalid at computed-value time, which resolves to
   * `unset` → `initial` → `none`. A browser that cannot parse the block never
   * sees a `dvw` value at all. The full argument is in
   * docs/details/editor-styling.md § "That tokenization shipped a fallback
   * that did not work".
   */
  it("the -dvw value is gated on @supports, which is the only mechanism that works", () => {
    // The tokens exist unconditionally, holding `vw`.
    expect(TOKENS_SRC).toMatch(/--ed-clamp:\s*calc\(100vw/);
    expect(TOKENS_SRC).toMatch(/--ed-clamp-lg:\s*calc\(100vw/);
    // …and NO unconditional `dvw` declaration of them: a bare
    // `--ed-clamp: calc(100dvw …)` OUTSIDE the block cannot fall back,
    // because an unsupported unit only fails at computed-value time — long
    // after the cascade has already chosen it.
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
    // The hazard is narrow and specific: if the dark block ever adds
    // `--ed-clamp: calc(100vw …)`, it wins over the `@supports` override and
    // every DARK surface silently drops back to the layout viewport —
    // invisible in the light theme, which is where a clamp is least likely to
    // be checked. So the invariant is about what the dark block must NOT say.
    //
    // This is the ONLY guard: the `@supports` blocks do not repeat the dark
    // roots, so a value declared in the dark block would win outright.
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
    // Direction one: nothing reads `-vw`/`-dvw` any more. Those token names are
    // gone from `tokens.css`, so a surviving `var(--ed-clamp-vw)` is invalid at
    // computed-value time and the declaration it is in drops to `unset` —
    // silent, and exactly what the retokenisation was supposed to remove.
    const retired = [...FLOATING.matchAll(/var\(--ed-clamp(?:-lg)?-(?:d?vw)\)/g)];
    expect(
      retired.map((m) => FLOATING.slice(Math.max(0, m.index - 40), m.index + 20)),
      "use the single --ed-clamp / --ed-clamp-lg token",
    ).toEqual([]);

    // Direction two: no use site spends a second declaration on the clamp. The
    // `min(<width>, …)` shapes are the trap — they look like one declaration
    // each until you notice the property repeats on the next line.
    const decls = [...FLOATING.matchAll(/^\s*(width|min-width|max-width):[^;]*ed-clamp[^;]*;/gm)];
    const lines = decls.map((m) => FLOATING.slice(0, m.index).split("\n").length);
    expect(new Set(lines).size, "no two clamp declarations share a line").toBe(lines.length);

    // And the references still exist at all, or this suite would pass on a
    // stylesheet that had stopped clamping anything.
    expect(decls.length, "use sites still reference the clamp").toBeGreaterThan(5);
  });

  it("no use site spells the clamp as a bare calc() any more", () => {
    // The duplication this replaced: twenty-four lines composing
    // `calc(100{d,}vw - (var(--ed-viewport-margin…, Npx) * 2))` by hand. If a
    // new surface reintroduces the literal, the token stops being the single
    // home — which is the module's own "a duplicated definition is a shared
    // definition that has not been written yet".
    //
    // **A `var()` FALLBACK is not a use site, and the fence has to know the
    // difference.** `var(--ed-clamp, calc(100vw - …))` is the defensive copy
    // `placement.dom.test.ts` exists to keep honest: a use site outside the four
    // token roots resolves an undeclared custom property to nothing, and
    // because the property then has no valid value it falls back to its
    // INITIAL — `max-width: none`, i.e. the on-screen guard silently
    // disappearing.
    //
    // So the fallback argument is blanked before the scan rather than the
    // fence being satisfied by deleting a load-bearing declaration. The
    // blanking is brace-matched (not a lazy regex) so a nested `var()` inside
    // the fallback value cannot end it early — the same reader `fence-blank`
    // exists for.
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

    // …and the SAME shape in a component's scoped sheet, which is where the
    // slash popup's hand-written clamp lived for as long as this fence read
    // four module stylesheets and called itself covered.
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
    // THE mutation for the slash popup's dead touch padding. Its
    // `@media (pointer: coarse)` arm for `.sc-item` sat ABOVE the base
    // `.sc-item` rule in the same scoped sheet. A media query adds no
    // specificity, so both are (0,2,0); the LATER rule wins outright; and the
    // media arm's `padding` was dead while its `min-height` survived only
    // because the base happens to declare no `min-height`. Every touch user
    // got the desktop padding — the one thing the block existed to change.
    //
    // Derived from the CONSTRUCT rather than from a list of known overrides:
    // for each `@media` block, every `(selector, property)` it declares must
    // have its own top-level declaration EARLIER in the same sheet — later is
    // the only order that lets the override win. A new override is covered
    // without anyone imagining it, which is the failure the hand-maintained
    // selector lists in `editor-styling.md` are written up for.
    const sheets: [string, string][] = [...Object.entries(STYLESHEETS), ...componentStyleBlocks()];
    // Non-vacuity: the reader reaches the sheets, and there IS a media block
    // with a same-selector neighbour to reason about.
    expect(sheets.length, "the reader reached the sheets").toBeGreaterThan(4);
    // The scoped sheet this fence exists for is reached BY NAME, so a glob
    // that quietly stopped descending into `components/` cannot leave the
    // assertion below passing on nothing.
    expect(
      sheets.find(([label]) => label === "components/SlashCommandList.svelte")?.[1] ?? "",
      "the slash popup scoped sheet is in the read set",
    ).toContain("@media (pointer: coarse)");

    const offenders: string[] = [];
    let pairs = 0;
    for (const [label, raw] of sheets) {
      const src = blankComments(raw);
      // Every media block in this sheet, as a range. A rule inside a media
      // block lives in a DIFFERENT media context from a top-level rule, and
      // the two do not compete: `@media print` and
      // `@media (forced-colors: active)` are mutually exclusive in
      // practice, and where they are not, the later one wins — which is
      // the order a print override wants anyway. So a later rule in
      // ANOTHER media block does not make this one inert, and counting it
      // as an offender would make the fence refuse every deliberate
      // cross-medium override.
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
            // Every top-level declaration of the same property on the
            // same selector LIST, anywhere in the sheet.
            // `String.raw`, not a plain template literal: a template literal eats an
            // unrecognised escape — `\s` becomes `s`, `\{` becomes `{`, so the
            // regex below silently demanded a LITERAL `s` character at every
            // point it meant "whitespace" and matched nothing at all. Every
            // other `new RegExp(\`…\`)` in this file double-escapes; this one
            // did not, which is how the difference stayed invisible.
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
    // THE fence for `--ed-vh`. A hand-written `vh`/`dvh` pair is a parse-time
    // error only for a BARE `calc(100dvh …)`: every pair in the module
    // contained a `var()`, which defers the parse check to computed-value
    // time. So the `dvh` line was chosen by the cascade, then resolved to
    // `unset` → `initial` → `none`, and the clamp vanished on exactly the
    // browsers the pair existed to protect. The fence asserts the SHAPE
    // instead: `--ed-vh` is the only way to write a viewport height.
    //
    // The blocker was that this file reads four module stylesheets, and a
    // Svelte-scoped sheet is outside all of them — so the scan reaches the
    // component `<style>` blocks too.
    //
    // `tokens.css` is excluded, and it is the ONE file allowed to spell the
    // literal: it is where the token is DEFINED, and a fence that flagged the
    // definition would be a fence whose only reachable outcome is deletion.
    // The gate half of the claim is asserted separately, against this file.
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
    // Non-vacuity in the other direction: the reader is pointed at real
    // component sheets, and `--ed-vh` genuinely is read by all four surfaces.
    expect(componentStyleBlocks().length).toBeGreaterThan(0);
    expect(`${CHROME}${FLOATING}${PROSE}`).toContain("var(--ed-vh");
  });

  it("--ed-vh is gated on its own @supports, the only mechanism that works", () => {
    // The token holds `100vh` unconditionally and is redefined to `100dvh`
    // inside a PARSE-TIME feature query, so a browser that cannot parse the
    // block never sees a `dvh` value at all. A separate query from the width
    // one rather than an `and`: nothing guarantees an engine gained both
    // units, and one query per unit means one gained unit gets its half.
    expect(TOKENS_SRC).toMatch(/--ed-vh:\s*100vh/);
    const height = TOKENS_SRC.replace(heightSupportsBlock(TOKENS_SRC), "");
    expect([...height.matchAll(/--ed-vh:\s*100dvh/g)], "no unconditional dvh height token").toEqual(
      [],
    );
    const block = heightSupportsBlock(TOKENS_SRC);
    expect(block, "the height block exists and redefines --ed-vh").toMatch(/--ed-vh:\s*100dvh/);
    // …on all four roots, for the same reason the width block spells all four:
    // the floating surfaces float at document level.
    for (const root of [".tiptap-wrap", ".sc-portal", ".sc-pop", ".code-lang-menu"]) {
      expect(block, `${root} carries the dvh height token`).toContain(root);
    }
  });
});

describe("the shared form skeleton's action row is styled for EVERY form", () => {
  // `.ed-form-row` is emitted by `FormShell.svelte` for BOTH dialogs, while the
  // rules that style it were scoped to `.ed-form--link` — a class only the
  // two-field link form passes. `ImageForm` and the bubble's compact link form
  // pass `ed-form--compact`, so their action rows matched NO rule: no
  // `display: flex` (Cancel/Apply ran inline on a whitespace text node rather
  // than in a gapped row), no `justify-content: flex-end` (a 16rem form's row
  // sat left-aligned beside the link dialog's right-aligned one), and no
  // height for the open-link anchor.
  //
  // A SHAPE fence, because that is the only half that can be decided: the defect
  // was a class being styled under a modifier the affected callers do not
  // carry, and "which forms does this rule reach" is a question about two files
  // that no browser-side assertion here can ask.
  // The floating module AS THE PIPELINE EMITS IT — the five parts in the
  // order the barrel imports them — and not the barrel, which is only the
  // list of them.
  const css = FLOATING.replace(/\/\*[\s\S]*?\*\//g, "");

  it("styles the action row on the shared class, not on the two-field modifier", () => {
    // The positive half: the layout the skeleton needs exists.
    expect(css).toMatch(/\.ed-form-row\s*\{[^}]*display:\s*flex/);
    expect(css).toMatch(/\.ed-form-row\s*\{[^}]*justify-content:\s*flex-end/);
    // The negative half, which is the actual fix: no `.ed-form-row` rule is
    // reachable only through `.ed-form--link`.
    expect(css).not.toContain(".ed-form--link .ed-form-row");
    // …and the one control in the row the kit does not draw, the open-link
    // anchor, stands on the kit fields' height line. The buttons beside it are
    // `@ja/ui` `<Button>`s, which share that rung already.
    expect(css).toMatch(/\.ed-form-row\s+\.ed-form-open[^{]*\{[^}]*var\(--size-input-md/);
    expect(css).not.toMatch(/\.ed-form-row\s*>\s*\.ed-form-open/);
  });

  it("the open-link rule reaches a control wrapped in TipWrap", () => {
    // The reachability half, stated as the shape that caused it: `TipWrap`
    // inserts two elements between the row and the button it wraps, and
    // `ed-tbc-inner` is `display: contents` so the button's BOX is unchanged
    // — which is what makes a descendant rule the correct repair rather than
    // a visual regression. Asserted against the wrapper's own markup so a
    // future `TipWrap` that adds a third level is caught here rather than as
    // a button that is quietly 2rem again.
    const tipWrap = readSource(`${EDITOR_DIR}/components/TipWrap.svelte`);
    const depth =
      (tipWrap.match(/class="ed-tbc"/) ? 1 : 0) + (tipWrap.match(/class="ed-tbc-inner"/) ? 1 : 0);
    expect(depth, "TipWrap wraps its child in exactly these two elements").toBe(2);
    expect(css).not.toMatch(/\.ed-form-row\s*>\s*\.ed-form-open/);
  });

  it("the compact form is a WIDTH variant, not a way to skip the row rules", () => {
    // `.ed-form--compact` does exist and does carry real rules. What it must
    // not be is the thing that decides whether a shared skeleton is styled —
    // `ImageForm.svelte` and its own comment record `.ed-form--compact` as
    // "the axis the width actually depends on", so the row's flex layout
    // belongs to neither modifier.
    const compact = /\.ed-form--compact\s*\{[^}]*\}/.exec(css)?.[0] ?? "";
    expect(compact, "the compact rule exists").not.toBe("");
    expect(compact).not.toContain("ed-form-row");
  });
});

describe("the monospace stack is one token, not four copies", () => {
  // The stack has to be ONE token: the two prose copies carried `'Courier
  // New'` and neither floating copy did, so on a host with no `Consolas` (any
  // Linux, most Android webviews) prose fell through to `'Courier New'` and
  // floating fell straight to `monospace` — a `kbd` chip in a tooltip and one in
  // a code block rendered in different typefaces on the same screen.
  //
  // Fenced as a SHAPE property ("no rule spells the stack out"), because the
  // defect is the presence of a fourth copy — an output comparison cannot see a
  // value that is currently correct. The mutation is re-typing the stack at one
  // site, which this catches.
  const sheets: Array<[string, string]> = [
    ["editor-prose.css", PROSE],
    ["editor-floating.css", FLOATING],
    ["editor-chrome.css", CHROME],
  ];

  it("no stylesheet spells the stack out at a use site", () => {
    for (const [name, src] of sheets) {
      // `font-family` DECLARATIONS, not lines: Prettier wraps a long `var()`
      // across several, so a line-based read saw the continuation
      // `--ed-font-mono,` alone on its line and failed a site that was correct.
      // Read each declaration from `font-family:` to its terminating `;`.
      const bare = src.replace(/\/\*[\s\S]*?\*\//g, "");
      for (const m of bare.matchAll(/font-family:\s*([\s\S]*?);/g)) {
        const decl = m[1]!;
        // The DOCUMENT's own proportional stack is not this token's business —
        // only the mono sites are, and the mono one is the one four copies of
        // drifted. A site is a mono site if it names a mono family or the token.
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
    // `'Courier New'` is the half that drifted, so it is the half that has to
    // be pinned — the two "fixed" copies dropped it and looked correct.
    // Every use site keeps a fallback, so a host rendering the editor outside
    // the four token roots does not lose the stack entirely.
    for (const [name, src] of sheets) {
      for (const m of src.matchAll(/font-family:\s*var\(--ed-font-mono,\s*([^)]*\))/g)) {
        expect(m[1], `${name} reads --ed-font-mono with no fallback value`).toContain("monospace");
      }
    }
  });
});

describe("a size literal that restates a token", () => {
  // `.code-lang-opt` carried `min-height: 1.5rem` at desktop while its coarse
  // arm re-declared the same height at a larger value. The type-scale note in
  // `tokens.css` records having fixed exactly this class of duplication on the
  // COARSE half — "a bare `1.5rem` in that same coarse block, where every
  // sibling read `--ed-target-touch` — a restatement of the desktop value
  // wearing no token" — and left the desktop half behind. So the value still
  // had two homes, and a re-skin that moved `--ed-target` left these rows at
  // the old height while every sibling moved with it.
  //
  // The fence is a LITERAL-vs-TOKEN test rather than an equality check, because
  // the coarse arm's larger value has no token and must not be forced into one.
  const prose = STYLESHEETS["editor-prose.css"]!.replace(/\/\*[\s\S]*?\*\//g, "");

  it("no stylesheet defines a module class the source never names", () => {
    // The INVERSE of `a11y.dom.test.ts`'s class fence, which goes markup → sheet.
    // This direction catches the silent half: a rule whose element was
    // renamed, or whose last consumer was deleted, keeps matching nothing and
    // still reads as coverage — and it is the reason a `:global` or an
    // `!important` inside it looks deliberate.
    //
    // Scoped to the module's own prefixes. Library and host names
    // (`.ProseMirror`, `.tiptap`, `.is-on`, `.is-below`) belong to the
    // frameworks and to the modifiers the module spells structurally, not to
    // a component that might be deleted.
    //
    // Comments are blanked on BOTH sides: a comment naming a class is not a
    // definition and not a use, and the CSS side is where a retired name is
    // most likely to survive.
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
