// The editor is built and tested against the linked kit, so the peer range has to accept
// that version: an app on the same kit would otherwise be told it is the wrong one.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

describe("the @ja/ui peer range", () => {
  const range: string = JSON.parse(read("package.json")).peerDependencies["@ja/ui"];
  const kit: string = JSON.parse(read("node_modules/@ja/ui/package.json")).version;

  it("accepts the linked kit", () => {
    // Below 1.0 a caret range holds one minor version, so there is one entry per minor.
    const [major, minor] = kit.split(".");
    expect(major).toBe("0");
    expect(range.split("||").map((part) => part.trim())).toContain(`^0.${minor}.0`);
  });
});
