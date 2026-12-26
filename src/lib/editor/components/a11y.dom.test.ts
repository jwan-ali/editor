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
import { createFormIds } from "../state/form-ids.svelte";
import { PLAIN_TEXT_INPUT_ATTRS, PROSE_INPUT_ATTRS } from "../constants";
import type { Component } from "svelte";
import Swatches from "./Swatches.svelte";
import TipWrap from "./TipWrap.svelte";
import { a11yNestingIsExercised, a11yNestingOffenders } from "../testing/a11y-nesting";
import { readSource } from "../testing/read-source";

/**
 * Two module-wide invariants that are cheap to break and invisible when broken.
 *
 * **1. An `aria-pressed` / `aria-checked` a sighted user cannot see is half an
 * implementation.** The module expresses every on/off state as a `class:is-on`,
 * and NO stylesheet rule keys off the ARIA attribute — so a control that sets
 * one without the class announces its state to assistive tech and shows nothing.
 *
 * **2. `createFormIds` is a supported rewire seam with an untested contract.**
 * `internals.ts` exports it precisely because it is the module's
 * hydration-safe id allocator, and its whole safety argument is two lines of
 * behaviour: `uid === null` before mount so the attribute is OMITTED on the
 * server instead of rendering `id="undefined"`, and a unique, monotonic
 * counter per instance so two co-mounted editors cannot collide. A host that
 * hand-rolled a replacement gets neither guarantee, and nothing failed.
 */

/**
 * Paths of every module file with the given extension — the shared walker
 * (`fence-blank.ts`), which also settles the `server/` policy once for the
 * whole module. This fence reads `server/` because the Word importer emits
 * markup through the same helpers and a class it invents has to be styled too.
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

/**
 * Blank every `@media` block, keeping the text in place.
 *
 * The implementation lives in `fence-blank.ts` — two fences need it, and two
 * copies of one scanner is two answers to one question.
 *
 * Brace-matched rather than regex-matched, so a nested block (an `@media`
 * inside an `@supports`, a brace inside a `url()` in a declaration) cannot end
 * the strip early — the failure mode of `/@media[^{]*\{[\s\S]*?\}/`, which
 * stops at the FIRST closing brace and leaves the rest of the block in place.
 * See docs/details/editor-audit-lessons.md.
 */
const stripMediaBlocks = sharedStripMediaBlocks;

/** Every stylesheet the module can style its own markup with — the same set,
 * joined with every `@media` block removed, because the question this string
 * answers is "does an UNCONDITIONAL rule style this?", not "does any rule
 * mention this class somewhere". See {@link definesClass}. */
const ALL_STYLESHEETS = CSS_FILES.map(stripMediaBlocks).join("\n");

/**
 * Does any rule in these stylesheets SELECT this class?
 *
 * A substring test (`css.includes('.ed-sw')`) also answers yes for `.ed-swatch`,
 * so a rename that leaves a stale rule behind reads as "still styled" — which is
 * the exact failure this fence exists to catch. The trailing boundary is what
 * makes it a class test rather than a text search.
 *
 * This is the WHOLE check, and there is deliberately no second, weaker one
 * beside it: an `ALL_STYLESHEETS.includes('.' + token)` guard could not fail,
 * because a regex match for `\.token` implies the substring is present, so it
 * could only ever push a duplicate of the offender two lines above. A guard
 * that cannot fail is worse than no guard — it reads like coverage and is not.
 *
 * **Media blocks are stripped, and that is a fix rather than tidiness:** a class
 * whose ONLY rule lives inside `@media print` or `@media (forced-colors: active)`
 * would count as styled, and the fence would stay green.
 * See docs/details/editor-styling.md.
 */
function definesClass(token: string): boolean {
  // A `ui-` class is the kit's, and its `tokens.css` has to define it.
  const css = token.startsWith("ui-") ? KIT_TOKENS_CSS : ALL_STYLESHEETS;
  return new RegExp(`\\.${token}(?![a-zA-Z0-9_-])`).test(css);
}

/**
 * Classes a component's OWN `<style>` block defines.
 *
 * Svelte compiles scoped styles to `.token.svelte-hash`, so a class styled
 * there never appears in the module stylesheets — and the class-existence fence
 * would otherwise report every one of them. An exemption keyed on
 * `if (base === 'SlashCommandList.svelte') continue` is by FILENAME with no
 * bound: the day a second component grows a `<style>`, the class is skipped in
 * silence.
 *
 * This reads the block instead, so the exemption is exactly "styled by its own
 * component" and a new unstyled class in that file is still an offender.
 * `:global(.x)` counts — the scope hash is not applied to it, and the name is
 * still one the component puts on the DOM.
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
 * A token that could be a class name in this module: one identifier carrying one
 * of the module's own class-name prefixes.
 *
 * Derived from what the stylesheets actually define, and FENCED by the sibling
 * test below — the list was written by hand with four prefixes and was already
 * wrong about `is-on`, which is on half the module's controls. So the vocabulary
 * is checked against the CSS rather than trusted.
 *
 * `tiptap-` and `code-` are here because they are MODULE classes, not framework
 * ones: `.tiptap-wrap` is this module's own root (four stylesheets key tokens and
 * the scope contract off it), and `.code-block-node` is its code-block NodeView
 * root. Only `hljs-*` is absent — those are lowlight's, at runtime, and every one
 * is a third-party palette name.
 *
 * This list is a fence, not a convention: see the sibling test that derives the
 * module's own emitted vocabulary and fails on anything this excludes.
 */
const CLASS_SHAPED = /^(?:ed|tbl|sc|code-lang|is|tiptap|code|ui)-[\w-]+$/;

/**
 * The class names a component can actually put on the DOM.
 *
 * Two Svelte forms have to be unwrapped, or the fence reads Svelte syntax as
 * class names (`class="tiptap-wrap {a ? 'tiptap-view' : 'tiptap-edit'}"` would
 * yield `.?`, `.:` and `.'tiptap-view'`):
 *   - `class="a {expr}"` — bare tokens OUTSIDE the braces, plus every quoted
 *     literal INSIDE them, since either can end up on the node.
 *   - `class:foo={expr}` — a toggle, so the emitted class is `foo` and the
 *     expression is not a name at all.
 *
 * The unwrap once read as "the match array's group 1" and was not: `[, lit]`
 * destructures the MatchArray, so `lit` IS group 1 — a string — and `lit[1]`
 * is its second CHARACTER. Every interpolated class was then extracted as its
 * own second letter (`'tiptap-view'` → `i`). See docs/details/editor-testing.md.
 */
function emittedClasses(source: string): Set<string> {
  const out = new Set<string>();
  const add = (value: string) => {
    for (const token of value.split(/\s+/)) if (token) out.add(token);
  };
  /**
   * Class names among the string literals in an EXPRESSION — the ternary
   * branches, the two halves of a concatenation.
   *
   * **Filtered, not raw, and the filter is the finding.** A class attribute's
   * expression contains string literals that are not class names — comparison
   * operands, ids, labels — and a reader that cannot tell them apart reports
   * every one of them, which is a fence nobody keeps. So a literal must look
   * like a class name to be read as one, using the SAME `CLASS_SHAPED` test:
   * one token, carrying one of the module's own class-name prefixes. Every class
   * in the module's four stylesheets does, and a class with a typo in it is a
   * typo IN a prefixed name — which is the case this fence exists for.
   *
   * The cost, stated rather than hidden: an unprefixed class name emitted
   * through a `class={expr}` would not be caught here, though it would still
   * be caught through a literal `class="…"`, which stays unfiltered because
   * there is no expression to disambiguate.
   *
   * A template literal is deliberately NOT read at all: a value carrying a hole
   * is composed at runtime and is not a checkable class name, the same policy
   * the `.ts` half already applies to `className = lang ? `language-${lang}` : ''`.
   */
  const addExprLiterals = (expr: string) => {
    for (const m of expr.matchAll(/'([^']+)'|"([^"]+)"/g)) {
      // Split first, test every token: a literal can be a CLASS LIST
      // (`class={"ed-item" + (on ? " is-on" : "")}`), and `CLASS_SHAPED` is a
      // single-token test — so `" is-on"` has to be split before it can be
      // recognised, and `all`-shaped so one stray word does not silently drop a
      // real class beside it.
      const tokens = (m[1] ?? m[2])!.split(/\s+/).filter(Boolean);
      if (tokens.length && tokens.every((t) => CLASS_SHAPED.test(t))) add(tokens.join(" "));
    }
  };
  /** Module-scope consts whose value is a class list, so a bare identifier at a
   *  `class=` use site resolves to the ONE named value instead of its letters
   *  (`FindPanel`'s `GHOST_BTN`, applied through `class={GHOST_BTN}`). Double
   *  quotes and backticks are accepted because prettier keeps whichever the
   *  author wrote. */
  const consts = new Map(
    [
      ...source.matchAll(
        /^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:'([^']*)'|"([^"]*)"|`([^`]*)`)/gm,
      ),
    ].map((m) => [m[1], m[2] ?? m[3] ?? m[4] ?? ""] as const),
  );

  // The `class` ATTRIBUTE, in every Svelte spelling, read through the two
  // helpers this file already proves further down: `startTags` walks to the
  // tag's REAL `>` (a `>` inside a quoted value or a `{…}` handler does not end
  // it) and `attributeValue` returns `class="…"`, `class={expr}` and the bare
  // `{class}` shorthand alike, brace- and quote-aware and across newlines.
  //
  // The hand-typed regexes this replaced read the QUOTED form, a lowercase
  // `class:` toggle and a bare IDENTIFIER, and nothing else — so
  // `class={compact ? 'ed-form--compact' : 'ed-form--link'}` (LinkForm) was
  // invisible, and `ed-form--link` reached the DOM with no fence on it. This is
  // the shape a fence takes when it reads ONE SPELLING of a construct the
  // module uses more than one way.
  // See docs/details/editor-audit-lessons.md.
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
    // `class:name` DIRECTIVES, off the same tags. `[A-Za-z]` because the old
    // hand-typed pattern was `[a-z]`, so a component that reached for a
    // capitalised toggle name (`class:isActive={…}`) was unwatched — and the
    // stylesheets cannot distinguish the two either, which is why this is
    // shape-based rather than name-based.
    for (const m of tag.matchAll(/\bclass:([A-Za-z][\w-]*)\s*=/g)) out.add(m[1]!);
  }
  // Two more `.svelte` emission forms, both verified blind against the patterns
  // above before being added here, and both still needed — NEITHER can appear in
  // a `class` attribute at all, which is why routing the attribute through
  // `attributeValue` does not subsume them.
  //
  // 1. `extraClass="…"` — how `PanelShell`'s `ed-panel--menu`/`--find`/`--pal`/
  //    `--table` all ship. The class attribute pattern is `\bclass`, and in
  //    `extraClass` the `C` is capital, so it does not match.
  // 2. A string argument to a component or snippet invocation
  //    (`toolDropdown(…, 'ed-trig--label')`), which is how a modifier reaches the
  //    DOM without appearing in any attribute.
  //
  // Each is STRUCTURAL rather than a name list, so a further emission form is a
  // deliberate addition here rather than something this reader guesses at. The
  // risk of #2 is over-matching — a string argument to any call is not a class —
  // so it is deliberately narrow: only a `class`-shaped token in a position that
  // is a call argument, and only for the two invocation names this module uses
  // to pass a class through.
  //
  // The pattern accepts the bare and braced-LITERAL forms and nothing else —
  // which is why `ContextBubble`'s `extraClass={showCard ? 'ed-bubble--card' :
  // ''}` was the one `ed-bubble*` modifier the fence could not see, carrying
  // the load-bearing `padding: 0` that hides the card's chrome. So the arm is
  // matched STRUCTURALLY: every quoted string inside the `{…}` is collected,
  // and the empty branch contributes nothing rather than a false positive.
  //
  // Routed through `addExprLiterals` rather than a second, raw quote scan: an
  // unfiltered scan of `extraClass={surface.kind === 'card' ? 'ed-bubble--card'
  // : ''}` reports `card` as an emitted class, because `card` happens to
  // satisfy `CLASS_SHAPED` on the `is`-less tail of that pattern. The filter is
  // not decoration on this arm; it is the arm.
  for (const m of source.matchAll(/\bextraClass=\{([^{}]*)\}/g)) addExprLiterals(m[1]!);
  // Two capture groups — the quote and the value — so the VALUE is the THIRD.
  // Reading the second yields the quote character itself, which is how a fence
  // reports a class named `"` and is confident it is right.
  for (const [, , value] of source.matchAll(/\bextraClass=(['"])([^'"]*)\1/g)) add(value!);
  // #2 is shape-matched, NOT position-matched: positional targeting by argument
  // index breaks the moment a parameter is inserted, which is silent. So the
  // test is "does this string argument LOOK like a class list" — every
  // whitespace-separated token carries one of the module's own class-name
  // prefixes. `'blockType'` and `'Block type'` fail it; `'ed-trig--label'` passes.
  for (const call of callArguments(source, "toolDropdown")) {
    for (const [, value] of call.matchAll(/'([^']*)'/g)) {
      const tokens = value!.split(/\s+/).filter(Boolean);
      if (tokens.length && tokens.every((t) => CLASS_SHAPED.test(t))) add(value!);
    }
  }
  return out;
}

/**
 * The argument text of every `name(` call, paren-balanced.
 *
 * Depth-counted rather than closed with a terminator, because the terminator is
 * not a constant: a `{@render toolDropdown(…)}` ends in `)}`, a statement ends in
 * `);`, and a nested call ends in neither. A lazy `\);` matched the FIRST call's
 * `)` in the file and reported the arguments of the wrong call.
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

/**
 * Svelte/JS comments, removed as WHITESPACE of the same length.
 *
 * Every other fence in this file has to strip them — a comment legitimately
 * names the attributes and classes being policed — but the length-preserving
 * part is load-bearing twice over: a line number reported against the result is
 * the line a reader will open, and a fence that then scans LINE BY LINE is no
 * longer reasoning about the file the author wrote.
 *
 * Hence the rule for the fences below: strip, then scan the file AS A WHOLE.
 * See docs/details/editor-audit-lessons.md.
 */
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
 * The index just past the `>` that really ends the start tag beginning at
 * `from`, or the end of input if the tag never closes.
 *
 * A `>` can appear without ending a tag in exactly two places: inside a quoted
 * attribute value, and inside a `{…}` expression — which is every Svelte
 * handler, since `onclick={() => …}` puts one there. A lazy
 * `/<button\b[\s\S]*?>/` cannot see either, and it truncated fifteen of the
 * module's buttons mid-`onclick`. The fences below read attributes POSITIONALLY
 * inside the tag they extracted, so a cut at the arrow hides every attribute
 * after the first handler without any of them knowing.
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

/**
 * Every `<name …>` start tag, read to its real end. See {@link tagEnd}.
 *
 * `'*'` means every element, for the fences that ask "does this attribute
 * appear on any tag" rather than about one tag name.
 */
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
 * The text between a paired element's start tag and its matching close tag,
 * depth-counted so a nested element of the same name does not end it early.
 *
 * `null` for a self-closing invocation, which has no child to pair with — the
 * caller then has nothing to compare, and says so rather than passing.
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
 * The text inside the balanced `{…}` that begins at `tag[open]`, or `null` if
 * the braces never close. Quote-aware, so a `}` inside a string in the
 * expression does not end it early.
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
 * An attribute's value from a start tag, in EVERY Svelte spelling.
 *
 * `name="literal"`, `name={expr}` and the shorthand `name` (which is
 * `name={name}`) are the same attribute, and the fences must not care which one
 * a component used. A fence that only reads the quoted form is not a weaker
 * version of one that reads both — it is a fence that silently stops covering
 * the module the moment a value stops being constant, which is exactly the
 * direction these attributes travel (a literal becomes a `{@const}` when a
 * second consumer appears).
 *
 * Brace- and quote-aware, and reading across newlines, because `tagEnd` may
 * hand over an expression prettier has already wrapped.
 *
 * The form is returned alongside the value because the name/tip fence needs it:
 * two expressions must MATCH, while two literals must merely DIFFER (see
 * `DELIBERATE_SPLITS`).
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
 * Class names a source file can put on the DOM, by any of the three mechanisms.
 *
 * `.svelte` goes through `emittedClasses` (attributes and `class:` toggles).
 * `.ts` builds the code-block language menu and the slash portal wrapper by
 * ASSIGNMENT (`el.className = '…'`, `classList.add(…)`) or by ATTRIBUTE
 * (`setAttribute('class', …)`), and those names are as real as any in a
 * template. Reading only the `.svelte` half left eleven of them unwatched,
 * which is the same blind spot as a fence that reads one of two spellings.
 *
 * The three forms differ in how far the value can be followed, so the first two
 * are NOT the whole story. `code-block-highlight.ts` writes
 * `svg.setAttribute('class', className)`, so the name never appears at the
 * assignment at all: it is a parameter, supplied as a literal two functions
 * away. That made `code-lang-ic` — a class with real rules in `editor-prose.css`
 * — invisible to this fence. So the attribute form is read here, and a value
 * that is an IDENTIFIER is resolved through the file's own module-level `const`s.
 */
function assignedClasses(source: string, ext: ".svelte" | ".ts"): Set<string> {
  const out = new Set<string>();
  if (ext === ".svelte") return emittedClasses(source);
  const add = (value: string) => {
    for (const token of value.split(/\s+/)) if (token) out.add(token);
  };
  // A value carrying a template hole (`className = lang ? `language-${lang}` :
  // ''`) is composed at runtime and is not a checkable class name, so it is
  // skipped rather than reported as an unstyled `.language-${lang}`.
  //
  // The pattern requires a quote DIRECTLY after `=`, so the branches of a
  // ternary are not separate matches — the `.ts` half is therefore widened to
  // all three emission forms the module uses. A comment claiming coverage the
  // pattern does not provide is worse than no comment: it is the thing a reader
  // trusts when they extend the fence next.
  for (const [, , value] of source.matchAll(/\bclassName\s*=\s*(['"`])([^'"`]*)\1/g)) {
    if (value!.includes("${")) continue;
    add(value!);
  }
  for (const [, , value] of source.matchAll(
    /\bclassList\.(?:add|toggle)\(\s*(['"`])([^'"`]*)\1/g,
  )) {
    add(value!);
  }
  // The attribute form. A literal is the name; an identifier is resolved
  // through this file's module-level `const` bindings, so a value that lives
  // one name away from the `setAttribute` stays watchable. An identifier with
  // no such binding is skipped rather than reported as a class named after a
  // variable — which is why `ICON_CLASS` is declared next to the call rather
  // than threaded through a parameter.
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
  // Everything above depends on three scanners reading the file the author
  // wrote. Each of them had a defect that removed its own subject, and the
  // consequences were invisible from the outside: a fence that reads nothing
  // reports nothing, and a fence that reads half a tag cannot know which half
  // it read. So the readers are asserted on their own, with the exact input
  // shapes that broke them.
  //
  // "No mutation reaches it" is not a reason to leave a reader wrong: the
  // truncating `<button …>` regex had no isolating failure left once the
  // `.is-on` derivation's equality list existed, and that list caught the
  // consequence of a cut tag for every `ed-` control.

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
    // The invariant every reported line number rests on, and the one a fence
    // that splits the file into lines and scans each piece silently breaks:
    // a comment spanning newlines (a block comment, an HTML comment) replaced
    // by `''` takes its line breaks with it, and every line after it is then
    // reported one lower than the line a reader will open. The line-comment
    // form cannot do this — `$` stops before the `\n` — which is why the two
    // are separate replacements and only the multi-line ones must BLANK.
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
    // Each input below is a shape the module actually uses, verified to produce
    // NOTHING from the two `class`/`class:` patterns before the reader was
    // extended. Read the construct, not an approximation of it.
    //
    // 1. `extraClass` — the capital `C` means `\bclass` never matches, and all
    //    four `ed-panel--*` modifiers ship through it.
    expect([...emittedClasses('<PanelShell extraClass="ed-panel--find" />')]).toContain(
      "ed-panel--find",
    );
    expect([...emittedClasses("<PanelShell extraClass={x} />")]).not.toContain("ed-panel--find");

    // The TERNARY, which is the shape `ContextBubble` ships
    // (`extraClass={showCard ? 'ed-bubble--card' : ''}`) and which the reader
    // above structurally could not reach: `{?` sat AFTER the closing quote, so
    // it accepted a bare literal and a braced literal and nothing else. One
    // `ed-bubble*` modifier was therefore outside the fence, and it carries the
    // `padding: 0` that suppresses the link card's chrome.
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
    // The blind spot the routing through `startTags`/`attributeValue` closed.
    // Each input is verified to have produced NOTHING from the hand-typed
    // regexes this replaced — which is how `ed-form--link`, a class with real
    // rules in editor-floating.css, reached the DOM unwatched. The live
    // instance is first, verbatim from LinkForm.
    //
    // A reader whose `class=\{IDENT\}` arm covers a bare identifier makes
    // `class={GHOST_BTN}` look like it passed. It does not: that arm
    // only resolved identifiers the file happened to declare as a
    // single-quoted module-scope `const`, so a double-quoted or backticked one
    // fell through and was reported as its own letter-names.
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

    // A capitalised `class:` DIRECTIVE. A `[a-z]` pattern leaves
    // `class:isActive` unwatched — and nothing in the stylesheets can tell
    // the two spellings apart either, which is why the reader is shape-based.
    // Both cases on one tag, because a tag carrying both is where a
    // case-sensitive reader would drop one and quietly half-cover the other.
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
    // `CLASS_SHAPED` is a hand-written prefix list, and a hand-written list goes
    // stale silently — staleness here is invisible:
    // a class the filter rejects simply stops being read, so the fence stops
    // covering it while still reporting zero offenders. It was written with four
    // prefixes and was already wrong about `is-on`, which is on half the module's
    // controls.
    //
    // So the invariant is pinned where it actually matters — against the module's
    // OWN emitted vocabulary, taken from the readers above rather than from CSS
    // text. Deriving the prefix list by scanning the stylesheets was tried and
    // rejected: it cannot tell a class from a `--ed-find-match` custom property or
    // a `tiptap-*` class the framework owns, and it splits `code-lang-menu` at the
    // first hyphen, so it produces a list that does not match the one it is
    // checking. This test asks the question that actually matters instead: does
    // the filter let through everything the module puts on the DOM?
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
 * The expression that puts `is-on` on a control: `class:is-on={…}` on a raw
 * button, or a `class={…}` that builds the token on a component, which takes no
 * directive.
 */
function isOnExpression(tag: string): string | undefined {
  const directive = attributeValue(tag, "class:is-on");
  if (directive) return directive.value;
  const classes = attributeValue(tag, "class");
  return classes?.form === "expr" && /\bis-on\b/.test(classes.value) ? classes.value : undefined;
}

/**
 * Toggle classes that reach their button through a SHARED COMPONENT's `class`
 * prop, resolved back to the call site that supplies the literal.
 *
 * The literal scan above reads `class="…"` on a `<button>` that also renders
 * `class:is-on`. The moment two surfaces agree that a toggle button is one
 * thing, that button moves into a shared component whose `class` is a PROP — and
 * the literal is then on the CALLER's tag (`<IconToggle class="ed-ftgl" …>`), not
 * on a `<button>`. The scan finds nothing, the class drops out of the derived
 * set, and every assertion still passes: the fence has quietly stopped covering
 * a control.
 *
 * Two halves: find the components that render a toggle button from a `class`
 * prop — a `<button>` with `class:is-on` whose `class` is a single `{IDENT}`,
 * where `IDENT` is what the component's props destructure calls it. That pairing
 * is the load-bearing part: a `class` prop on a component that does NOT render
 * `class:is-on` propagates nothing about toggle state. Then read the `class`
 * attribute on those components' tags in every module that imports them.
 *
 * The import check is what keeps this from matching a same-named local element:
 * `<button class="ed-ftgl">` in a file that never imports `IconToggle` must not
 * be attributed to it. The check is a substring test on the import clause, which
 * is deliberately loose — a false positive costs one extra class in the derived
 * set, and the set is asserted exactly, so a false positive surfaces as a
 * failure rather than as silence.
 */
function propagatedToggleClasses(): { token: string; from: string; line: number }[] {
  const sources = walkModule(".svelte", { includeServer: true }).map((f) => ({
    rel: f.rel,
    source: f.source,
  }));
  // Half 1: which component FILES render a toggle button from a `class` prop.
  //
  // Keyed on the file's OWN name, not on one of its imports: a shared component
  // does not import itself, so an import-keyed version derives nothing at all.
  // …and, for each, whether its `is-on` is GATED ON A `pressed` PROP. Only those
  // have a per-call-site "is this a toggle?" question; `PanelTrigger`'s is
  // `active || expanded`, so every one of its call sites is a toggle whatever it
  // passes.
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
        // **A `pressed` that resolves to `undefined` is not a toggle**, and
        // `IconToggle`'s contract says so in as many words ("`undefined`
        // means 'not a toggle': no `aria-pressed`, no `is-on`"). So a call
        // site that passes NO `pressed` renders a plain button, and
        // demanding an `.is-on` rule for its class is demanding a rule for a
        // state the class is never in.
        //
        // The cost, stated so a future reader can weigh it: a call site that
        // FORGOT `pressed` is no longer caught here. That is a different
        // defect with a different fence — `IconToggle` itself renders
        // `class:is-on` unconditionally and omits it only when the value is
        // `undefined`, so a missing prop produces a non-toggle button, and
        // the "aria-pressed implies is-on" arm above is the one that catches
        // a button that renders the ATTRIBUTE without the class.
        //
        // Only for propagators whose `is-on` READS `pressed` — a component
        // that is always a toggle (`PanelTrigger`, `active || expanded`) has
        // no per-call-site question to ask.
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
  it("every aria-pressed/aria-checked control also renders class:is-on", () => {
    // Read through `attributeValue`, so the braced AND the literal spelling
    // count. A hand-typed `/aria-(?:pressed|checked)=\{/` read only the braced
    // one, and this file's own `attributeValue` docstring says why that is the
    // wrong shape to hand a fence: these attributes travel toward constant, not
    // away, so a control whose state is a literal (`aria-checked="true"` on a
    // static "recommended" option) was invisible to the one fence that exists
    // to catch it — and invisible to its `.is-on` partner too, which skips any
    // button with no `class:is-on` to find. Two omissions, one hole.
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
    // The other half of the same invariant, and the one that let `.ed-clear`
    // ship broken: it reported `aria-checked` while no `.ed-clear.is-on`
    // rule existed, so the class would have been a no-op even once set.
    //
    // DERIVED from the markup, not curated. A curated list is a fence that only
    // covers what someone remembered to list, which is the failure mode a fence
    // exists to remove.
    //
    // A class qualifies if it appears in the STATIC `class` of a `<button>`
    // that also toggles `class:is-on` — the shape the invariant is about. The
    // remaining `.is-on` rules in the CSS (`is-editor-empty`, `selectedCell`,
    // the find decorations) are tiptap-emitted prose decorations, not
    // classes a component puts a toggle next to.
    //
    // `startTags`, not `/<button\b[\s\S]*?>/`: the lazy form ends a
    // tag at the first `>` inside a handler expression, and both the
    // `class:is-on` test and the static-`class` read are positional, so a
    // tag cut at an arrow reported whatever preceded the cut.
    const offenders: string[] = [];
    const found: string[] = [];
    // A rule must have a BODY, and not merely a selector: `includes('.ed-clear.is-on')`
    // is satisfied by an empty rule, which styles exactly as much as no rule —
    // and an emptied rule is what a bad merge leaves behind. So the match is
    // a selector followed by a brace and at least one declaration.
    //
    // The search runs on a stylesheet with its `@media` BLOCKS REMOVED, and
    // that is load-bearing: the forced-colors block carries `.is-on` rules of
    // its own, so deleting a base rule left the forced-colors one to satisfy
    // the check, and the suite stayed green. Both directions are the same
    // missing distinction, so the base rules are read from the top level only
    // and the fallback question is `media-queries.test.ts`'s to answer.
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
        const statics = attributeValue(tag, "class")?.value ?? "";
        for (const token of statics.split(/\s+/)) {
          // `class={GHOST_BTN}` carries no literal, so its classes are not
          // discoverable this way; `is-on` is the toggle, not a subject.
          if (!token || token === "is-on" || !/^ed-/.test(token)) continue;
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
 * The document surface paints NO focus ring; chrome controls keep theirs.
 *
 * The `.tiptap` contenteditable intentionally has `outline: none` in every
 * state: the caret is the focus indication (standard for rich-text editors),
 * so a 2px outline around the whole document on every click reads as a border.
 * The focus ring lives in `editor-chrome.css` for chrome controls only
 * (`button, input, a`) — `[contenteditable]` must NOT be in that list,
 * or the border returns. Under forced colors the surface keeps a `Highlight`
 * ring (`editor-floating.css`), where a suppressed indicator is load-bearing.
 * See docs/details/editor-styling.md.
 *
 * What this fence reads: the prose rule still suppresses the surface outline,
 * the chrome ring still exists for controls, it does not cover
 * `[contenteditable]`, and the HCM block still covers it.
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
  // A comment closed EARLY turns the rest of it into template text.
  //
  // `TipWrap`'s prose ran to a second paragraph, and the first paragraph's
  // closing `-->` ended the comment where the AUTHOR had not closed it — so
  // the second paragraph, a wall of prose about the `role="none"` decision,
  // was rendered as TEXT by every `TipWrap` in the module. `TipWrap` wraps
  // nearly every control, so the paragraph appeared before every button in
  // the toolbar and in every panel.
  //
  // The signature is exact and it is a whole CLASS rather than one instance:
  // after the well-formed comments are removed, a `-->` left in the file is a
  // closer with no opener, and the text before it is template content.
  // Nothing in the suite could see it: the fences read the SOURCE (where the
  // paragraph is a comment's tail and reads as prose) and the component's own
  // tests assert the ATTRIBUTES, not the text.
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

describe("a live region announces TEXT, not the controls beside it", () => {
  // A live region reads out its whole content, and an `aria-atomic="true"`
  // one reads out ALL of it. So a row whose region held the Retry / Cancel /
  // Dismiss buttons announced "Image upload failed. Cancel Retry Dismiss" and
  // the user could not tell which words were the message and which were the
  // controls.
  //
  // The module's own rule is stated for the popup ("the live region is a
  // SIBLING of the panel, not a child of it") and for every dispatch surface
  // that can decline. This is the same shape, in the two places the module
  // mounts a live region around a control.
  it("the upload status row keeps its buttons OUT of the live region", () => {
    const source = readSource(
      resolve(process.cwd(), "src/lib/editor/components/ImageStatusRow.svelte"),
    );
    // The role rides on the ANNOUNCER spans, not on the row. The row's class
    // is `IMAGE_STATUS_ROW_CLASS` (`constants.ts`) so the store's containment
    // test shares the spelling, hence both forms are accepted here.
    const row =
      /<div\s+class=(?:"ed-imgstatus"|\{IMAGE_STATUS_ROW_CLASS\})[\s\S]*?>/.exec(source)?.[0] ?? "";
    expect(row, "the status row is a div").not.toBe("");
    expect(row, "the ROW is not the live region").not.toMatch(/role=/);
    for (const role of ["status", "alert"]) {
      const announcer =
        new RegExp(`<span[^>]*role="${role}"[\\s\\S]*?</span>`).exec(source)?.[0] ?? "";
      expect(announcer, `the ${role} announcer is found`).not.toBe("");
      expect(announcer, `the ${role} announcer holds no button`).not.toMatch(/<button/);
    }
    // …and both are MOUNTED unconditionally, above the `{#if}` that gates the
    // visible row: a region that enters the tree with its text is the defect
    // these two exist to fix (see the component's docblock).
    // `lastIndexOf`: the docblock quotes the same gate sentence, and it is the
    // MARKUP's gate that has to come after the regions.
    const gate = source.lastIndexOf("{#if upload.imageStatus}");
    expect(gate, "the visible row is gated").toBeGreaterThan(-1);
    expect(
      source.lastIndexOf('role="status"', gate),
      "status is announced from an always-mounted region",
    ).toBeGreaterThan(-1);
    expect(
      source.lastIndexOf('role="alert"', gate),
      "errors are announced from an always-mounted region",
    ).toBeGreaterThan(-1);
    // The visible message carries no role — nothing is announced twice.
    const message = /<span class="ed-grow">/.exec(source)?.[0] ?? "";
    expect(message, "the visible message is plain text").not.toMatch(/role=/);
  });

  it("the editor's load-failure row keeps its Retry button OUT of the live region", () => {
    const source = readSource(resolve(process.cwd(), "src/lib/editor/Editor.svelte"));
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
    expect(row, "the message span is found").toMatch(
      /<span>\{labels\?\.loadFailed \?\? EDITOR_LOAD_FAILED_MESSAGE\}<\/span>/,
    );
    // The alert region is mounted ABOVE the gate, so the text's arrival is a
    // content change to a region that already exists.
    const alertAt = source.search(/class="ed-sr-only" role="alert"/);
    expect(alertAt, "errors are announced from an always-mounted region").toBeGreaterThan(-1);
    const gate = source.lastIndexOf("{#if mountState === 'failed'}");
    expect(gate, "the visible row is gated").toBeGreaterThan(-1);
    expect(alertAt, "the alert region is mounted above the gate").toBeLessThan(gate);
    // …and the announcer holds no button.
    const announcer =
      /<span class="ed-sr-only" role="alert"[\s\S]*?<\/span/.exec(source)?.[0] ?? "";
    expect(announcer, "the alert announcer is found").not.toBe("");
    expect(announcer, "the alert announcer holds no button").not.toMatch(/<button/);
  });
});

describe("an accessible name and the tip that describes it are one value", () => {
  // `docs/editor.md` states the rule: never write one string twice in a tag.
  // The counter-example it records was the table handle buttons, where
  // `aria-label` and `data-tip` were the same `"Row N actions"` template
  // written twice with nothing linking them, so renaming one left the other
  // describing a control that no longer existed.
  //
  // A DIFFERENT pair of strings is fine and is not what this bans: the
  // unsafe-Open button is named "Open link" and described as "Open link —
  // unavailable until the URL is valid" on purpose (WCAG 2.5.3), and
  // `FindPanel`'s close button is named "Close find and replace" with the
  // deliberately shorter "Close" as its tip. Only identical literals are the
  // duplication, because only those can drift apart silently.
  /**
   * Name/tip pairs the fence must ACCEPT, each with its reason, keyed
   * `file: name-value / tip-value`. The fence cannot tell a deliberate split
   * from a drift, so the deliberate ones are stated here rather than being
   * invisible by omission.
   */
  const DELIBERATE_SPLITS = new Set<string>([
    // WCAG 2.5.3, the documented counter-example: a full name with a
    // deliberately shorter tip, because the close button's label has to name
    // the surface it closes.
    "FindPanel.svelte: Close find and replace / Close",
    // The TipWrap'd dropdown trigger, inside `PanelTrigger`: the button takes
    // the plain label, and the focusable
    // `TipWrap` proxy — which is what a disabled control actually exposes to
    // AT — takes the richer `accessibleLabel`. Same control, two surfaces, two
    // names by design. WCAG 2.5.3 still holds, because the longer name
    // CONTAINS the visible label ('Text color (active)' contains 'Text
    // color'), which is the whole reason the split is safe rather than
    // merely tolerated.
    "PanelTrigger.svelte: accessibleLabel ?? label / label",
    // The same tag, once `dataTip` exists: the tip is now a prop that can be
    // OVERRIDDEN and, in one caller, SUPPRESSED, so the tag cannot spell "one
    // value" even in principle — the `BubbleButton` prop-boundary blindness
    // again. `ContextBubble`'s palette row passes `dataTip={null}` because its
    // `TipWrap` wrapper owns the tip; leaving the default `label` there put two
    // `[data-tip]` nodes in one tree, and the delegated tooltip anchors on the
    // NEAREST one, so the wrapper's tip — the one carrying the disabled reason
    // — was dead text. Every other caller keeps the default.
    "PanelTrigger.svelte: accessibleLabel ?? label / tip",
    // `BubbleButton`, the chrome both floating surfaces share. `aria-label`
    // and `data-tip` are two PROPS rather than the same expression, so the
    // text-level rule cannot see that they are one value — and they are: the
    // only caller that sets a tip (`TableHandles`) passes `action.label` to
    // both, and the other (`ContextBubble`) sets none, because its `TipWrap`
    // wrapper owns the tip and a second one would render it twice. So this is
    // the convention SATISFIED (one value, written once, in the one component
    // that pairs them) rather than drifted from — the fence simply cannot see
    // through a prop boundary. Refusing to list it would mean re-inlining the
    // two attributes in each caller, which is the duplication this component
    // exists to remove.
    "BubbleButton.svelte: label / dataTip",
    // The `TipWrap` tip/label pairs that are NOT one value at the call site —
    // the same prop-boundary blindness as `BubbleButton` above, and the reason
    // the tip/label rule reuses this list rather than opening a second one.
    //
    // `IconToggle` takes `tip` and `label` as two props that both default to
    // the control's own text, and every caller passes ONE value to both; the
    // pairing lives inside the shared component, which is where the module puts
    // chrome both surfaces would otherwise each re-spell. Same control, two
    // surfaces, one value by construction.
    'IconToggle.svelte: TipWrap tip="tipText" / label="label"',
    // `LinkForm`'s open anchor: the documented WCAG 2.5.3 split in the other
    // direction — a plain name with a deliberately LONGER description that
    // names why the control is unavailable. Two different values on purpose, so
    // the tip/label rule cannot ask them to match. (The tag-to-tag rule above
    // already accepts the same pair for the same reason.)
    //
    // Both branches now come from `LINK_FORM_LABELS` — the name, and the
    // name-plus-reason sentence a host can translate — which is why the fence
    // cannot tell this split from a drift: it compares the SOURCE expressions,
    // and the two sides read as one identifier against one ternary.
    'LinkForm.svelte: TipWrap tip="canOpen ? openLinkLabel : controlName(\'openUnavailableTip\')" / label="openLinkLabel"',
    // `LinkPreviewCard` names the action and describes the outcome from two
    // different props, so the text-level rule cannot see through either
    // boundary; the shared component is where the pairing is expressed.
    'LinkPreviewCard.svelte: TipWrap tip="cardTip" / label="action.label"',
    // `ContextBubble`'s action row, the same shape for the same reason: the
    // NAME is the action's own label and the TIP is the REASON it is
    // unavailable, and the two are different values on purpose. The reason
    // rides in the tip (and so in `aria-describedby`) rather than in the
    // name, because WCAG 2.5.3 wants the name to CONTAIN the visible label
    // and the tip to add what the name does not say.
    //
    // The row had no reason channel at all before this: a disabled `Open` on an
    // unsafe href announced "Open, unavailable" with no explanation, while the
    // link card a few pixels away said exactly why. The shared
    // `disabledReason` predicate is what makes the two surfaces agree.
    'ContextBubble.svelte: TipWrap tip="tip" / label="action.label"',
    // The same split one snippet up: the palette trigger's `label` is its own
    // snippet parameter, so the key differs from `bubbleButton`'s in the
    // expression name only — one value at the default (`tip` falls back to
    // `label`), differing only when a disabled row has a reason.
    'ContextBubble.svelte: TipWrap tip="tip" / label="label"',
  ]);

  it("no tag writes one string into aria-label and data-tip twice", () => {
    // TWO rules, because there are two spellings.
    //
    // Rule 1: a quoted LITERAL on both, identical, is the drift this fence was
    // written for — `"Row N actions"` written twice with nothing linking them,
    // so renaming one leaves the other describing a control that no longer
    // exists. Two DIFFERENT literals are fine, which is why the counter-example
    // above needs listing rather than the rule banning it.
    //
    // Rule 2: two EXPRESSIONS must be the same expression. That is the
    // convention itself — "one value, never two writes of one string" — and
    // unlike the literal rule it is decidable. A mixed pair is undecidable
    // textually, so it is treated as a split and must be listed above.
    //
    // `startTags`, not `/<(?:button|a)\b[\s\S]*?>/`: a lazy quantifier
    // ends at the first `>` inside a handler expression, so any attribute
    // after an `onclick` arrow was outside the tag these comparisons read.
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
    // Non-vacuity. A fence that compares nothing passes, so the floor is the
    // part that carries the fence: six same-expression pairs, the two
    // deliberate splits above.
    //
    // **THE FLOOR IS A BOUND, NOT A RATCHET, AND IT CAN MOVE DOWN.**
    // Consolidating the pressed/toggled buttons onto `IconToggle` REDUCES the
    // count, because three duplicated pairs become one shared pair. Fewer copies
    // of the right thing is the improvement, not a regression.
    //
    // Routing the toolbar's dropdown trigger and the bubble's palette trigger
    // through `PanelTrigger` replaces two more hand-written pairs with one
    // shared pair, for the identical reason, as does putting the find bar's
    // Close button on `IconToggle`. The comparison can no longer SEE such a
    // pair at all — it lives inside a component — which is the whole point of
    // the change and also why the floor moves with it. What the floor still
    // catches is a reader silently stopping, which takes it to zero.
    //
    // The table handles were the seventh pair and are gone: that surface has no
    // tip at all now (the handle sits under the pointer at the band's edge, so a
    // tip would paint over the preview it just started — see
    // `editor-accessibility.md`), leaving the name as the only string.
    expect(compared).toBeGreaterThanOrEqual(6);
  });

  it("a TipWrap proxy names the same control its child names", () => {
    // The half of the convention the tag-to-tag rule above cannot see: the
    // TipWrap'd open button also restated the name as the wrapper's `label`.
    // The wrapper is a different element, so `<button>`/`<a>` never compared
    // the two — and the proxy is what a disabled control actually exposes to
    // AT, so a divergence there is the drift (the proxy describes a control
    // with a different name) rather than a cosmetic one.
    //
    // ONE rule, and it is the INVERSE of the rule above, which is the point:
    // there, `data-tip` is a DESCRIPTION of the name and WCAG 2.5.3 wants
    // the two to differ; here, `label` IS the name, rendered by a second
    // element, so the two must MATCH. Reading this pair with the other
    // rule's polarity would have demanded that every `TipWrap` label
    // DIFFER from the control it names.
    //
    // What it cannot enforce is "written once" — the wrapper and the control
    // are different elements, so no text-level rule can see that they are
    // one value rather than two derivations that currently agree (the same
    // prop-boundary blindness that puts `BubbleButton` in `DELIBERATE_SPLITS`
    // above). It CAN enforce that they agree, which is the half that rots.
    //
    // The child is whatever the wrapper renders, so the region between the
    // tags is depth-matched rather than the whole file, and scanned for the
    // first `aria-label` (a raw control) or `label` (a component whose prop
    // becomes the name, e.g. `BubbleButton`).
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
    // Non-vacuity: every `TipWrap` call site must have been paired. A
    // `startTags`/`elementBody` regression that returned nothing would
    // otherwise pass with `offenders` empty.
    //
    // The count moved as the toggles consolidated onto `IconToggle`, which
    // renders its OWN `TipWrap` — so the proxy/child pairing is still compared
    // for every control the component makes, once, in one place, rather than
    // once per caller that hand-rolled it.
    expect(compared, "every TipWrap label is paired with its child").toBeGreaterThanOrEqual(4);
  });

  it("a TipWrap does not write ONE string into its own tip and label", () => {
    // The THIRD spelling of the same value, and the one neither rule above can
    // see — because they both compare ACROSS tags, while this pair lives inside
    // one.
    //
    // `FindPanel`'s Replace and Replace-all buttons each wrote their sentence
    // three times: the `TipWrap`'s `tip`, the same wrapper's `label`, and the
    // child's own `aria-label`. The two rules above read `label` against the
    // child (so they saw the label/child pair, which agreed) and `aria-label`
    // against `data-tip` on the SAME tag (so they never saw either, because when
    // the button is disabled `TipWrap` suppresses pointer events and the tip
    // lands on the `<span class="ed-tbc">` wrapper). A rename that missed one of
    // the three therefore left a control whose announced name and description
    // describe something that is not there, with the suite green.
    //
    // It is worse than a rename hazard while DISABLED: `TipWrap` renders the tip
    // as `data-tip` and `aria-label={disabled ? (label ?? tip) : undefined}` on
    // the SAME element, so a byte-identical name and description is what ships.
    //
    // Same polarity as the proxy/child rule above and for the same reason: here
    // the two props are THE SAME VALUE by contract (unlike a name and its
    // description, which WCAG wants to differ), so equal expressions are the
    // good case and two different ones are the drift.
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
        // The exemption list is SHARED with the tag-to-tag rule above rather
        // than duplicated: all three entries added for this rule are the same
        // prop-boundary blindness that list already documents (`IconToggle`
        // and `LinkPreviewCard`) or the WCAG 2.5.3 split it already accepts
        // (`LinkForm`). Two lists would drift, and a reader would have to
        // check both to learn what is deliberately exempt.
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
    // A class with no rule is invisible when broken: the code still
    // type-checks, still renders, and every behavioural test passes —
    // the element just does whatever the cascade says, which for an
    // unstyled name is nothing.
    //
    // `class:hidden` in Editor.svelte was the live instance. Svelte's
    // `class:` directive toggles a CLASS, not the `hidden` attribute, so
    // the UA `[hidden]{display:none}` rule never applied and the class
    // resolved ONLY through the host's Tailwind build. The module's
    // portability contract is "tiptap + svelte, no host CSS", and every
    // other utility-shaped class in the module is hand-rolled for exactly
    // that reason (`ed-w-40/60/66/80`, `ed-gap`, `ed-sr-only`). So the
    // editor was transparent-but-present before mount, and the ~400px
    // `min-height` it is meant to hide rendered as a dead gap above the
    // skeleton — the precise failure the toggle exists to prevent.
    //
    // `.svelte` AND `.ts`, because the module does not only write markup:
    // `code-block-highlight.ts` builds a whole floating surface by
    // assignment (`className = 'code-lang-menu'`, `'code-lang-opt'`, …) and
    // by attribute (`setAttribute('class', ICON_CHECK_CLASS)`), and
    // `slash-command.svelte.ts` names `sc-portal` the same way. Those
    // eleven names are invisible here — an extractor reading only `.svelte`
    // markup returns an empty set over `.ts` — so a rename on
    // either side of one of those assignments breaks the styling with the
    // suite green. `code-lang-ic` is the extreme case: it reaches the DOM
    // as a `buildIcon` PARAMETER, so no pattern that reads the assignment
    // can ever see it.
    const offenders: string[] = [];
    let found = 0;
    for (const ext of [".svelte", ".ts"] as const) {
      for (const path of moduleFiles(ext)) {
        const source = ext === ".svelte" ? stripComments(readSource(path)) : readSource(path);
        const base = path.slice(path.lastIndexOf("/") + 1);
        // Scoped Svelte styles compile to `.token.svelte-hash`, so a
        // class styled in a component's own <style> is defined by
        // construction — the component ships its rule with it. Read
        // from the block rather than exempted by filename, so a new
        // unstyled class in a styled component is still reported.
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
    // …and the third `.ts` mechanism specifically, since it is the newest
    // and the one whose absence `code-lang-ic` hid behind. Asserted by
    // name, not by count: a count could be met by the other two.
    expect(
      assignedClasses(
        readSource(resolve(process.cwd(), "src/lib/editor/code-block-highlight.ts")),
        ".ts",
      ),
    ).toContain("code-lang-ic");
  });
});

describe("the ARIA-NESTING reader", () => {
  // The reader itself is in `a11y-nesting.ts` because `ContextBubble.dom.test.ts`
  // and `TableHandles.dom.test.ts` ask the same question about trees only THEY can
  // mount, and a copy per file is a reader that will disagree between copies.
  //
  // What is here is the reader's own evidence, which is the part a second copy
  // would get wrong: that it fires, that it stays quiet on the repaired shape,
  // and that it sees a real component rather than only hand-built markup.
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
    // The false-positive guard. `role="group"` is a legitimate labelled
    // wrapper between a toolbar and its buttons; treating it as a composite
    // (or as an unnamed box) is how a reader ends up reporting correct code,
    // and a fence that fires on correct code is grounds for distrusting the
    // next one.
    const ok = document.createElement("div");
    ok.innerHTML =
      '<div role="toolbar" aria-label="Editor actions">' +
      '<div role="group" aria-label="danger"><button class="ed-cmb">Bold</button></div>' +
      "</div>";
    expect(a11yNestingOffenders(ok)).toEqual([]);
  });
});

describe("createFormIds", () => {
  // `createFormIds` calls `onMount`, so it has to be called DURING a
  // component's initialisation — the probe creates it and hands it back, which
  // is exactly how every form surface in the module uses it.
  const captured: ReturnType<typeof createFormIds>[] = [];
  const PanelIdProbe: Component = () => {
    captured.push(createFormIds("ed-link"));
    return {};
  };

  function mountProbe() {
    mount(PanelIdProbe, { target: document.createElement("div") });
    return captured[captured.length - 1];
  }

  it("allocates nothing before mount, so SSR omits the attribute", () => {
    // Not `id="undefined"`: a server-rendered attribute that becomes a
    // different value on the client is a hydration mismatch, and a
    // duplicated id is a broken `aria-controls` / `for` pairing. The
    // contract is about the state BETWEEN `createFormIds` and the `onMount`
    // flush, so it is asserted synchronously inside the component body —
    // that is the exact window the server render sees.
    let observed: { uid: string | null; id: (s: string) => string | undefined } | null = null;
    const Probe: Component = () => {
      observed = createFormIds("ed-link") as unknown as typeof observed;
      const ids = observed;
      // Read inside initialisation, before onMount runs.
      expect(ids?.uid).toBeNull();
      expect(ids?.id("panel")).toBeUndefined();
      return {};
    };
    mount(Probe, { target: document.createElement("div") });
    expect(observed).not.toBeNull();
  });

  it("allocates a unique id per suffix once mounted", async () => {
    const ids = mountProbe()!;
    await Promise.resolve();
    expect(ids.uid).toMatch(/^ed-link-\d+$/);
    const a = ids.id("panel");
    const b = ids.id("trigger");
    expect(a).toBe(`${ids.uid}-panel`);
    expect(b).toBe(`${ids.uid}-trigger`);
    expect(a).not.toBe(b);
  });

  it("gives two co-mounted instances disjoint ids", async () => {
    // The failure a hand-rolled replacement produces: two editors on one
    // page, both allocating from a shared or zero-based counter, and the
    // second one's tooltip / panel pointing at the first one's element.
    const one = mountProbe()!;
    const two = mountProbe()!;
    await Promise.resolve();
    expect(one.uid).not.toBe(two.uid);
    expect(one.id("panel")).not.toBe(two.id("panel"));
  });
});

describe("no form field re-spells the no-autocorrect block", () => {
  // `PLAIN_TEXT_INPUT_ATTRS` / `PROSE_INPUT_ATTRS` (constants.ts) are ONE
  // exported value each, and the drift they replaced was invisible in the way
  // this file's other fences exist to catch: a narrower or wider set still
  // compiles, still renders, and passes every behavioural test. The one that
  // mattered in practice was `autocapitalize` — a phone keyboard capitalising
  // the first character of a URL, so the link form silently produced
  // `Https://…`.
  //
  // `TextField.svelte` is the OWNER: it applies `{...attrs}` (a parameter, so
  // the fence cannot match the constant by name) and every form field routes
  // through it. It is listed below so the non-vacuity assert counts the spread
  // where it lives, and so a NEW field that spreads the constants directly is
  // still checked for a hand-written attribute.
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

    // Non-vacuity over all THREE shapes the module delivers this block in:
    //
    //   1. `<input {...PLAIN_TEXT_INPUT_ATTRS}>` — a site that spreads the
    //      constant itself;
    //   2. `TextField.svelte`'s own `<input {...attrs}>` — the owning input,
    //      which takes a PARAMETER;
    //   3. `<TextField attrs={PLAIN_TEXT_INPUT_ATTRS}>` — a form that hands
    //      the constant to the owner.
    //
    // A floor of `>= 3` asserting shapes 1 and 2 only is a floor with a hole
    // in it: routing `FindPanel`'s fields through `TextField` dropped the count
    // while the module got BETTER. A non-vacuity floor that punishes the
    // repair is the fence measuring the wrong thing, so it counts all three
    // shapes now.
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
    // `Toolbar`'s command-list trigger and `MenuPanel` were two functions in
    // two files answering one question — "what kind of popup is this" — from
    // two different inputs. The trigger used a NAME list
    // (`name !== 'blockType' && name !== 'align'`) because it had no access
    // to the items; the panel used its DATA
    // (`items.length === 0 ? 'dialog' : 'menu'`).
    //
    // They agreed only while both catalogs are non-empty constants, so the
    // drift had no reachable instance and no test could see it. A host that
    // filtered a catalog to nothing would get a trigger promising
    // `aria-haspopup="menu"` over a `role="dialog"` — the same
    // silently-labelled popup the empty state was fixed for. Both sides now
    // read `ARIA_HASPOPUP` / `menuPanelRole`.
    //
    // The rule is about the COMPUTATION, not the markup: a literal cannot
    // disagree with itself, and a computed value is a second source of truth
    // for a fact the panel derives from its own data. `ARIA_HASPOPUP(…)`
    // is the one permitted computed form.
    //
    // This version reads the ATTRIBUTE, not the line: the first one split the
    // file on newlines and matched per line, so any computed value long enough
    // for the repo's own prettier to wrap (`printWidth: 100`) put its closing
    // brace on a later line, the match failed, and the line was dropped
    // without a record — the banned pattern, written the way `pnpm format`
    // writes it, passed. `startTags` + `attributeValue` read across newlines.
    const offenders: string[] = [];
    const seen = new Set<string>();
    for (const site of hasPopupSites()) {
      if (site.expr === null) continue;
      const expr = site.expr;
      // The one other permitted form, and it is a PARAMETER rather than a
      // second decision: `PanelTrigger` takes `haspopup` as an argument, so
      // each caller states the role of the panel it opens and the component
      // cannot infer one from its own name. That is what makes it safe where
      // the name list was not — the value arrives from the caller that also
      // renders the panel.
      //
      // It is also the shape BOTH floating surfaces and the whole toolbar
      // route through, which is why the exemption below is what the module
      // would have failed to.
      if (/^(haspopup|ARIA_HASPOPUP\(.+\))$/.test(expr)) {
        seen.add(site.file);
        continue;
      }
      offenders.push(`${site.file}:${site.line}  aria-haspopup={${expr}}`);
    }
    expect(offenders).toEqual([]);
    // Non-vacuity: the extractor has to actually be seeing the parameter
    // form, or a narrowing of the `aria-haspopup` match would pass silently.
    // (The two `ARIA_HASPOPUP` call sites are pinned by count and by
    // argument in the last test — `seen` here is a set of FILES, so it
    // cannot see them apart.)
    expect(seen.size, "no aria-haspopup is derived from ARIA_HASPOPUP").toBeGreaterThan(0);
  });

  it("every literal aria-haspopup is on the register, and the register is current", () => {
    // The exemption above is a claim about a value, and a claim needs a
    // fence. Each literal is "statically true" because the thing it names
    // cannot be anything else — so the register below states WHICH, and why,
    // and this test fails if a literal appears that nobody has justified.
    //
    // Both mechanisms are walked above, and the register has a length
    // assertion: a hand-typed list with no floor drifts by omission, and the
    // list is the whole fence. Counting the markup alone would find ONE,
    // because `code-block-highlight.ts` writes its `aria-haspopup` with
    // `setAttribute` — a `.ts` method call rather than a markup attribute.
    //
    // `ContextBubble.svelte` is deliberately NOT on this register: its
    // ctx-palette trigger moved onto `PanelTrigger`, which takes `haspopup`
    // as a parameter and so falls under the exemption in the previous test.
    // That literal was "statically true" only by coincidence, and the
    // register above is exactly the place a coincidence has to be written
    // down.
    const register: Record<string, string> = {
      "code-block-highlight.ts": "code-language trigger — the list it opens is role='listbox'",
    };
    const literals = hasPopupSites().filter((s) => s.value !== null);
    expect(
      literals.map((s) => s.file).sort(),
      "every literal aria-haspopup must be justified in the register beside this test",
    ).toEqual(Object.keys(register).sort());
    for (const site of literals) expect(register[site.file], site.file).toBeTruthy();
    // Non-vacuity: the fence has to be seeing the `.ts` mechanism at all, or
    // the register above is a list of nothing.
    expect(literals.map((s) => s.file)).toContain("code-block-highlight.ts");
  });

  it("the code-language trigger's promise matches the list it opens", () => {
    // The one literal whose correctness is a claim about ANOTHER element, so
    // it is the one that can actually rot: `setAttribute('aria-haspopup',
    // 'listbox')` beside a `setAttribute('role', 'listbox')` in the same
    // factory, agreeing because two literals were typed the same. Read both
    // out of the source, so a rename on either side is an offender rather
    // than a mismatch no one notices.
    const source = readSource(resolve(process.cwd(), "src/lib/editor/code-block-highlight.ts"));
    const haspopup = source.match(/setAttribute\(\s*'aria-haspopup'\s*,\s*'([^']*)'\s*\)/)?.[1];
    const role = source.match(/setAttribute\(\s*'role'\s*,\s*'([^']*)'\s*\)/)?.[1];
    expect(haspopup, "the code-language trigger declares aria-haspopup").toBeTruthy();
    expect(haspopup).toBe(role);
  });

  it("the panel's role and the trigger's promise both read the single source", () => {
    // The behavioural test above cannot tell "reads `menuPanelRole`" from
    // "re-derives the same answer": both catalogs are constants, so the
    // assertion passes against an expression that re-derives the same value.
    // Only the CALL SITES carry the claim, so they are read here — which is
    // the general shape of the module's fences: the behaviour test proves the
    // answer, this proves the one source.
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
    // `ARIA_HASPOPUP(<its own item count>)` and the fence reads its own
    // documentation as a third call site.
    const toolbar = stripComments(
      readSource(resolve(process.cwd(), "src/lib/editor/components/Toolbar.svelte")),
    );
    // Every `toolDropdown` call site that promises a popup kind must pass it
    // from `ARIA_HASPOPUP(<its own item count>)`, and a count of zero or
    // an empty argument is the failure the two share.
    const counts = [...toolbar.matchAll(/ARIA_HASPOPUP\(([^)]*)\)/g)].map((m) => m[1]!.trim());
    expect(counts.sort(), "each MenuPanel trigger passes its own item count").toEqual([
      "toolbar.alignItems.length",
      "toolbar.blockTypeItems.length",
    ]);
    expect(offenders).toEqual([]);
  });
});

/**
 * The `aria-pressed` / `is-on` mirror is STRUCTURAL, not a convention.
 *
 * The pairing fence above proves a control that renders `aria-pressed` also
 * renders `class:is-on` — but it cannot prove the two carry the SAME VALUE,
 * because that is a runtime fact about two attributes in a template. So the
 * pairing was necessary and not sufficient.
 *
 * The structural answer is that the pair is written in exactly one place per
 * family: `TipWrap` + `IconToggle` for the toolbar and find bar,
 * `TipWrap` + `BubbleButton` for the bubbles. Each of those takes `pressed`
 * once and emits both attributes.
 *
 * This fence is the instrument for that consolidation: any NEW `aria-pressed`
 * outside those components has to be either a fourth family (in which case the
 * list here grows and the reasoning repeats) or a mistake. Comments are blanked
 * first — three of the files discuss the attribute in prose at length, and this
 * is the same reader discipline the pairing fence above needed.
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
    // The non-vacuity half: an owner that stopped rendering the attribute
    // would satisfy the fence above by absence.
    //
    // The reader accepts any expression that READS `pressed`, not the one
    // spelling `aria-pressed={pressed}`. `TipWrap` guards the attribute —
    // `disabled ? pressed : undefined` — because the mirror belongs on the
    // PROXY and the enabled wrapper must carry no name, state or role at
    // all; that guard is the component's own contract rather than a
    // caller's expression, so a regex read here is a narrower construct than
    // the rule. The ban above is what keeps the SET closed, and this only has
    // to see that each owner still derives the value from its `pressed` prop.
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
 * Always-mounted live regions, and the placement rule.
 *
 * The module's rule is stated in five sibling comments and was learned the hard
 * way: **a live region and its text must not mount in the same frame, or nothing
 * is announced.** So every region here is mounted unconditionally and only its
 * BODY is conditional.
 *
 * This is deliberately a FENCE and not a shared `<LiveRegion>` component. The
 * extraction was scoped and rejected for a reason this module has already paid
 * for: `MenuPanel`'s region must be a SIBLING of the panel, not a child (inside,
 * it is an illegal direct child of `role="menu"`), and the obvious repair —
 * gating the region on the same expression the role uses — breaks the
 * always-mounted rule, because `items` CAN go populated → empty while the panel
 * stays mounted. A `<LiveRegion>` would make it a one-line edit to put the region
 * back inside the element that carries the role, which is exactly the regression
 * that rule exists to prevent. Six lines per site, and the per-site reasoning is
 * the value.
 */
describe("live regions stay always-mounted", () => {
  // The always-mounted half is NOT asserted here, and the reason is worth
  // recording rather than faking. The rule is "the region ELEMENT is not inside
  // an `{#if}`" — which is a question about the region's ANCESTRY, and the
  // readers this file owns (`startTags` / `attributeValue` / `elementBody`) see a
  // tag in isolation. Writing a test that counted something else — regions whose
  // body is conditional, say, which is the rule WORKING rather than broken — would
  // have been a green test measuring nothing, which is the exact failure mode
  // this file exists to catch. The measurable half, below, is the placement one.

  it("every roving panel names its focus-on-open through PanelShell", () => {
    // Focus-on-open lived in three panels, each declaring its own `rootEl`
    // binding purely to hand the node to `focusPanelOnOpen` — a node
    // `PanelShell` already exposes as `$bindable`. The two `$effect` copies had
    // already disagreed about how "the current row" is found
    // (`PalettePanel` by ATTRIBUTE, `MenuPanel` by CLASS) in a pair whose
    // comments both called it the same contract, and the third (`TableGrid`)
    // used an `onMount`, which cannot re-run at all.
    //
    // So this is a SHAPE fence, not a behavioural one, and deliberately: the
    // only one of the three with a behavioural test is `MenuPanel`'s slot
    // swap, because the other two have no contents identity that swaps.
    //
    // What it catches is the regression that matters — a panel re-introducing
    // a private `$effect` — which a behavioural test would miss entirely
    // because the panel would still work.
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
    // The specific placement this file could not see: the region is EMPTY
    // whenever the menu is populated, and an empty span is invisible in every
    // sense a review can see — which is how a `role="menu"` with an illegal
    // live-region child shipped.
    //
    // Enforce it one level UP instead. `MenuPanel` renders `<LiveRegion>`,
    // whose template is a bare `<span>` carrying `aria-live`/`aria-atomic` and
    // NO role of its own — so "the region does not share an element with
    // `role="menu"`" is a property of the component's markup rather than of
    // each caller's placement, which is the repair a fence can actually
    // reach. The ANCESTRY half is still not asserted, for the reason the
    // block comment above gives: these readers see a tag in isolation.
    //
    // The positive half matters as much: a component that rendered nothing,
    // or dropped `aria-live`, would make every caller pass.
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
