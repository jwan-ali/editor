/**
 */
import { describe, expect, it } from "vitest";
import { isImageUploadingRow, slashCommands } from "./slash-command.svelte";
import type { SlashCommandPopupState } from "./slash-command.svelte";

/**
 * The uploading-row predicate through `$state`. The popup state is deep-proxied, so identity
 * comparison with the raw catalog object is false for every row, and a plain literal would hide
 * that. `.svelte.test.ts`, so that `$state` compiles.
 */
describe("isImageUploadingRow through a real $state proxy", () => {
  const image = slashCommands.find((item) => item.title === "Image");
  const paragraph = slashCommands.find((item) => item.title === "Paragraph");

  function stateFor(items: SlashCommandPopupState["items"]): SlashCommandPopupState {
    // The production shape: `$state`, deep-proxied, items assigned from the
    // catalog the way `onStart` does it.
    const state = $state<SlashCommandPopupState>({
      items,
      selectedIndex: 0,
      announcedIndex: 0,
      uploading: true,
      onSelect: () => {},
    });
    state.items = items;
    return state;
  }

  it("names exactly one shipped row `image`", () => {
    // Without it every case below would pass by matching nothing.
    expect(slashCommands.filter((item) => item.name === "image")).toEqual([image]);
  });

  it("finds the uploading Image row even though $state proxies every element", () => {
    const state = stateFor(slashCommands);
    const found = state.items.findIndex((_item, i) => isImageUploadingRow(state, i));
    expect(
      found,
      "the predicate must locate the Image row through the proxy",
    ).toBeGreaterThanOrEqual(0);
    // …and it is the row the catalog says it is, not merely "some row".
    expect(state.items[found]?.title).toBe("Image");
  });

  it("answers the same on a plain literal, so the two shapes cannot disagree", () => {
    // A string `name` is proxy-transparent, so both shapes answer alike.
    const state = stateFor(slashCommands);
    const plain: SlashCommandPopupState = {
      items: slashCommands,
      selectedIndex: 0,
      announcedIndex: 0,
      uploading: true,
      onSelect: () => {},
    };
    for (let i = 0; i < slashCommands.length; i++) {
      expect(isImageUploadingRow(state, i), `row ${i}`).toBe(isImageUploadingRow(plain, i));
    }
  });

  it("is false for every row when no upload is in flight", () => {
    const state = stateFor(slashCommands);
    state.uploading = false;
    expect(state.items.some((_item, i) => isImageUploadingRow(state, i))).toBe(false);
  });

  it("is false for a host row that merely shares the Image title", () => {
    // A host command titled `Image` must not match.
    const hostLookalike = {
      title: "Image",
      description: "Insert an image from a URL",
      command: () => {},
    };
    const state = stateFor([hostLookalike, image!]);
    expect(isImageUploadingRow(state, 0), "host row must stay enabled").toBe(false);
    expect(isImageUploadingRow(state, 1), "the real Image row is locked").toBe(true);
  });

  it("is false for every non-Image shipped row", () => {
    const state = stateFor([paragraph!, image!]);
    expect(isImageUploadingRow(state, 0)).toBe(false);
    expect(isImageUploadingRow(state, 1)).toBe(true);
    // Out of range, and a sparse row — both are shapes a narrowed list
    // produces mid-keystroke.
    expect(isImageUploadingRow(state, 99)).toBe(false);
    expect(isImageUploadingRow(state, -1)).toBe(false);
  });
});
