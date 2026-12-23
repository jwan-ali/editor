/**
 * The slash popup is on `body`, above a host's modals, so it must not outlive the editor's
 * focus. A real editor: what is under test is the extension's own `onBlur`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { SlashCommand } from "./slash-command.svelte";

vi.mock("@ja/ui", () => ({ claimEscape: () => {} }));

let editor: Editor | undefined;

afterEach(() => {
  editor?.destroy();
  editor = undefined;
  document.body.replaceChildren();
});

/** An editor with the slash popup open, and somewhere else for focus to go. */
async function openPopup() {
  const host = document.createElement("div");
  const field = document.createElement("input");
  document.body.append(host, field);
  editor = new Editor({ element: host, extensions: [StarterKit, SlashCommand] });
  editor.commands.insertContent("/");
  await vi.waitFor(() => expect(popup()).not.toBeNull());
  return { editor, field };
}

const popup = () => document.querySelector(".sc-portal");

function blur(to: Element | null) {
  editor!.view.dom.dispatchEvent(new FocusEvent("blur", { relatedTarget: to }));
}

describe("slash popup and editor focus", () => {
  it("closes when focus moves to something else", async () => {
    const { field } = await openPopup();
    blur(field);
    await vi.waitFor(() => expect(popup()).toBeNull());
  });

  it("stays for a blur that names no new target, as a window blur does", async () => {
    await openPopup();
    blur(null);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(popup()).not.toBeNull();
  });

  it("stays when focus moves into the popup itself", async () => {
    await openPopup();
    blur(popup());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(popup()).not.toBeNull();
  });
});
