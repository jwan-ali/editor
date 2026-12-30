import { warnOnce } from "./editor-menus.js";

/**
 * A host's actions or slash commands by id, unusable and repeated ones dropped
 * with a warning: a plain-JS host can pass anything.
 */
export function hostEntries<T extends { id: string; label: string; run: unknown }>(
  list: readonly T[],
  rules: {
    noun: "action" | "slash command";
    needs: string;
    accepts?: (entry: T) => boolean;
    /** Which of the usable entries this caller shows. */
    wanted?: (entry: T) => boolean;
  },
): Map<string, T> {
  const found = new Map<string, T>();
  const slug = rules.noun.replace(" ", "-");
  for (const entry of list) {
    const usable =
      typeof entry?.id === "string" &&
      entry.id !== "" &&
      typeof entry.label === "string" &&
      entry.label.trim() !== "" &&
      typeof entry.run === "function" &&
      (rules.accepts?.(entry) ?? true);
    if (!usable) {
      warnOnce(
        `invalid-${slug}:${entry?.id}`,
        `Editor: ${rules.noun} "${entry?.id}" needs ${rules.needs} — dropped.`,
      );
    } else if (rules.wanted?.(entry) ?? true) {
      if (!found.has(entry.id)) found.set(entry.id, entry);
      else
        warnOnce(
          `duplicate-${slug}:${entry.id}`,
          `Editor: ${rules.noun} "${entry.id}" is repeated.`,
        );
    }
  }
  return found;
}
