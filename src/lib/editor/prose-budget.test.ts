/**
 * The prose budget (docs/editor.md, "Comments"): an argument longer than a paragraph goes in a doc
 * and the code keeps the pointer. A ratchet: the ceiling never rises, and removing prose lowers it.
 *
 * Counted: every non-blank line of every `.ts`/`.svelte` file in the module, tests excluded, where
 * a comment line starts `//`, `/*` or `*` once trimmed. Not a parser: it only has to measure the
 * same way every run.
 */
import { describe, expect, it } from "vitest";
import { moduleSources } from "./testing/fence-blank";

/**
 * No headroom: the next comment line is paid for by a removal. The ratio's slack is rounding.
 * Re-measure with the test's message and lower both.
 */
const BUDGET = { comments: 4067, ratio: 0.2 };

describe("prose budget", () => {
  it("the module does not grow more comment prose than it already has", () => {
    const files = moduleSources(["ts", "svelte"], { includeServer: false });
    let comments = 0;
    let lines = 0;
    const perFile: { rel: string; share: number }[] = [];
    for (const file of files) {
      let fileComments = 0;
      let fileLines = 0;
      for (const line of file.source.split("\n")) {
        const text = line.trim();
        if (!text) continue;
        fileLines += 1;
        if (text.startsWith("//") || text.startsWith("/*") || text.startsWith("*"))
          fileComments += 1;
      }
      comments += fileComments;
      lines += fileLines;
      perFile.push({ rel: file.rel, share: fileComments / fileLines });
    }
    // A reader that found nothing would report a pass for a module with no
    // source at all — the failure mode every fence in this module names.
    expect(files.length, "the walker found the module source").toBeGreaterThan(20);
    expect(lines, "the walker counted real lines").toBeGreaterThan(1000);

    const ratio = comments / lines;
    const worst = perFile
      .sort((a, b) => b.share - a.share)
      .slice(0, 5)
      .map((f) => `${f.rel} (${Math.round(f.share * 100)}%)`)
      .join(", ");
    const measured = `${comments} comment lines of ${lines} non-blank (${(ratio * 100).toFixed(2)}%); worst: ${worst}`;
    expect(
      comments,
      `comment lines grew past the budget — ${measured}; move the argument to docs/ rather than raising BUDGET`,
    ).toBeLessThanOrEqual(BUDGET.comments);
    expect(
      ratio,
      `comment share grew past the budget — ${measured}; move the argument to docs/ rather than raising BUDGET`,
    ).toBeLessThanOrEqual(BUDGET.ratio);
  });
});
