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
    // `createFormIds` allocates in `onMount`, which SSR never runs, so
    // `id(suffix)` must be OMITTED — a `"${uid}-${suffix}"` template with a
    // null `uid` would render `id="undefined-url"` and pair with nothing on
    // the client. The forms sit behind a closed panel slot, so the same rule
    // is asserted on the panel/find chrome that DOES render. See
    // docs/details/editor-public-surface.md §"Three more seams".
    for (const readonly of [false, true]) {
      const { body } = render(Editor, { props: { readonly } });
      expect(body).not.toContain('id="undefined');
      expect(body).not.toContain('id="null');
      expect(body).not.toContain('aria-describedby="undefined');
      expect(body).not.toContain('aria-controls="undefined');
    }
  });

  it("emits no duplicate id attributes in the server HTML", () => {
    // A duplicate id in SSR output means the counter was read at render time
    // rather than in `onMount` — the drift `nextFormUid` exists to remove, and
    // one that only shows up with more than one editor per request.
    const { body } = render(Editor, { props: { readonly: false } });
    const ids = [...body.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    const seen = new Set<string>();
    const dupes = ids.filter((id) => (seen.has(id!) ? true : (seen.add(id!), false)));
    expect(dupes).toEqual([]);
  });
});
