import { createLabels } from "../labels-context";
import type { EditorInstanceDeps } from "../mount-deps";
import type { MarkdownOfferState } from "../state/markdown-offer.svelte";

/** The wiring of an editor whose host asks for nothing, for a test to override. */
export function idleMountDeps() {
  const wording = createLabels(() => undefined);
  return {
    initialValue: "",
    getSurface: () => ({}),
    messages: wording.messages,
    getLabelsContext: () => wording,
    getHints: () => ({}),
    getDisabled: () => false,
    getSlashCommands: () => undefined,
    canUploadImage: () => true,
    onDocumentReplace: () => {},
    markdownOffer: {
      attach: () => () => {},
      paste: () => {},
      dismiss: () => {},
      focus: () => false,
    } as unknown as MarkdownOfferState,
    insertImage: () => Promise.resolve(false),
    pickImage: () => Promise.resolve(),
    focusTableHandle: () => false,
    isAlive: () => true,
    onLeaveEdit: () => {},
    getOnChange: () => undefined,
    getChangeDebounceMs: () => 0,
    getOnContentError: () => undefined,
    onLockChange: () => {},
  } satisfies Partial<EditorInstanceDeps>;
}
