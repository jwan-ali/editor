/**
 * What the languages of a code block are called, and how the menu groups them. One that is missing
 * here shows under "Other", by its id.
 *
 * **The catalog lists exactly the grammars that can be highlighted**; `code-languages.test.ts`
 * compares it with the real registry. See docs/details/editor-code-blocks.md §The language catalog.
 */

import type { EditorLabels } from "./types.js";

/** Grammar id → name, by group, in the order of the menu. */
export const LANGUAGES = {
  General: {
    plaintext: "Plain text",
    diff: "Diff",
    markdown: "Markdown",
    makefile: "Makefile",
    // highlight.js has one grammar for both.
    ini: "TOML/INI",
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
    "php-template": "PHP (template)",
    perl: "Perl",
    lua: "Lua",
    ruby: "Ruby",
    r: "R",
    vbnet: "VB.NET",
    python: "Python",
  },
  Web: {
    javascript: "JavaScript",
    typescript: "TypeScript",
    css: "CSS",
    less: "Less",
    scss: "SCSS",
    xml: "HTML/XML",
    wasm: "WebAssembly",
  },
  Data: {
    json: "JSON",
    yaml: "YAML",
    graphql: "GraphQL",
    sql: "SQL",
    "python-repl": "Python console",
  },
  Ops: {
    bash: "Bash",
    powershell: "PowerShell",
    shell: "Shell",
    dockerfile: "Dockerfile",
    nginx: "Nginx",
    arduino: "Arduino",
  },
} satisfies Record<string, Record<string, string>>;

type LangGroup = keyof typeof LANGUAGES | "Other";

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
  | { kind: "header"; group: LangGroup }
  | { kind: "item"; value: string; label: string; group: LangGroup };

/** What the language menu lists, and the label each stored id shows on a block's button. */
export type LanguageCatalog = {
  rows: readonly GroupedLanguageRow[];
  /** A `Map`, because a code block reads it on every keystroke. */
  labels: ReadonlyMap<string, string>;
};

/** The catalog of the languages that are loaded, by name within each group. */
export function buildLanguageCatalog(loaded: readonly string[]): LanguageCatalog {
  const rows: GroupedLanguageRow[] = [];
  const labels = new Map<string, string>();
  const rest = new Set(loaded);
  const add = (group: LangGroup, names: [id: string, label: string][]) => {
    if (names.length === 0) return;
    rows.push({ kind: "header", group });
    // Ignoring case and accents.
    names.sort(([, a], [, b]) => a.localeCompare(b, "en", { sensitivity: "base" }));
    for (const [value, label] of names) {
      rows.push({ kind: "item", value, label, group });
      labels.set(value, label);
    }
  };
  for (const [group, names] of Object.entries(LANGUAGES)) {
    add(
      group as LangGroup,
      Object.entries(names).filter(([id]) => rest.delete(id)),
    );
  }
  add(
    "Other",
    [...rest].map((id) => [id, id]),
  );
  return { rows, labels };
}
