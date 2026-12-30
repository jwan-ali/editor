/**
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  moduleSources as walkModule,
  stripMediaBlocks as sharedStripMediaBlocks,
} from "../testing/fence-blank";
import { createRawSnippet, mount, unmount } from "svelte";
import { PLAIN_TEXT_INPUT_ATTRS, PROSE_INPUT_ATTRS } from "../constants";
import type { Component } from "svelte";
import Swatches from "./Swatches.svelte";
import TipWrap from "./TipWrap.svelte";
import { a11yNestingIsExercised, a11yNestingOffenders } from "../testing/a11y-nesting";
import { readSource } from "../testing/read-source";

/**
 * What no behavioural test sees. First: a control with `aria-pressed` or `aria-checked` also has
 * `is-on`, because no stylesheet looks at the attribute.
 */

/**
 * The module's files with this extension, `server/` included, whose markup needs its styles too.
 */
function moduleFiles<T extends string>(ext: string): T[] {
  return walkModule(ext, { includeServer: true }).map((f) => f.path as T);
}

/** Every `.css` the module ships, comment-stripped. DERIVED from the directory,
 * not listed: a hard-coded list put `tokens.css` in the class-existence set but
 * not in the `.is-on` and no-ARIA-keying sets, and a fourth `editor-*.css`
 * would have been outside both. */
const CSS_FILES = moduleFiles(".css").map((p) => stripCssComments(readSource(p)));

/** The kit's global stylesheet, which the app has to import. */
const KIT_TOKENS_CSS = stripCssComments(
  readFileSync(resolve(process.cwd(), "node_modules/@ja/ui/dist/components/ui/tokens.css"), "utf8"),
);

/** Comments carry prose that legitimately names the attributes; a rule cannot. */
function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** Blank every `@media` block, keeping the text in place. See `fence-blank.ts`. */
const stripMediaBlocks = sharedStripMediaBlocks;

/** Every stylesheet the module can style its own markup with — the same set,
 * joined with every `@media` block removed, because the question this string
 * answers is "does an UNCONDITIONAL rule style this?", not "does any rule
 * mention this class somewhere". See {@link definesClass}. */
const ALL_STYLESHEETS = CSS_FILES.map(stripMediaBlocks).join("\n");

/**
 * Does a rule in these stylesheets SELECT this class? With a boundary, so that `.ed-swatch` does
 * not answer for `.ed-sw`, and without the `@media` blocks, which style it only sometimes. See
 * docs/details/editor-styling.md.
 */
function definesClass(token: string): boolean {
  // A `ui-` class is the kit's, and its `tokens.css` has to define it.
  const css = token.startsWith("ui-") ? KIT_TOKENS_CSS : ALL_STYLESHEETS;
  return new RegExp(`\\.${token}(?![a-zA-Z0-9_-])`).test(css);
}

/**
 * The classes a component's OWN `<style>` defines: Svelte renames them, so the module's stylesheets
 * do not have them. `:global(.x)` counts.
 */
function componentScopedClasses(source: string): Set<string> {
  const out = new Set<string>();
  const block = /<style[^>]*>([\s\S]*?)<\/style>/.exec(source)?.[1];
  if (!block) return out;
  const body = stripCssComments(block);
  for (const [, token] of body.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) out.add(token!);
  return out;
}

/**
 * Looks like one of the module's own classes, by its prefix. A test below compares this list with
 * what the module really emits. `hljs-*` is lowlight's.
 */
const CLASS_SHAPED = /^(?:ed|tbl|sc|code-lang|is|tiptap|code|ui)-[\w-]+$/;

/**
 * The class names a component can put on the DOM:
 * - `class="a {expr}"`: the words outside the braces, and the quoted ones inside;
 * - `class:foo={expr}`: `foo`.
 */
function emittedClasses(source: string): Set<string> {
  const out = new Set<string>();
  const add = (value: string) => {
    for (const token of value.split(/\s+/)) if (token) out.add(token);
  };
  /**
   * The class names among an expression's string literals. Filtered by `CLASS_SHAPED`, because most
   * of them are ids, labels and comparisons. A template literal with a hole is not read.
   */
  const addExprLiterals = (expr: string) => {
    for (const m of expr.matchAll(/'([^']+)'|"([^"]+)"/g)) {
      // A literal can be a LIST of classes, so split it before testing.
      const tokens = (m[1] ?? m[2])!.split(/\s+/).filter(Boolean);
      if (tokens.length && tokens.every((t) => CLASS_SHAPED.test(t))) add(tokens.join(" "));
    }
  };
  /** A constant that holds a class list, so that `class={GHOST_BTN}` resolves. */
  const consts = new Map(
    [
      ...source.matchAll(
        /^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:'([^']*)'|"([^"]*)"|`([^`]*)`)/gm,
      ),
    ].map((m) => [m[1], m[2] ?? m[3] ?? m[4] ?? ""] as const),
  );

  // Through the two readers below, which follow a tag to its REAL end and know every spelling of an
  // attribute. See docs/details/editor-audit-lessons.md.
  const code = stripComments(source);
  for (const { tag } of startTags(code, "*")) {
    const cls = attributeValue(tag, "class");
    if (cls) {
      if (cls.form === "literal") {
        let outside = cls.value;
        // Innermost-first, repeatedly: a class attribute can nest braces
        // (`class="a {fn({ x: 'b' })}"`), and a single pass leaves the
        // outer pair behind, which then reads as two more class names.
        for (let inner = /\{([^{}]*)\}/; inner.test(outside);) {
          outside = outside.replace(inner, (_all, expr: string) => {
            addExprLiterals(expr);
            return " ";
          });
        }
        add(outside);
      } else {
        const resolved = consts.get(cls.value.trim());
        if (resolved) add(resolved);
        else addExprLiterals(cls.value);
      }
    }
    for (const m of tag.matchAll(/\bclass:([A-Za-z][\w-]*)\s*=/g)) out.add(m[1]!);
  }
  // Two more ways a class gets there, neither of them a `class` attribute:
  //
  // 1. `extraClass="…"`, also with an expression, as `PanelShell` and `ContextBubble` have it;
  // 2. a string argument of `toolDropdown(…)`.
  for (const m of source.matchAll(/\bextraClass=\{([^{}]*)\}/g)) addExprLiterals(m[1]!);
  // Two capture groups — the quote and the value — so the VALUE is the THIRD.
  // Reading the second yields the quote character itself, which is how a fence
  // reports a class named `"` and is confident it is right.
  for (const [, , value] of source.matchAll(/\bextraClass=(['"])([^'"]*)\1/g)) add(value!);
  // By its look and not by its position, which would move with a new parameter.
  for (const call of callArguments(source, "toolDropdown")) {
    for (const [, value] of call.matchAll(/'([^']*)'/g)) {
      const tokens = value!.split(/\s+/).filter(Boolean);
      if (tokens.length && tokens.every((t) => CLASS_SHAPED.test(t))) add(value!);
    }
  }
  return out;
}

/**
 * The arguments of every `name(` call. The parentheses are counted, because a call can end in
 * several ways.
 */
function* callArguments(source: string, name: string): Generator<string> {
  const re = new RegExp(`\\b${name}\\(`, "g");
  for (const m of source.matchAll(re)) {
    let depth = 1;
    let i = (m.index ?? 0) + m[0].length;
    const start = i;
    while (i < source.length && depth > 0) {
      if (source[i] === "(") depth += 1;
      else if (source[i] === ")") depth -= 1;
      i += 1;
    }
    yield source.slice(start, i - 1);
  }
}

/** Comments replaced by WHITESPACE of the same length, so that the line numbers stay right. */
function stripComments(src: string): string {
  return src
    .replace(/<!--[\s\S]*?-->/g, (b) => b.replace(/[^\n]/g, " "))
    .replace(/\/\*[\s\S]*?\*\//g, (b) => b.replace(/[^\n]/g, " "))
    .replace(/^[^\S\n]*\/\/.*$/gm, (line) => " ".repeat(line.length));
}

function countNewlines(src: string, from: number, to: number): number {
  let n = 0;
  for (let i = from; i < to; i++) if (src[i] === "\n") n++;
  return n;
}

/**
 * Just past the `>` that really ends the tag, or the end of input. One inside a quoted value or a
 * `{…}`, such as a handler's arrow, does not end it.
 */
function tagEnd(src: string, from: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = from; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === ">" && depth === 0) return i + 1;
  }
  return src.length;
}

type StartTag = { tag: string; line: number; end: number };

/** Every `<name …>` start tag, to its real end. `'*'` is every element. */
function startTags(src: string, name: string): StartTag[] {
  const out: StartTag[] = [];
  const open = name === "*" ? /<[a-zA-Z]/g : new RegExp(`<${name}\\b`, "g");
  let cursor = 0;
  let line = 1;
  let m: RegExpExecArray | null;
  while ((m = open.exec(src))) {
    line += countNewlines(src, cursor, m.index);
    const end = tagEnd(src, m.index + m[0].length);
    out.push({ tag: src.slice(m.index, end), line, end });
    cursor = end;
    open.lastIndex = end;
  }
  return out;
}

/**
 * What is between a tag and its closing tag, with nested ones of the same name counted. `null` for
 * one that closes itself.
 */
function elementBody(src: string, tag: StartTag): string | null {
  if (tag.tag.trimEnd().endsWith("/>")) return null;
  const name = /^<([a-zA-Z][\w.-]*)/.exec(tag.tag)?.[1];
  if (!name) return null;
  const scanner = new RegExp(`<(/?)${name}\\b[^>]*?(/?)>`, "g");
  scanner.lastIndex = tag.end;
  let depth = 1;
  let m: RegExpExecArray | null;
  while ((m = scanner.exec(src))) {
    if (m[1] === "/") {
      if (--depth === 0) return src.slice(tag.end, m.index);
    } else if (!m[2]) depth++;
  }
  return null;
}

/**
 * The text inside the `{…}` that begins at `open`, or `null` when it never closes. A `}` in a
 * string does not close it.
 */
function bracedValue(tag: string, open: number): string | null {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < tag.length; i++) {
    const c = tag[i];
    if (quote) {
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return tag.slice(open + 1, i).trim();
  }
  return null;
}

/**
 * An attribute's value, in EVERY Svelte spelling: `name="literal"`, `name={expr}` and the
 * shorthand. With its form, because the name and tip test treats the two differently.
 */
function attributeValue(
  tag: string,
  name: string,
): { form: "expr" | "literal"; value: string } | undefined {
  // `name` not followed by `=` is either the shorthand `{name}` or not this
  // attribute at all. The leading `[\s{]` is what lets the shorthand through
  // (there the `{` precedes the name) while keeping `class` from matching
  // `class:is-on`.
  for (const m of tag.matchAll(new RegExp(`(?:^|[\\s{])${name}(?![\\w-])`, "g"))) {
    const at = m.index + m[0].length;
    if (tag[at] === "=") {
      if (tag[at + 1] === '"') {
        const close = tag.indexOf('"', at + 2);
        if (close !== -1) return { form: "literal", value: tag.slice(at + 2, close) };
      } else if (tag[at + 1] === "{") {
        const expr = bracedValue(tag, at + 1);
        if (expr !== null) return { form: "expr", value: expr };
      }
    } else if (
      // Shorthand: Svelte writes it ` {label}`, so the `{` is the character
      // the leading class matched and the closing `}` is the one `at` sits
      // on. It counts only if the braces carry THIS name — `{...spread}`,
      // and a same-named word inside another prop's expression, do not.
      m[0].length === name.length + 1 &&
      m[0][0] === "{" &&
      /\s$/.test(tag.slice(0, m.index))
    ) {
      const expr = bracedValue(tag, m.index);
      if (expr === name) return { form: "expr", value: expr };
    }
  }
  return undefined;
}

/**
 * The class names a source can put on the DOM. A `.ts` file does it by assignment, by `classList`
 * or by `setAttribute`, where a constant is followed to its value.
 */
function assignedClasses(source: string, ext: ".svelte" | ".ts"): Set<string> {
  const out = new Set<string>();
  if (ext === ".svelte") return emittedClasses(source);
  const add = (value: string) => {
    for (const token of value.split(/\s+/)) if (token) out.add(token);
  };
  // One with a hole in it is put together at runtime and skipped.
  for (const [, , value] of source.matchAll(/\bclassName\s*=\s*(['"`])([^'"`]*)\1/g)) {
    if (value!.includes("${")) continue;
    add(value!);
  }
  for (const [, , value] of source.matchAll(
    /\bclassList\.(?:add|toggle)\(\s*(['"`])([^'"`]*)\1/g,
  )) {
    add(value!);
  }
  // A literal, or a name that this file's constants explain. Any other name is skipped.
  const consts = new Map(
    [...source.matchAll(/^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*'([^']*)'/gm)].map(
      (m) => [m[1], m[2]] as const,
    ),
  );
  for (const [, literal, ident] of source.matchAll(
    /\bsetAttribute\(\s*'class'\s*,\s*(?:'([^']*)'|([A-Za-z_$][\w$]*))/g,
  )) {
    add(literal ?? consts.get(ident ?? "") ?? "");
  }
  return out;
}

describe("the readers these fences are built on", () => {
  // The readers themselves, on the shapes that are easy to misread: a reader that sees nothing
  // reports nothing.

  it("staticClassTokens reads the unconditional entries of either class form", () => {
    expect(staticClassTokens(`<b class="ed-a ed-b">`)).toEqual(["ed-a", "ed-b"]);
    expect(
      staticClassTokens(`<b class={['ed-a ed-b', on && 'is-on', bad && 'ed-danger']}>`),
    ).toEqual(["ed-a", "ed-b"]);
  });

  it("startTags reads a tag to its real end, past a handler arrow", () => {
    // The shape that truncated fifteen of the module's buttons: a `>` that
    // belongs to an arrow function, not to the tag.
    const src = `<button
	type="button"
	class="ed-item"
	onclick={() => {
		panel.closeMenu();
	}}
	class:is-on={active}
	aria-checked={active}
></button>`;
    const tags = startTags(src, "button");
    expect(tags).toHaveLength(1);
    expect(tags[0]!.tag).toContain("class:is-on={active}");
    expect(tags[0]!.tag).toContain("aria-checked={active}");
    expect(tags[0]!.tag.trimEnd().endsWith(">")).toBe(true);
  });

  it("startTags reads a > inside a quoted attribute value as a value", () => {
    const src = `<button title="a > b" class="ed-item" aria-pressed="true"></button>`;
    expect(startTags(src, "button")[0]!.tag).toContain('aria-pressed="true"');
  });

  it("stripComments removes comments without removing LINES", () => {
    // Every reported line number rests on this.
    const src = [
      "<script>",
      "\t// a line comment",
      "</script>",
      "<!-- a block",
      "\tcomment over two lines -->",
      "\t/* and a css-style",
      "\t   one too */",
      '\t<button class="x"></button>',
    ].join("\n");
    const stripped = stripComments(src);
    expect(stripped.split("\n")).toHaveLength(src.split("\n").length);
    // …and the button is therefore still on the line it is written on.
    expect(startTags(stripped, "button")[0]!.line).toBe(8);
    // A comment naming the pattern being policed is not itself an offence.
    expect(stripped).not.toContain("a css-style");
  });

  it("attributeValue reads all three spellings, across newlines", () => {
    // (a) braced, (b) shorthand — ` {label}`, which is `label={label}` and is
    // three of the module's TipWrap sites, (c) a literal, (d) a braced value
    // prettier has already wrapped onto three lines.
    expect(attributeValue(`<TipWrap {label}>`, "label")).toEqual({ form: "expr", value: "label" });
    expect(attributeValue(`<TipWrap label={a}>`, "label")).toEqual({ form: "expr", value: "a" });
    expect(attributeValue(`<button aria-pressed="true">`, "aria-pressed")).toEqual({
      form: "literal",
      value: "true",
    });
    expect(
      attributeValue(
        `<button aria-haspopup={a === 'b' || c === 'd'\n\t? 'dialog'\n\t: 'menu'}>`,
        "aria-haspopup",
      ),
    ).toEqual({ form: "expr", value: "a === 'b' || c === 'd'\n\t? 'dialog'\n\t: 'menu'" });
    // A `}` inside a quoted string inside the expression is not the end of
    // it, and neither is a `}` inside a sibling attribute's value.
    expect(attributeValue(`<button aria-label={m['a}b']}>`, "aria-label")).toEqual({
      form: "expr",
      value: "m['a}b']",
    });
    expect(attributeValue(`<button title="a } b" aria-label={c}>`, "aria-label")).toEqual({
      form: "expr",
      value: "c",
    });
  });

  it("attributeValue does not match a longer name, a substring, or a sibling prop", () => {
    // `aria-label` is not a `label`; `class:is-on` is not a `class`; a `label`
    // inside another prop's expression is not this prop; and neither is a
    // spread. Each of these was a way to read the wrong value.
    expect(attributeValue(`<button aria-label="x">`, "label")).toBeUndefined();
    expect(attributeValue(`<button class:is-on={a}>`, "class")).toBeUndefined();
    expect(attributeValue(`<TipWrap tip={label}>`, "label")).toBeUndefined();
    expect(attributeValue(`<TipWrap {...rest}>`, "label")).toBeUndefined();
    expect(attributeValue(`<TipWrap label={other} {label}>`, "label")).toEqual({
      form: "expr",
      value: "other",
    });
  });

  it("elementBody depth-matches, and a nested same-name element does not end it", () => {
    const src = `<TipWrap label={a}>
	<TipWrap label={b}><button aria-label="inner"></button></TipWrap>
	<button aria-label="outer"></button>
</TipWrap>`;
    const body = elementBody(src, startTags(src, "TipWrap")[0]!);
    expect(body).not.toBeNull();
    // The OUTER button is in the body, so the inner `</TipWrap>` did not end
    // it early.
    expect(body).toContain('aria-label="outer"');
    expect(elementBody(src, { tag: "<TipWrap />", line: 1, end: 10 })).toBeNull();
  });

  it("emittedClasses sees the three .svelte forms the class pattern cannot", () => {
    // Shapes the module uses. First `extraClass`, whose capital `C` keeps `\bclass` from matching.
    expect([...emittedClasses('<PanelShell extraClass="ed-panel--find" />')]).toContain(
      "ed-panel--find",
    );
    expect([...emittedClasses("<PanelShell extraClass={x} />")]).not.toContain("ed-panel--find");

    expect([
      ...emittedClasses("<BubbleShell extraClass={showCard ? 'ed-bubble--card' : ''} />"),
    ]).toContain("ed-bubble--card");
    // …and the empty branch contributes nothing rather than a false positive.
    expect([
      ...emittedClasses("<BubbleShell extraClass={a ? 'ed-bubble--card' : ''} />"),
    ]).not.toContain("");

    // 2. A module-scope `const` read at the use site. The `.ts` half of this
    //    reader already resolved identifier values; the `.svelte` half returned
    //    early and never did, so `GHOST_BTN` was invisible.
    const ghost = [
      "const GHOST_BTN = 'ed-btn ed-btn--icon ed-btn--ghost';",
      "<button class={GHOST_BTN}>x</button>",
    ].join("\n");
    expect([...emittedClasses(ghost)].sort()).toEqual(["ed-btn", "ed-btn--ghost", "ed-btn--icon"]);

    // 3. A class list as a snippet ARGUMENT, which reaches the DOM through a
    //    parameter and appears in no attribute at all.
    expect([
      ...emittedClasses(
        "{@render toolDropdown('blockType', 'Block type', a, kids, 'ed-trig--label')}",
      ),
    ]).toContain("ed-trig--label");

    // And the SHAPE test that makes #3 safe: a menu id and a label reach the DOM
    // as neither, and the first attempt reported both.
    const call = "{@render toolDropdown('blockType', 'Block type', a, kids, 'ed-trig--label')}";
    expect([...emittedClasses(call)]).not.toContain("blockType");
    expect([...emittedClasses(call)]).not.toContain("Block");
  });

  it("emittedClasses sees every `class` ATTRIBUTE spelling, not just the quoted one", () => {
    // The first one is `LinkForm`'s own.
    const TERNARY = "<FormShell class={compact ? 'ed-form--compact' : 'ed-form--link'} />";
    expect([...emittedClasses(TERNARY)].sort()).toEqual(["ed-form--compact", "ed-form--link"]);

    // A concatenation: both halves are classes.
    expect([...emittedClasses('<b class={"ed-item" + (on ? " is-on" : "")}></b>')].sort()).toEqual([
      "ed-item",
      "is-on",
    ]);

    // The filter's negative case, and the reason it exists: a class attribute's
    // expression carries string literals that are NOT class names. Reporting
    // every one of them is a fence nobody keeps.
    expect([...emittedClasses("<b class={kind === 'bubble' ? 'ed-item' : ''}></b>")]).toEqual([
      "ed-item",
    ]);

    // The `{class}` SHORTHAND — `attributeValue` returns it, so it is read.
    expect([...emittedClasses("<b {class}>x</b>")]).not.toContain("class");
    expect([...emittedClasses('<b {class="ed-item"}>x</b>')]).toContain("ed-item");

    // Upper and lower case on one tag, because a reader could drop just one of them.
    expect([...emittedClasses("<b class:isActive={on} class:is-on={off}></b>")].sort()).toEqual([
      "is-on",
      "isActive",
    ]);

    // A template literal with a hole is composed at runtime, so it is skipped
    // rather than reported as an unstyled `.language-${lang}` — the same policy
    // the `.ts` half documents for `className`.
    expect([...emittedClasses("<b class={`sc-pop--${size}`}></b>")]).not.toContain(
      "sc-pop--${size}",
    );

    // And the const map accepts all THREE quote styles prettier preserves.
    for (const q of ["'", '"', "`"]) {
      const src = [`const B = ${q}ed-btn ed-btn--ghost${q};`, "<b class={B}>x</b>"].join("\n");
      expect([...emittedClasses(src)].sort()).toEqual(["ed-btn", "ed-btn--ghost"]);
    }
    // …including a type annotation on the binding, which a bare
    // `\s*=\s*` does not tolerate at all.
    const typed = ['const B: string = "ed-btn";', "<b class={B}>x</b>"].join("\n");
    expect([...emittedClasses(typed)]).toContain("ed-btn");
  });

  it("CLASS_SHAPED excludes nothing the module actually emits", () => {
    // `CLASS_SHAPED` is written by hand, and a class it refuses is no longer checked at all. So it
    // is compared with what the module really emits, and not with the stylesheets, whose text also
    // has names that are no classes.
    const RUNTIME_EMITTED = /^(?:hljs-|language-|ProseMirror|is-empty)/;
    const emitted: string[] = [];
    for (const file of walkModule(".svelte", { includeServer: false }))
      emitted.push(...emittedClasses(file.source));
    for (const file of walkModule(".ts", { includeServer: false }))
      emitted.push(...assignedClasses(file.source, ".ts"));
    expect(emitted.length).toBeGreaterThan(100);
    const rejected = [...new Set(emitted)].filter(
      (t) => !RUNTIME_EMITTED.test(t) && !CLASS_SHAPED.test(t),
    );
    expect(rejected).toEqual([]);
  });

  it("assignedClasses sees all three mechanisms a .ts file can use", () => {
    const src = [
      `const ICON_CLASS = 'ed-icon';`,
      `el.className = 'ed-menu';`,
      `el.classList.add('ed-row');`,
      `svg.setAttribute('class', ICON_CLASS);`,
      `other.setAttribute('class', 'ed-opt');`,
    ].join("\n");
    expect([...assignedClasses(src, ".ts")].sort()).toEqual([
      "ed-icon",
      "ed-menu",
      "ed-opt",
      "ed-row",
    ]);
    // A value the file does not bind is skipped, not reported as a class
    // named after a variable.
    expect(assignedClasses(`el.setAttribute('class', someParam);`, ".ts").size).toBe(0);
  });

  it("the toggle rule reads a state attribute that follows a handler arrow", () => {
    // The A1 rule, end to end, on the input that defeats it. It
    // cannot be shown by mutating the module — the `.is-on` equality list
    // catches the consequence for every `ed-` control — so it is shown here
    // on the shape itself.
    const src = `<button
	class="ed-ctl"
	onclick={() => {}}
	aria-pressed={active}
></button>`;
    const tag = startTags(src, "button")[0]!.tag;
    const state = attributeValue(tag, "aria-pressed") ?? attributeValue(tag, "aria-checked");
    expect(state).toEqual({ form: "expr", value: "active" });
    expect(attributeValue(tag, "class:is-on")).toBeUndefined();
  });
});

/** A raw `<button>` or the kit's `<Button>`: every control fence reads both. */
function buttonTags(src: string): StartTag[] {
  return [...startTags(src, "button"), ...startTags(src, "Button")];
}

/**
 * The expression that puts `is-on` on a control: a `class={…}` that builds the
 * token, or the deprecated `class:is-on={…}`, so reintroducing one is still seen.
 */
function isOnExpression(tag: string): string | undefined {
  const directive = attributeValue(tag, "class:is-on");
  if (directive) return directive.value;
  const classes = attributeValue(tag, "class");
  return classes?.form === "expr" && /\bis-on\b/.test(classes.value) ? classes.value : undefined;
}

/** The classes a tag always carries: a literal `class`, or the UNCONDITIONAL string
 * entries of a `class={[…]}` (an entry behind `&&` is a toggle, not a static). */
function staticClassTokens(tag: string): string[] {
  const cls = attributeValue(tag, "class");
  if (!cls) return [];
  const lists =
    cls.form === "literal"
      ? [cls.value]
      : [...cls.value.matchAll(/(?<=[[,]\s*)'([^']*)'/g)].map((m) => m[1]!);
  return lists.flatMap((list) => list.split(/\s+/).filter(Boolean));
}

/**
 * Toggle classes that reach their button through a component's `class` prop: `<IconToggle
 * class="ed-ftgl">`. First the components whose `<button>` has `is-on` and takes its class from a
 * prop, then the `class` on their tags in every file that imports them.
 */
function propagatedToggleClasses(): { token: string; from: string; line: number }[] {
  const sources = walkModule(".svelte", { includeServer: true }).map((f) => ({
    rel: f.rel,
    source: f.source,
  }));
  // The components, by their own file name, and whether their `is-on` follows a `pressed` prop.
  const propagators = new Set<string>();
  const pressedGated = new Set<string>();
  for (const { rel, source } of sources) {
    const src = stripComments(source);
    for (const { tag } of buttonTags(src)) {
      const isOn = isOnExpression(tag);
      if (isOn === undefined) continue;
      const name = rel.slice(rel.lastIndexOf("/") + 1).replace(/\.svelte$/, "");
      if (/\bpressed\b/.test(isOn)) pressedGated.add(name);
      // The name has to BE the prop: `class: className` in the destructure, and
      // the control's class has to be built from it. A `class={SOME_CONST}` is
      // NOT a propagator: a module constant is not reachable through a prop.
      const alias = /class:\s*([A-Za-z_$][\w$]*)\s*[,=\n]/.exec(src)?.[1];
      const value = attributeValue(tag, "class")?.value ?? "";
      if (!alias || alias === "string" || !new RegExp(`\\b${alias}\\b`).test(value)) continue;
      propagators.add(name);
    }
  }
  // Half 2: the call sites.
  const out: { token: string; from: string; line: number }[] = [];
  for (const { rel, source } of sources) {
    const src = stripComments(source);
    for (const component of propagators) {
      if (!new RegExp(`import\\s+${component}\\s+from`).test(src)) continue;
      for (const { tag, line } of startTags(src, component)) {
        // Without a `pressed` it is a plain button, which needs no `.is-on` rule.
        if (pressedGated.has(component) && attributeValue(tag, "pressed") === undefined) continue;
        for (const token of (attributeValue(tag, "class")?.value ?? "").split(/\s+/)) {
          if (!token || token === "is-on" || !/^ed-/.test(token)) continue;
          out.push({ token, from: rel.slice(rel.lastIndexOf("/") + 1), line });
        }
      }
    }
  }
  return out;
}

describe("visible toggle state", () => {
  it("every aria-pressed/aria-checked control also renders is-on", () => {
    // Through `attributeValue`, so that a literal counts as well.
    const offenders: string[] = [];
    for (const path of moduleFiles(".svelte")) {
      const source = stripComments(readSource(path));
      const base = path.slice(path.lastIndexOf("/") + 1);
      // Button-ish openings only — an `<input type="checkbox">` is styled
      // by the browser's own checked rendering, and the module has none.
      for (const { tag, line } of buttonTags(source)) {
        const state = attributeValue(tag, "aria-pressed") ?? attributeValue(tag, "aria-checked");
        if (!state) continue;
        if (isOnExpression(tag) === undefined)
          offenders.push(`${base}:${line}  ${tag.replace(/\s+/g, " ")}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("every toggle class the module uses has a matching .is-on rule", () => {
    // The other half: a class on a button that toggles `is-on` needs a rule for it. DERIVED from
    // the markup, because a list covers only what somebody remembered.
    const offenders: string[] = [];
    const found: string[] = [];
    // The rule needs a body, and it must not be the one for forced colours, so the `@media` blocks
    // are removed first.
    const BASE_CSS = CSS_FILES.map(stripMediaBlocks);
    const hasRule = (token: string) =>
      BASE_CSS.some((css) =>
        new RegExp(`\\.${token}\\.is-on[^{}]*\\{[^{}]*[a-zA-Z][^{}]*\\}`).test(css),
      );
    for (const path of moduleFiles(".svelte")) {
      const source = stripComments(readSource(path));
      const base = path.slice(path.lastIndexOf("/") + 1);
      for (const { tag, line } of buttonTags(source)) {
        if (isOnExpression(tag) === undefined) continue;
        for (const token of staticClassTokens(tag)) {
          // `class={GHOST_BTN}` carries no literal, so its classes are not
          // discoverable this way; `is-on` is the toggle, not a subject.
          if (token === "is-on" || !/^ed-/.test(token)) continue;
          found.push(token);
          if (!hasRule(token))
            offenders.push(`${base}:${line}  .${token} has no .${token}.is-on rule`);
        }
      }
    }
    // …and the classes that reach a toggle button THROUGH a shared component's
    // `class` prop. See `propagatedToggleClasses` for why the literal scan above
    // is not enough on its own.
    for (const { token, from, line } of propagatedToggleClasses()) {
      found.push(token);
      if (!hasRule(token)) {
        offenders.push(`${from}:${line}  .${token} has no .${token}.is-on rule`);
      }
    }
    expect(offenders).toEqual([]);
    // Non-vacuity, and the guard against a derivation that quietly stops
    // matching: asserting the EXACT set is what makes a reader that stops
    // matching visible — a reader that stopped deriving a whole family
    // reports a clean file while every assertion still passes.
    expect([...new Set(found)].sort()).toEqual([
      "ed-clear",
      "ed-cmb",
      "ed-ftgl",
      "ed-item",
      "ed-linkcard-act",
      "ed-sw",
      "ed-tbb",
      "ed-tcell",
      "ed-trig",
    ]);
  });

  it("no stylesheet rule keys off aria-pressed/aria-checked", () => {
    // The premise of the two tests above. If this ever becomes true, the
    // class and the attribute stop being two halves of one thing and both
    // fences need rethinking rather than extending.
    for (const css of CSS_FILES) {
      expect(css).not.toMatch(/aria-(?:pressed|checked)/);
    }
  });
});

/**
 * The document paints NO focus ring, because the caret shows the focus, and the controls keep
 * theirs. Under forced colours the document has one. See docs/details/editor-styling.md.
 */
describe("the document surface paints no focus ring; controls keep theirs", () => {
  it("the prose rule suppresses the surface outline unconditionally", () => {
    const prose = readSource(resolve(process.cwd(), "src/lib/editor/editor-prose.css"));
    expect(prose).toMatch(/\.tiptap-wrap\s+\.tiptap\s*\{[^}]*outline\s*:\s*none/);
  });

  it("the chrome ring still exists, and does not cover [contenteditable]", () => {
    const chrome = readSource(resolve(process.cwd(), "src/lib/editor/editor-chrome.css"));
    const m = chrome.match(
      /\.tiptap-wrap\s*:where\(((?:[^()]|\([^()]*\))*)\)\s*:focus-visible\s*\{[^}]*outline\s*:/,
    );
    expect(m).not.toBeNull();
    expect(m![1]).not.toMatch(/\[contenteditable\]/);
    expect(m![1]).toMatch(/button/);
  });

  it("the forced-colors block still rings [contenteditable]", () => {
    // The floating module is FIVE files now (the cascade, in five parts), and
    // the forced-colors block is in the last one — so the fence names the
    // PART rather than the barrel, which is only the list of them.
    const floating = readSource(
      resolve(process.cwd(), "src/lib/editor/editor-floating-overrides.css"),
    );
    expect(floating).toMatch(/\.tiptap-wrap\s+\[contenteditable\]:focus-visible\s*[,{]/);
  });
});

describe("a component renders its own TEXT and nothing else", () => {
  // A comment that closes too EARLY turns the rest of it into visible text. The sign of it is a
  // `-->` without an opener.
  it("no component file has a comment closer with no opener", () => {
    const offenders: string[] = [];
    for (const { rel, source } of walkModule(".svelte", { includeServer: false })) {
      // Well-formed comments removed; whatever `-->` survives had no opener.
      const stripped = source.replace(/<!--[\s\S]*?-->/g, "");
      for (const m of stripped.matchAll(/-->/g)) {
        offenders.push(`${rel}:${source.slice(0, m.index).split("\n").length}`);
      }
    }
    expect(offenders, "a stray --> is template text").toEqual([]);
  });

  it("the TipWrap wrapper renders no text of its own", () => {
    // A raw snippet must return HTML for a SINGLE element — a bare text
    // node is not one, so the child is a `<span>` whose text is the
    // assertion's subject.
    const boldChild = createRawSnippet(() => ({ render: () => "<span>B</span>" }));
    // The behavioural half for the component that broke: a `TipWrap` wraps
    // nearly every control in the module, so anything it renders as text
    // appears all over the chrome.
    const instance = mount(TipWrap, {
      target: document.body,
      props: { tip: "Bold", children: boldChild },
    });
    const text = (document.body.textContent ?? "").trim();
    unmount(instance);
    expect(text, "the wrapper renders only its child").toBe("B");
  });
});

/** A region that enters the page with its text announces nothing, so it sits outside every `{#if}`. */
function expectAlwaysMountedAnnouncer(source: string) {
  const markup = source.slice(source.indexOf("</script>")).replace(/<!--[\s\S]*?-->/g, "");
  const at = markup.indexOf("<StatusAnnouncer");
  expect(at, "the message is announced").toBeGreaterThan(-1);
  const before = markup.slice(0, at).replace(/\{#snippet[\s\S]*?\{\/snippet\}/g, "");
  expect(before.match(/\{#if/g)?.length ?? 0, "from a region that is always mounted").toBe(
    before.match(/\{\/if\}/g)?.length ?? 0,
  );
}

describe("a live region announces TEXT, not the controls beside it", () => {
  // A live region is read out whole, so the buttons must be outside it.
  it("the upload status row keeps its buttons OUT of the live region", () => {
    const source = readSource(
      resolve(process.cwd(), "src/lib/editor/components/ImageStatusRow.svelte"),
    );
    // The role rides on the ANNOUNCER spans, not on the row. The row's class
    // is `IMAGE_STATUS_ROW_CLASS` (`constants.ts`) so the store's containment
    // test shares the spelling.
    const row = /<div\s+class=\{\[IMAGE_STATUS_ROW_CLASS\b[\s\S]*?>/.exec(source)?.[0] ?? "";
    expect(row, "the status row is a div").not.toBe("");
    expect(row, "the ROW is not the live region").not.toMatch(/role=/);
    expectAlwaysMountedAnnouncer(source);
    // The visible message carries no role — nothing is announced twice.
    const message = /<span class="ed-grow">/.exec(source)?.[0] ?? "";
    expect(message, "the visible message is plain text").not.toMatch(/role=/);
  });

  it("the editor's load-failure row keeps its Retry button OUT of the live region", () => {
    const source = readSource(
      resolve(process.cwd(), "src/lib/editor/components/LoadStatus.svelte"),
    ).replace(/<!--[\s\S]*?-->/g, "");
    const row = /<div class="ed-loadfail"[\s\S]*?<\/div>/.exec(source)?.[0] ?? "";
    expect(row, "the failure row is found").not.toBe("");
    // The ROW is content, not the announcement channel. The alert region is
    // mounted unconditionally below, OUTSIDE the failure gate, so the sentence
    // reaches a screen reader even though the row and its text enter the tree
    // together.
    const openTag = /<div class="ed-loadfail"[^>]*>/.exec(row)?.[0] ?? "";
    expect(openTag, "the row opening tag is found").not.toBe("");
    expect(openTag, "the ROW is not the live region").not.toMatch(/role=/);
    expect(row, "the visible message is plain text — nothing is announced twice").not.toMatch(
      /role="alert"/,
    );
    expect(row, "the message span is found").toMatch(/<span>\{names\.loadFailed\}<\/span>/);
    expectAlwaysMountedAnnouncer(source);
  });

  it("the announcer itself is two unconditional regions with nothing but the message in them", () => {
    const source = stripComments(
      readSource(resolve(process.cwd(), "src/lib/editor/components/StatusAnnouncer.svelte")),
    );
    const markup = source.slice(source.indexOf("</script>"));
    expect(markup).not.toMatch(/\{#|<button|<Button/);
    for (const role of ["status", "alert"]) {
      expect(markup).toMatch(
        new RegExp(`<span class="ed-sr-only" role="${role}" aria-atomic="true">\\{urgent \\?`),
      );
    }
  });
});

describe("an accessible name and the tip that describes it are one value", () => {
  // One string is never written twice in a tag, where only one of them would be renamed. DIFFERENT
  // strings are fine: a tip may say more than the name, or less.
  /**
   * Pairs that differ on purpose, or that this test cannot follow, each with its reason. As `file:
   * name / tip`.
   */
  const DELIBERATE_SPLITS = new Set<string>([
    // WCAG 2.5.3, the documented counter-example: a full name with a
    // deliberately shorter tip, because the close button's label has to name
    // the surface it closes.
    "FindPanel.svelte: Close find and replace / Close",
    // The proxy of a disabled trigger says more ("Text color (active)"), and still contains the
    // visible label.
    "PanelTrigger.svelte: accessibleLabel ?? label / label",
    // The tip is a prop, and `null` in a `TipWrap`, which brings its own.
    "PanelTrigger.svelte: accessibleLabel ?? label / tip",
    // Two props of the shared button. Its callers give both the same value, or no tip.
    "BubbleButton.svelte: label / dataTip",
    // The same for `IconToggle`.
    'IconToggle.svelte: TipWrap tip="tipText" / label="label"',
    // The tip says why the link cannot be opened; the name stays plain.
    'LinkForm.svelte: TipWrap tip="canOpen ? openLinkLabel : controls.openUnavailableTip" / label="openLinkLabel"',
    // `LinkPreviewCard` names the action and describes the outcome from two
    // different props, so the text-level rule cannot see through either
    // boundary; the shared component is where the pairing is expressed.
    'LinkPreviewCard.svelte: TipWrap tip="reason ?? label" / label="label"',
    // The same for the bubble's rows: the reason is in the tip.
    'ContextBubble.svelte: TipWrap tip="row.reason ?? row.label" / label="row.label"',
  ]);

  it("no tag writes one string into aria-label and data-tip twice", () => {
    // Two identical LITERALS are the duplication. Two EXPRESSIONS must be the same one, or be
    // listed above, and so must a mixed pair.
    const offenders: string[] = [];
    let compared = 0;
    for (const path of moduleFiles(".svelte")) {
      const source = stripComments(readSource(path));
      const base = path.slice(path.lastIndexOf("/") + 1);
      for (const { tag, line } of [...buttonTags(source), ...startTags(source, "a")]) {
        const label = attributeValue(tag, "aria-label");
        const tip = attributeValue(tag, "data-tip");
        if (label === undefined || tip === undefined) continue;
        compared++;
        const described = `${base}: ${label.value} / ${tip.value}`;
        if (label.form === "expr" && tip.form === "expr") {
          // The convention: ONE expression on both. Same expression is
          // the good case, and it is what the `{@const}` sites all do.
          if (label.value !== tip.value && !DELIBERATE_SPLITS.has(described))
            offenders.push(`${base}:${line}  ${described}`);
          continue;
        }
        // Two different LITERALS is the allowed case (WCAG 2.5.3), not a
        // finding. Identical ones are the drift this fence was written for.
        if (label.form === "literal" && tip.form === "literal") {
          if (label.value === tip.value) offenders.push(`${base}:${line}  ${described}`);
          continue;
        }
        // Mixed: undecidable textually, so treated as a split and stated.
        if (!DELIBERATE_SPLITS.has(described)) offenders.push(`${base}:${line}  ${described}`);
      }
    }
    expect(offenders).toEqual([]);
    // A reader that found nothing would pass. The number may go DOWN when controls are merged into
    // a shared component.
    expect(compared).toBeGreaterThanOrEqual(6);
  });

  it("a TipWrap proxy names the same control its child names", () => {
    // A `TipWrap`'s `label` IS the name of the control in it, so here the two must MATCH. Compared
    // with the first `aria-label` or `label` inside the wrapper.
    const offenders: string[] = [];
    let compared = 0;
    for (const path of moduleFiles(".svelte")) {
      const source = stripComments(readSource(path));
      const base = path.slice(path.lastIndexOf("/") + 1);
      for (const tag of startTags(source, "TipWrap")) {
        const label = attributeValue(tag.tag, "label");
        if (label === undefined) continue;
        const body = elementBody(source, tag);
        // Self-closing, or a child this fence cannot name: nothing to
        // compare, and the non-vacuity count below is what notices.
        if (body === null) continue;
        const child = [...buttonTags(body), ...startTags(body, "BubbleButton")]
          .map((t) => attributeValue(t.tag, "aria-label") ?? attributeValue(t.tag, "label"))
          .find((v) => v !== undefined);
        if (child === undefined) continue;
        compared++;
        const described = `${base}: TipWrap label="${label.value}" / child="${child.value}"`;
        if (label.form !== child.form) {
          offenders.push(
            `${described}  (mixed spellings — one side is a literal, which is the drift)`,
          );
          continue;
        }
        if (label.value !== child.value) offenders.push(described);
      }
    }
    expect(offenders).toEqual([]);
    // Every `TipWrap` was paired. May go down, as above.
    expect(compared, "every TipWrap label is paired with its child").toBeGreaterThanOrEqual(4);
  });

  it("a TipWrap does not write ONE string into its own tip and label", () => {
    // A `TipWrap`'s own `tip` and `label`: while the control is disabled both land on ONE element.
    // They are the same value, or listed above.
    const offenders: string[] = [];
    let compared = 0;
    for (const path of moduleFiles(".svelte")) {
      const source = stripComments(readSource(path));
      const base = path.slice(path.lastIndexOf("/") + 1);
      for (const tag of startTags(source, "TipWrap")) {
        const tip = attributeValue(tag.tag, "tip");
        const label = attributeValue(tag.tag, "label");
        // Either prop alone is legitimate: a `TipWrap` with no `label` falls
        // back to its tip, and that is one value read twice INSIDE the
        // component rather than written twice here.
        if (tip === undefined || label === undefined) continue;
        compared++;
        // Keyed the SAME shape as the entries above — the filename, then the
        // two values — so one list serves both rules and a reader does not
        // have to know which rule an exemption belongs to.
        const described = `${base}: TipWrap tip="${tip.value}" / label="${label.value}"`;
        // One list for both rules.
        if (DELIBERATE_SPLITS.has(described)) continue;
        // Mixed is undecidable textually and is the drift: one side is a
        // literal the other has to be maintained beside.
        if (tip.form !== label.form) {
          offenders.push(`${described}  (mixed spellings)`);
          continue;
        }
        if (tip.value !== label.value) offenders.push(described);
      }
    }
    expect(offenders).toEqual([]);
    // Non-vacuity: a fence that compares nothing passes. The find bar's two
    // replace buttons are the pair this was written for, so the floor is 2.
    expect(compared, "TipWraps carrying both a tip and a label").toBeGreaterThanOrEqual(2);
  });
});

describe("every emitted class is styled by the module", () => {
  it("finds a class in the markup with no rule in any module stylesheet", () => {
    // Every emitted class has a rule. One without shows nothing and fails no other test, and it
    // must not depend on the host's CSS. `.svelte` AND `.ts`, which builds the code block and the
    // slash popup.
    const offenders: string[] = [];
    let found = 0;
    for (const ext of [".svelte", ".ts"] as const) {
      for (const path of moduleFiles(ext)) {
        const source = ext === ".svelte" ? stripComments(readSource(path)) : readSource(path);
        const base = path.slice(path.lastIndexOf("/") + 1);
        // Styled by the component itself.
        const own = ext === ".svelte" ? componentScopedClasses(source) : new Set<string>();
        for (const token of assignedClasses(source, ext)) {
          if (!own.has(token) && !definesClass(token)) offenders.push(`${base}: .${token}`);
          found++;
        }
      }
    }
    expect(offenders).toEqual([]);
    // Non-vacuity across BOTH halves: a `class` attribute in markup and a
    // `className`/`classList`/`setAttribute` assignment in a `.ts` file.
    // The floor is above the `.svelte` half on its own, so narrowing the
    // `.ts` extractor back to one mechanism would fail here.
    expect(found).toBeGreaterThan(100);
    // …and the `.ts` half by name, since a count could be met by markup alone.
    expect(
      assignedClasses(
        readSource(resolve(process.cwd(), "src/lib/editor/code-block-view.svelte.ts")),
        ".ts",
      ),
    ).toContain("code-lang-btn");
  });
});

describe("the ARIA-NESTING reader", () => {
  // The reader is in `a11y-nesting.ts`, shared by three tests. This proves that it fires, and that
  // it stays quiet on correct markup.
  it("FIRES on a generic box between a composite and its widgets", () => {
    // The mutation that must break the fence. Dropping the `role="none"` below
    // is exactly the defect this reader exists to name — it is what
    // `ContextBubble`'s action row had while `TableHandles`, using the same
    // `BubbleShell` and the same `BubbleButton`s, had it right.
    const bad = document.createElement("div");
    bad.innerHTML =
      '<div role="toolbar" aria-label="Editor actions">' +
      '<div class="ed-row">' +
      '<button class="ed-cmb">Bold</button>' +
      '<span role="button" class="ed-tbc">Link</span>' +
      "</div></div>";
    expect(a11yNestingOffenders(bad)).toEqual([
      "toolbar → (no role) → button.ed-cmb",
      "toolbar → (no role) → span.ed-tbc",
    ]);
  });

  it('tells an ABSENT role apart from an explicit role="generic"', () => {
    // The two shapes are the same DEFECT and different REPAIRS, and a reader
    // that printed `generic` for both left a reader of the failure output
    // unable to tell which one they had: an element that says nothing, or an
    // element that says `generic` on purpose.
    const absent = document.createElement("div");
    absent.innerHTML =
      '<div role="toolbar" aria-label="Editor actions">' +
      '<div class="ed-row"><button class="ed-cmb">Bold</button></div></div>';
    const explicit = document.createElement("div");
    explicit.innerHTML =
      '<div role="toolbar" aria-label="Editor actions">' +
      '<div class="ed-row" role="generic"><button class="ed-cmb">Bold</button></div></div>';
    expect(a11yNestingOffenders(absent)[0]).toContain("(no role)");
    expect(a11yNestingOffenders(explicit)[0]).toContain("generic");
    expect(a11yNestingOffenders(absent)[0]).not.toBe(a11yNestingOffenders(explicit)[0]);
  });

  it("stays quiet on the repaired shape", () => {
    // A reader that reports everything is a fence nobody keeps, and one
    // trusted once stops being checked. If the fix did not satisfy this, the
    // repair and the fence would disagree — and the fence would win.
    const good = document.createElement("div");
    good.innerHTML =
      '<div role="toolbar" aria-label="Editor actions">' +
      '<div class="ed-row" role="none">' +
      '<button class="ed-cmb">Bold</button>' +
      '<span role="button" class="ed-tbc">Link</span>' +
      "</div></div>";
    expect(a11yNestingOffenders(good)).toEqual([]);
  });

  it("reads a REAL rendered component, not only hand-built markup", () => {
    // `Swatches` is the case `editor-accessibility.md` records as fixed, and
    // it needs no store. Mounting it proves the reader works on a tree Svelte
    // built — a reader exercised only on `innerHTML` could be blind to
    // whatever a real render does.
    const target = document.createElement("div");
    document.body.appendChild(target);
    mount(Swatches, {
      target,
      props: {
        colors: ["#ff0000", "#00ff00"],
        current: "#ff0000",
        pick: () => {},
        groupLabel: "Text colour",
      },
    });
    try {
      expect(
        a11yNestingIsExercised(target),
        "the probe really rendered a composite that owns widgets",
      ).toBe(true);
      expect(a11yNestingOffenders(target)).toEqual([]);
    } finally {
      target.remove();
    }
  });

  it('does not flag a role="group" bridge, which is what a group is FOR', () => {
    // A named group between a toolbar and its buttons is correct.
    const ok = document.createElement("div");
    ok.innerHTML =
      '<div role="toolbar" aria-label="Editor actions">' +
      '<div role="group" aria-label="danger"><button class="ed-cmb">Bold</button></div>' +
      "</div>";
    expect(a11yNestingOffenders(ok)).toEqual([]);
  });
});

describe("no form field re-spells the no-autocorrect block", () => {
  // Every text field takes its attributes from one of the two shared sets; without them a phone
  // types `Https://`. `TextField.svelte` applies them for every form.
  const FIELD_OWNER = "TextField.svelte";
  it("finds an <input> that hand-writes any of the four attributes", () => {
    const offenders: string[] = [];
    let spread = 0;
    // `moduleFiles` + `process.cwd()`, the same walker the other three
    // fences in this file use — NOT `__dirname`, which is not defined the
    // way this file's other fences assume under vitest's transform.
    for (const path of moduleFiles(".svelte")) {
      const name = path.slice(path.lastIndexOf("/") + 1);
      const src = readSource(path)
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^[^\S\n]*\/\/.*$/gm, "");
      for (const m of src.matchAll(/<[Ii]nput\b[\s\S]*?\/>/g)) {
        const tag = m[0];
        // Count the spread form for the non-vacuity assert BELOW, but do
        // NOT skip the attribute check: a tag that spreads the block AND
        // hand-writes one attribute is the exact drift this fence is
        // for, and an early `continue` here made it pass silently.
        if (/\{\.\.\.(?:PLAIN_TEXT|PROSE)_INPUT_ATTRS\}/.test(tag) || name === FIELD_OWNER)
          spread++;
        for (const attr of ["autocomplete", "autocapitalize", "autocorrect", "spellcheck"]) {
          if (new RegExp(`\\b${attr}=`).test(tag)) {
            offenders.push(`${name}: a hand-written ${attr}=`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);

    // Three shapes count: an `<input>` that spreads a set, `TextField`'s own, and a `<TextField>`
    // that is given one.
    const attributeOwners = [
      ...moduleFiles(".svelte").flatMap((path) => {
        const src = readSource(path)
          .replace(/<!--[\s\S]*?-->/g, "")
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/^[^\S\n]*\/\/.*$/gm, "");
        return [
          // (1) direct spread on an `<input>`, plus (2) the owner's own
          // parameterised spread — both counted above as `spread`.
          ...(src.match(/<[Ii]nput\b[\s\S]*?\/>/g) ?? [])
            .filter((t) => /\{\.\.\.(?:PLAIN_TEXT|PROSE)_INPUT_ATTRS|\{\.\.\.attrs\}/.test(t))
            .map(() => "input"),
          // (3) the constant handed to `TextField`.
          ...(src.match(/<TextField\b[\s\S]*?\/>/g) ?? [])
            .filter((t) => /attrs=\{(?:PLAIN_TEXT|PROSE)_INPUT_ATTRS\}/.test(t))
            .map(() => "textfield"),
        ];
      }),
    ];
    // Non-vacuity: the fence has to be seeing the spread form, or a
    // narrowing of the `<input` match would pass silently.
    expect(spread).toBeGreaterThanOrEqual(1);
    // …and shape 3 must be represented, since it is what `FindPanel` now
    // does and the form that finally has real `<label>` elements for its
    // fields. One is `FindPanel`'s replace half; the other is the find half.
    expect(
      attributeOwners.filter((k) => k === "textfield").length,
      "TextField callers hand it the shared attribute set",
    ).toBeGreaterThanOrEqual(2);
  });

  it("the two blocks differ only in spellcheck, and the prose one keeps autocorrect", () => {
    // `ImageForm`'s alt text is the only prose field: a red squiggle under a
    // sentence is noise, but an alt-text AUTOCORRECTION is still wrong — so
    // the variant re-declares `spellcheck` over the plain block rather than
    // being a second full spelling that can drift on any of the other three.
    expect(PROSE_INPUT_ATTRS.spellcheck).toBe("true");
    expect(PLAIN_TEXT_INPUT_ATTRS.spellcheck).toBe("false");
    for (const key of ["autocomplete", "autocapitalize", "autocorrect"] as const) {
      expect(PROSE_INPUT_ATTRS[key]).toBe(PLAIN_TEXT_INPUT_ATTRS[key]);
    }
  });
});

describe("a trigger's aria-haspopup is the role its panel renders", () => {
  // Where an `aria-haspopup` may legally be written. Two mechanisms, because
  // the module builds some surfaces in markup and some in `.ts`, and a fence
  // that walked only one of them was the "read one spelling" shape this file
  // already has three of.
  type HasPopupSite = { file: string; line: number; expr: string | null; value: string | null };

  function hasPopupSites(): HasPopupSite[] {
    const out: HasPopupSite[] = [];
    for (const ext of [".svelte", ".ts"] as const) {
      for (const path of moduleFiles(ext)) {
        const source = readSource(path);
        const file = path.slice(path.lastIndexOf("/") + 1);
        if (ext === ".svelte") {
          for (const { tag, line } of startTags(stripComments(source), "*")) {
            const attr = attributeValue(tag, "aria-haspopup");
            if (attr)
              out.push({
                file,
                line,
                expr: attr.form === "expr" ? attr.value : null,
                value: attr.form === "literal" ? attr.value : null,
              });
          }
        } else {
          // The imperative spelling: `el.setAttribute('aria-haspopup', v)`.
          for (const m of source.matchAll(/setAttribute\(\s*'aria-haspopup'\s*,\s*([^)]*)\)/g)) {
            const arg = m[1]!.trim();
            out.push({
              file,
              line: countNewlines(source, 0, m.index) + 1,
              expr: /^'/.test(arg) ? null : arg,
              value: /^'([^']*)'$/.exec(arg)?.[1] ?? null,
            });
          }
        }
      }
    }
    return out;
  }

  it("no trigger derives its popup kind from a name list", () => {
    // A trigger promises the role that its panel renders. A literal is fine; a computed one has to
    // come from `menuPanelRole`, which the panel asks too.
    const offenders: string[] = [];
    const seen = new Set<string>();
    for (const site of hasPopupSites()) {
      if (site.expr === null) continue;
      const expr = site.expr;
      // `PanelTrigger`'s parameter: the caller names the role, and it renders the panel as well.
      if (/^(haspopup|menuPanelRole\(.+\))$/.test(expr)) {
        seen.add(site.file);
        continue;
      }
      offenders.push(`${site.file}:${site.line}  aria-haspopup={${expr}}`);
    }
    expect(offenders).toEqual([]);
    // The reader sees the parameter form.
    expect(seen.size, "no aria-haspopup is derived from menuPanelRole").toBeGreaterThan(0);
  });

  it("every literal aria-haspopup is on the register, and the register is current", () => {
    // Every literal, and why it cannot be wrong. One that is not listed fails, also when it is set
    // with `setAttribute`.
    const register: Record<string, string> = {
      "code-block-view.svelte.ts": "code-language trigger — the list it opens is role='listbox'",
    };
    const literals = hasPopupSites().filter((s) => s.value !== null);
    expect(
      literals.map((s) => s.file).sort(),
      "every literal aria-haspopup must be justified in the register beside this test",
    ).toEqual(Object.keys(register).sort());
    for (const site of literals) expect(register[site.file], site.file).toBeTruthy();
    // Non-vacuity: the fence has to be seeing the `.ts` mechanism at all, or
    // the register above is a list of nothing.
    expect(literals.map((s) => s.file)).toContain("code-block-view.svelte.ts");
  });

  it("the code-language trigger's promise matches the list it opens", () => {
    // The one literal that is about ANOTHER element, so both sides are read.
    const source = readSource(resolve(process.cwd(), "src/lib/editor/code-block-view.svelte.ts"));
    const menu = readSource(
      resolve(process.cwd(), "src/lib/editor/components/CodeLanguageMenu.svelte"),
    );
    const haspopup = source.match(/setAttribute\(\s*'aria-haspopup'\s*,\s*'([^']*)'\s*\)/)?.[1];
    const role = menu.match(/class="code-lang-list"\s+role="([^"]*)"/)?.[1];
    expect(haspopup, "the code-language trigger declares aria-haspopup").toBeTruthy();
    expect(haspopup).toBe(role);
  });

  it("the panel's role and the trigger's promise both read the single source", () => {
    // The CALLS, because the result is the same for an expression that works it out again.
    const offenders: string[] = [];
    const menuPanel = readSource(
      resolve(process.cwd(), "src/lib/editor/components/MenuPanel.svelte"),
    );
    for (const { tag, line } of startTags(stripComments(menuPanel), "*")) {
      const role = attributeValue(tag, "role");
      if (role?.form !== "expr") continue;
      if (!/^menuPanelRole\(/.test(role.value))
        offenders.push(`MenuPanel.svelte:${line}  role={${role.value}}`);
    }
    // Comments stripped, or the prose that explains this rule quotes
    // `menuPanelRole(<its own item count>)` and the fence reads its own
    // documentation as a third call site.
    const toolbar = stripComments(
      readSource(resolve(process.cwd(), "src/lib/editor/components/Toolbar.svelte")),
    );
    // Every `toolDropdown` call site that promises a popup kind must pass it
    // from `menuPanelRole(<its own item count>)`, and a count of zero or
    // an empty argument is the failure the two share.
    const counts = [...toolbar.matchAll(/menuPanelRole\(([^)]*)\)/g)].map((m) => m[1]!.trim());
    expect(counts.sort(), "each MenuPanel trigger passes its own item count").toEqual([
      "toolbar.alignItems.length",
      "toolbar.blockTypeItems.length",
    ]);
    expect(offenders).toEqual([]);
  });
});

/**
 * `aria-pressed` and `is-on` are written together, in the shared components only, so that they
 * cannot carry two values. A new one elsewhere is a mistake or a new family.
 */
describe("aria-pressed is written by the shared components, not by hand", () => {
  /** Where the mirror lives: each renders `aria-pressed` from one `pressed`. */
  const OWNERS = new Set([
    "components/TipWrap.svelte",
    "components/IconToggle.svelte",
    "components/BubbleButton.svelte",
    // The link card draws its own rows, so it is a family of its own.
    "components/LinkPreviewCard.svelte",
  ]);

  it("no other component writes aria-pressed", () => {
    const offenders: string[] = [];
    for (const { rel, source } of walkModule([".svelte"], { includeServer: false })) {
      if (OWNERS.has(rel)) continue;
      const code = stripComments(source);
      for (const [i, raw] of code.split("\n").entries()) {
        if (/\baria-pressed\b/.test(raw)) offenders.push(`${rel}:${i + 1}: ${raw.trim()}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("each owner writes it exactly once, from a `pressed` prop", () => {
    // Each owner still renders it, from its `pressed` prop. `TipWrap` does so only for a disabled
    // control.
    for (const rel of OWNERS) {
      const file = walkModule([".svelte"], { includeServer: false }).find((f) => f.rel === rel);
      expect(file, `${rel} is walked`).toBeTruthy();
      const code = stripComments(file!.source);
      const writes = code
        .split("\n")
        .filter((l) => /\baria-pressed=\{[^}]*\bpressed\b[^}]*\}/.test(l));
      expect(writes, `${rel} emits aria-pressed from pressed`).toHaveLength(1);
    }
  });
});

/**
 * **A live region must not mount together with its text, or nothing is announced.** So each is
 * always there, and only its text comes and goes.
 */
describe("live regions stay always-mounted", () => {
  // That a region is outside every `{#if}` cannot be checked here: these readers see one tag at a
  // time.

  it("every roving panel names its focus-on-open through PanelShell", () => {
    // The focus on open belongs to `PanelShell`. A panel with an `$effect` of its own would work,
    // so only its source shows it.
    const panels = [
      { rel: "components/MenuPanel.svelte", note: "blockType/align" },
      { rel: "components/PalettePanel.svelte", note: "color/highlight" },
      { rel: "components/TableGrid.svelte", note: "insert table" },
    ];
    for (const { rel, note } of panels) {
      const file = walkModule([".svelte"], { includeServer: false }).find((f) => f.rel === rel);
      expect(file, `${rel} is walked`).toBeTruthy();
      const code = stripComments(file!.source);
      // `{focusSelector}` (the shorthand) is the other valid spelling: a panel
      // whose selector depends on its CONTENT — `MenuPanel` falls back to the
      // first row when the active key is not in the list — names a derived
      // rather than a constant, and the fence is about the prop being set.
      expect(code, `${note} names its selector on PanelShell`).toMatch(
        /<PanelShell[\s\S]*?(focusSelector=|\{focusSelector\})/,
      );
      // …and does not keep the private copy the extraction removed.
      expect(code, `${note} does not call focusPanelOnOpen itself`).not.toMatch(
        /focusPanelOnOpen\s*\(/,
      );
      expect(code, `${note} keeps no private root binding for it`).not.toMatch(
        /let\s+rootEl\s*=\s*\$state/,
      );
    }

    // The shell owns it, and owns it for the `focusKey` reason the palette
    // needs: a slot swap that keeps the element mounted must re-drive focus.
    const shell = walkModule([".svelte"], { includeServer: false }).find(
      (f) => f.rel === "components/PanelShell.svelte",
    );
    expect(shell, "PanelShell.svelte is walked").toBeTruthy();
    const shellCode = stripComments(shell!.source);
    expect(shellCode, "the shell runs the effect").toMatch(
      /\$effect\s*\(\s*\(\)\s*=>\s*\{[\s\S]*?focusPanelOnOpen\(/,
    );
    expect(shellCode, "and the effect re-runs on focusKey").toMatch(/track\(focusKey\);/);
    // The palette is the panel the key exists for; without it the swap
    // re-renders the same focused swatch and the keyboard user is dropped.
    const palette = stripComments(
      walkModule([".svelte"], { includeServer: false }).find(
        (f) => f.rel === "components/PalettePanel.svelte",
      )!.source,
    );
    expect(palette, "PalettePanel passes focusKey").toMatch(/focusKey=/);
  });

  it("the shared LiveRegion renders a role-less span, and every announcer reaches one", () => {
    // The region is a `<span>` without a role, so it cannot be the menu itself. It also has to
    // render its `aria-live`.
    const live = walkModule([".svelte"], { includeServer: false }).find(
      (f) => f.rel === "components/LiveRegion.svelte",
    );
    expect(live, "LiveRegion.svelte is walked").toBeTruthy();
    const liveCode = stripComments(live!.source);
    const region = startTags(liveCode, "span").find((t) => t.tag.includes("aria-live"));
    expect(region, "LiveRegion renders a span").toBeTruthy();
    expect(region!.tag).not.toContain('role="menu"');
    expect(region!.tag, "the region carries no role of its own").not.toMatch(/\brole=/);
    expect(region!.tag, "and it is atomic, so a replacement re-announces").toMatch(
      /aria-atomic="true"/,
    );

    // `TableGrid` owns its announcement itself, so it must use the shared
    // region. `MenuPanel` no longer renders one at all: its announcement goes
    // through `panel.announce`, whose single always-mounted reader is the
    // shell — the only shape that can reach a panel that OPENED empty.
    const tableGrid = walkModule([".svelte"], { includeServer: false }).find(
      (f) => f.rel === "components/TableGrid.svelte",
    );
    expect(tableGrid, "TableGrid.svelte is walked").toBeTruthy();
    expect(stripComments(tableGrid!.source), "TableGrid uses the shared region").toMatch(
      /<LiveRegion\b/,
    );
    expect(
      startTags(stripComments(tableGrid!.source), "span").filter((t) =>
        t.tag.includes("aria-live"),
      ),
      "TableGrid has no region of its own left",
    ).toEqual([]);

    const menu = walkModule([".svelte"], { includeServer: false }).find(
      (f) => f.rel === "components/MenuPanel.svelte",
    );
    expect(menu, "MenuPanel.svelte is walked").toBeTruthy();
    const menuCode = stripComments(menu!.source);
    expect(menuCode, "MenuPanel announces through the store").toMatch(/panel\.announce\(/);
    expect(
      startTags(menuCode, "span").filter((t) => t.tag.includes("aria-live")),
      "MenuPanel keeps no region of its own",
    ).toEqual([]);

    // …and the store's channel has exactly one reader, which is why it can be
    // always-mounted: a region rendered by the panel dies with the panel.
    const editor = walkModule([".svelte"], { includeServer: false }).find(
      (f) => f.rel === "Editor.svelte",
    );
    expect(editor, "Editor.svelte is walked").toBeTruthy();
    expect(stripComments(editor!.source), "the shell renders the panel channel").toMatch(
      /<LiveRegion\s+message=\{panel\.liveMessage\}/,
    );
  });
});
