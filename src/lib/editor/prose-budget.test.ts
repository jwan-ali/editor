/**
 * The prose budget, as a fence instead of a preference.
 *
 * `docs/editor.md` records the debt this test closes: the module carries ~51%
 * comment lines against its own two rules (an argument longer than a paragraph
 * belongs in a doc, and the code keeps the pointer), and NOTHING enforced
 * either, so the ratio grew with every well-argued block. A budget is the
 * change that makes the rule enforceable — a ratchet, not a target: the ceiling
 * never rises on its own, and each change that removes prose is expected to
 * lower it.
 *
 * The definition is the one the doc quotes, so the two cannot measure different
 * things: every non-blank line of every `.ts`/`.svelte` file in the module,
 * tests excluded (they are walked out by `moduleSources`), where a comment line
 * is one whose trimmed text starts `//`, `/*` or `*`. Not a parser, on purpose:
 * a real one would count a trailing `// note` that this does not, and the budget
 * only has to be the SAME measure every run to work as a ratchet.
 */
import { describe, expect, it } from "vitest";
import { moduleSources } from "./testing/fence-blank";

/**
 * The count IS the measurement, with no headroom, and that is the mechanism
 * rather than an oversight: the rule is "prose belongs in a doc, and the code
 * keeps the pointer", so the next comment line is meant to be paid for by a
 * removal. The ratio's tenth of a percent is ROUNDING slack (a few lines at
 * this size), not room for an essay. Re-measure with the test's own message
 * rather than guessing, and lower both when a change removes prose.
 */
const BUDGET = { comments: 15279, ratio: 0.464 };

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
