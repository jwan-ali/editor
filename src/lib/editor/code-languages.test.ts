import { describe, expect, it } from "vitest";
import { common, createLowlight } from "lowlight";
import { buildLanguageCatalog, LANGUAGES } from "./code-languages";

/**
 * The REAL registered-grammar set, not a hand-typed fixture.
 *
 * Derived from `lowlight` plus the three grammars `code-grammars.ts`
 * registers lazily, so adding a grammar without cataloguing it fails a fence
 * instead of shipping a raw id in the "Other" bucket. A fixture that is never
 * checked against reality cannot report a drift it is part of.
 */
const LAZY_EXTRAS = ["powershell", "dockerfile", "nginx"] as const;

const REGISTERED = registeredLanguageIds();

function registeredLanguageIds(): string[] {
  // A throwaway instance over the REAL `common` bundle, rather than the editor's
  // module singleton: this suite must not depend on `code-grammars.ts`'s
  // import side effects to know what the bundle contains, and reading the bundle
  // directly is what makes this a fence on the CATALOG rather than on the order in
  // which two modules happened to be imported.
  return [...new Set([...createLowlight(common).listLanguages(), ...LAZY_EXTRAS])].sort();
}

/** The catalog as `[group, labels in order]`. */
function groupsOf(loaded: readonly string[]) {
  const groups: [string, string[]][] = [];
  for (const row of buildLanguageCatalog(loaded).rows) {
    if (row.kind === "header") groups.push([row.group, []]);
    else {
      const [group, labels] = groups.at(-1)!;
      expect(row.group, "a row belongs to the header above it").toBe(group);
      labels.push(row.label);
    }
  }
  return groups;
}

describe("buildLanguageCatalog", () => {
  it("lists every loaded grammar once, under its name", () => {
    const { rows, labels } = buildLanguageCatalog(REGISTERED);
    const values = rows.flatMap((row) => (row.kind === "item" ? [row.value] : []));
    expect([...values].sort()).toEqual(REGISTERED);
    expect([...labels.keys()].sort()).toEqual(REGISTERED);
    expect(labels.get("cpp")).toBe("C++");
    expect(labels.get("csharp")).toBe("C#");
  });

  it("keeps the order of the groups, and sorts by name within one", () => {
    const groups = groupsOf(REGISTERED);
    expect(groups.map(([group]) => group)).toEqual(["General", "Web", "Data", "Ops"]);
    expect(Object.fromEntries(groups).Ops).toEqual([
      "Arduino",
      "Bash",
      "Dockerfile",
      "Nginx",
      "PowerShell",
      "Shell",
    ]);
  });

  it("puts what it does not know last, under Other, ignoring case and accents", () => {
    expect(groupsOf(["zebra", "bash", "Écru", "ada", "easy"])).toEqual([
      ["Ops", ["Bash"]],
      ["Other", ["ada", "easy", "Écru", "zebra"]],
    ]);
  });

  it("leaves out what is not loaded, and a group without languages", () => {
    expect(groupsOf(["plaintext"])).toEqual([["General", ["Plain text"]]]);
    expect(groupsOf([])).toEqual([]);
  });

  it("takes an id named like a member of Object.prototype for an unknown one", () => {
    for (const id of ["constructor", "toString", "valueOf", "hasOwnProperty", "__proto__"]) {
      expect(groupsOf([id])).toEqual([["Other", [id]]]);
      expect(buildLanguageCatalog([id]).labels.get(id)).toBe(id);
    }
  });
});

/**
 * The catalog and the registry are the SAME SET, in both directions: a catalogued id the
 * highlighter cannot load is a menu row that cannot do what it says, and a loadable grammar with no
 * entry shows its raw id under "Other".
 */
it("the catalog matches what lowlight can actually highlight", () => {
  const catalogued = Object.values(LANGUAGES).flatMap((names) => Object.keys(names));
  expect([...catalogued].sort()).toEqual(REGISTERED);
  // Both sides empty would pass too: 37 of `common` and the three lazy ones.
  expect(REGISTERED).toHaveLength(40);
});
