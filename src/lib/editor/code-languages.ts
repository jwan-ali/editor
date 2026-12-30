/**
 * What the languages of a code block are called, and how the menu groups them. One that is missing
 * here shows under "Other".
 *
 * **The catalog lists exactly the grammars that can be highlighted**; `code-languages.test.ts`
 * compares it with the real registry. See docs/details/editor-code-blocks.md §The language catalog.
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

/** The group of each grammar. A new group goes into `GROUP_ORDER` too. */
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

/** The label, or the id itself. `Object.hasOwn`, because `LABELS['constructor']` is a function. */
function labelFor(id: string): string {
  return Object.hasOwn(LABELS, id) ? LABELS[id]! : id;
}

// Every language needs a label AND a group; DEV names one that lacks either.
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

/** Alphabetical, ignoring case and accents. */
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

/**
 * The order of the groups. One that is missing here would end up in "Other", which DEV reports
 * below.
 */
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

/** A row of the menu: a group's name, or a language. */
export type GroupedLanguageRow =
  | { kind: "header"; group: LangGroup | "Other" }
  | { kind: "item"; value: string; label: string; group: LangGroup | "Other" };

/**
 * The languages that are loaded, in the order of their groups, and the unknown ones in "Other". The
 * menu adds "Auto" and sorts each group.
 */
export function buildLanguageOptions(loaded: readonly string[]): LanguageOption[] {
  const available = new Set(loaded);
  const options: LanguageOption[] = [];
  const seen = new Set<string>();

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

  // What the catalog does not know still shows.
  for (const id of [...available].filter((id) => !seen.has(id)).sort(compareLanguageLabels)) {
    seen.add(id);
    options.push({ value: id, label: labelFor(id), group: "Other" });
  }

  return options;
}
