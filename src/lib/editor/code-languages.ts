/**
 * Friendly labels + groups for the code-block language selector.
 *
 * highlight.js ids are technical (`cpp`, `csharp`, `objectivec`, `tex`), so the
 * selector labels them with proper names and groups related languages under
 * "General", "Web", "Data" and "Ops" headers instead of listing everything in
 * registration order. Anything not catalogued (a custom-registered grammar, an
 * unknown language persisted by a document) falls into a trailing "Other" group
 * so nothing ever disappears.
 *
 * **The catalog and the registry are the SAME SET, and that is load-bearing.**
 * Every id below is one `lowlight` can actually highlight, and every grammar
 * `lowlight` can highlight is listed below. `code-languages.test.ts` fences the
 * equality against the REAL registry rather than against a hand-typed fixture,
 * which would be a THIRD list.
 *
 * See docs/details/editor-code-blocks.md §The language catalog.
 */

import { DEV } from "esm-env";
import type { EditorLabels } from "./types.js";

export type LangGroup = "General" | "Web" | "Data" | "Ops";

/** Grammar id → display label. Ids not listed here keep their raw id. */
const LABELS: Record<string, string> = {
  plaintext: "Plain text",
  c: "C",
  cpp: "C++",
  csharp: "C#",
  java: "Java",
  kotlin: "Kotlin",
  objectivec: "Objective-C",
  swift: "Swift",
  go: "Go",
  rust: "Rust",
  php: "PHP",
  perl: "Perl",
  lua: "Lua",
  ruby: "Ruby",
  r: "R",
  vbnet: "VB.NET",
  javascript: "JavaScript",
  typescript: "TypeScript",
  json: "JSON",
  yaml: "YAML",
  sql: "SQL",
  bash: "Bash",
  shell: "Shell",
  powershell: "PowerShell",
  python: "Python",
  css: "CSS",
  less: "Less",
  scss: "SCSS",
  xml: "HTML/XML",
  markdown: "Markdown",
  graphql: "GraphQL",
  // One grammar covers both: highlight.js ships a single `ini` grammar
  // used for TOML and INI (TOML is a strict superset for highlighting).
  ini: "TOML/INI",
  diff: "Diff",
  makefile: "Makefile",
  dockerfile: "Dockerfile",
  nginx: "Nginx",
  wasm: "WebAssembly",
  "php-template": "PHP (template)",
  arduino: "Arduino",
  "python-repl": "Python console",
};

/** Canonical group per grammar — each id lives in exactly one group (ids
 * absent here land in "Other"). Only ids that actually exist in the loaded
 * grammars produce options — the selector filters by `lowlight.listLanguages()`.
 *
 * Exported so the completeness fence below and `code-languages.test.ts` can
 * assert the two agree. It is a data table, not behaviour, so there is no
 * encapsulation to protect — and a new group needs a RENDER-ORDER entry too,
 * or it relocates itself under "Other" without an error. */
export const GROUP_OF: Record<string, LangGroup> = {
  plaintext: "General",
  diff: "General",
  markdown: "General",
  makefile: "General",
  ini: "General",
  c: "General",
  cpp: "General",
  csharp: "General",
  java: "General",
  kotlin: "General",
  objectivec: "General",
  swift: "General",
  go: "General",
  rust: "General",
  php: "General",
  "php-template": "General",
  perl: "General",
  lua: "General",
  ruby: "General",
  r: "General",
  vbnet: "General",
  python: "General",
  javascript: "Web",
  typescript: "Web",
  css: "Web",
  less: "Web",
  scss: "Web",
  xml: "Web",
  wasm: "Web",
  json: "Data",
  yaml: "Data",
  graphql: "Data",
  sql: "Data",
  bash: "Ops",
  powershell: "Ops",
  shell: "Ops",
  dockerfile: "Ops",
  nginx: "Ops",
  arduino: "Ops",
  "python-repl": "Data",
};

const GROUPS: Partial<Record<LangGroup, readonly string[]>> = (() => {
  const g: Partial<Record<LangGroup, string[]>> = {};
  for (const [id, grp] of Object.entries(GROUP_OF)) (g[grp] ??= []).push(id);
  return g;
})();

/**
 * `LABELS[id]`, or the id itself when the catalog has no entry.
 *
 * `Object.hasOwn` rather than `LABELS[id] ?? id`: both tables are bare object
 * literals typed `Record<string, string>`, so TypeScript cannot flag a miss and
 * `??` presumes one reads as `undefined`. It does not — `LABELS['constructor']`
 * is `Object`'s constructor FUNCTION and `LABELS['__proto__']` is
 * `Object.prototype`, so a grammar registered under a
 * prototype-colliding id would get a `LanguageOption.label` that is not a string.
 *
 * One helper for both call sites below, so a third cannot re-spell it.
 */
function labelFor(id: string): string {
  return Object.hasOwn(LABELS, id) ? LABELS[id]! : id;
}

// Catalog coverage, both directions. A labeled id without a group silently
// lands in "Other"; a grouped id without a label renders as the raw grammar id
// (worse — the user sees `nginx` where every neighbour says "Nginx config").
// Both fail fast in DEV so a one-sided addition is found at the call site
// rather than in a screenshot.
//
// `Object.hasOwn` on both sides, not `in`, and for the same reason `labelFor`
// gives: `in` walks the prototype chain, so an id named `constructor` or
// `toString` reads as PRESENT in the other table and this fence — the only
// thing that would surface such a collision — stays silent about it.
if (DEV) {
  for (const id of Object.keys(LABELS)) {
    if (!Object.hasOwn(GROUP_OF, id)) {
      console.warn(
        `Editor: code-languages "${id}" has a label but no group — it lands in "Other".`,
      );
    }
  }
  for (const id of Object.keys(GROUP_OF)) {
    if (!Object.hasOwn(LABELS, id)) {
      console.warn(
        `Editor: code-languages "${id}" has a group but no label — it renders as its raw grammar id.`,
      );
    }
  }
}

/** Base-sensitive comparator shared by the "Other" bucket here and the menu
 * buckets in `code-grammars.ts` (which alphabetize on render), so the
 * two orderings cannot drift. */
export function compareLanguageLabels(a: string, b: string): number {
  return a.localeCompare(b, "en", { sensitivity: "base" });
}

/** One selectable language in the code-block picker. */
interface LanguageOption {
  /** Value written to the node attribute (the grammar id). */
  value: string;
  /** Human label shown in the selector. */
  label: string;
  /** Header this option is listed under. */
  group: LangGroup | "Other";
}

/** Render order for the language menu's group headers. Single source of
 * truth — the menu (`code-grammars.ts`) reads this instead of its
 * own copy, so a regrouping can't drift between the catalog and the menu.
 *
 * "Canonical" is true because of the DEV fence below it, which is the
 * missing half. `buildLanguageOptions` iterates THIS array, so any group added
 * to the `LangGroup` union and used in `GROUP_OF` but forgotten here is not an
 * error and not a missing row: its ids fall through to the "Other" bucket at
 * the end. The two-way `LABELS ↔ GROUP_OF` fence cannot see it — it checks
 * membership in the two maps, not in the render order. */
export const GROUP_ORDER: readonly (LangGroup | "Other")[] = [
  "General",
  "Web",
  "Data",
  "Ops",
  "Other",
] as const;

// The order fence: a group present in `GROUP_OF` but absent here compiles,
// ships, and quietly moves every one of its languages under "Other".
if (DEV) {
  for (const group of new Set(Object.values(GROUP_OF))) {
    if (!(GROUP_ORDER as readonly string[]).includes(group)) {
      console.warn(
        `Editor: code-languages group "${group}" is used by GROUP_OF but missing from GROUP_ORDER — its languages render under "Other".`,
      );
    }
  }
  // The converse reads as a question a reader will ask anyway: a group in the
  // render order that nothing uses is a stale heading in the menu.
  for (const group of GROUP_ORDER) {
    if (group === "Other") continue;
    if (!Object.values(GROUP_OF).includes(group)) {
      console.warn(
        `Editor: code-languages GROUP_ORDER lists "${group}" but no language uses it — it renders as an empty group header.`,
      );
    }
  }
}

export type CodeBlockNames = NonNullable<EditorLabels["codeBlock"]>;

/** A language keeps its own name; only the two entries that are words are the host's. */
export function languageName(
  value: string,
  label: string,
  names: CodeBlockNames | undefined,
): string {
  if (!value) return names?.auto || label;
  return (value === "plaintext" ? names?.plainText : undefined) || label;
}

/** One row in the grouped language menu: a non-focusable group header or a
 * selectable language item. Headers carry only the group; items carry the
 * grammar id + label. */
export type GroupedLanguageRow =
  | { kind: "header"; group: LangGroup | "Other" }
  | { kind: "item"; value: string; label: string; group: LangGroup | "Other" };

/**
 * Build the selector's option list from the actually-loaded grammars:
 * catalogued ids in curated group order (group order preserved; ids in
 * catalog order within a group — the menu alphabetizes each bucket on
 * render, see `languageCatalog`), everything else in "Other" sorted
 * alphabetically. `auto` (empty value) is prepended by the caller.
 */
export function buildLanguageOptions(loaded: readonly string[]): LanguageOption[] {
  const available = new Set(loaded);
  const options: LanguageOption[] = [];
  const seen = new Set<string>();

  // GROUP_ORDER is the render order, and the DEV fence above is what makes
  // it canonical — a group missing from it falls through to the "Other"
  // bucket. `isGroup` narrows so the lookup needs no `as LangGroup`.
  const isGroup = (g: LangGroup | "Other"): g is LangGroup => g !== "Other";
  for (const group of GROUP_ORDER) {
    if (!isGroup(group)) continue;
    for (const id of GROUPS[group] ?? []) {
      if (!available.has(id) || seen.has(id)) continue;
      seen.add(id);
      options.push({
        value: id,
        label: labelFor(id),
        group,
      });
    }
  }

  // Loaded grammars not mentioned in the catalog (or future additions)
  // stay visible under "Other" instead of silently vanishing. The `filter` is
  // what keeps this from re-adding every catalogued id a second time.
  for (const id of [...available].filter((id) => !seen.has(id)).sort(compareLanguageLabels)) {
    seen.add(id);
    options.push({ value: id, label: labelFor(id), group: "Other" });
  }

  return options;
}
