import { render } from "svelte/server";
import { describe, expect, it } from "vitest";
import Editor from "./Editor.svelte";

describe("Editor SSR", () => {
  it("renders the edit-mode toolbar without a Tooltip.Provider crash", () => {
    const { body } = render(Editor, { props: { readonly: false } });
    expect(body).toContain("Block type");
    expect(body).toContain("Paragraph");
    expect(body).toContain("tiptap-edit");
    expect(body).toContain('aria-keyshortcuts="Control+b"');
  });

  it("renders the readonly view without a toolbar", () => {
    const { body } = render(Editor, { props: { readonly: true } });
    expect(body).not.toContain("Block type");
    expect(body).toContain("tiptap-view");
  });

  it('never emits a literal `id="undefined"` on the server', () => {
    // Ids come from `$props.id()`, which the server renders and hydration reuses.
    for (const readonly of [false, true]) {
      const { body } = render(Editor, { props: { readonly } });
      expect(body).not.toContain('id="undefined');
      expect(body).not.toContain('id="null');
      expect(body).not.toContain('aria-describedby="undefined');
      expect(body).not.toContain('aria-controls="undefined');
    }
  });

  it("emits no duplicate id attributes in the server HTML", () => {
    // Two surfaces building an id from the same prefix and uid would collide.
    const { body } = render(Editor, { props: { readonly: false } });
    const ids = [...body.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    const seen = new Set<string>();
    const dupes = ids.filter((id) => (seen.has(id!) ? true : (seen.add(id!), false)));
    expect(dupes).toEqual([]);
  });
});
