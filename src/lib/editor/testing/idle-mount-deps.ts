import { createLabels } from "../labels-context";
import type { EditorInstanceDeps } from "../mount-deps";
import type { MarkdownOfferState } from "../state/markdown-offer.svelte";
import type { UploadState } from "../state/upload.svelte";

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
    uploads: {
      uploadAndInsert: async () => 0,
      insertImage: async () => false,
      pickImage: async () => {},
      abandonUploads: () => {},
      showImageStatus: () => {},
    } as unknown as UploadState,
    markdownOffer: {
      attach: () => () => {},
      paste: () => {},
      dismiss: () => {},
      focus: () => false,
    } as unknown as MarkdownOfferState,
    focusTableHandle: () => false,
    isAlive: () => true,
    getOnChange: () => undefined,
    getChangeDebounceMs: () => 0,
    getOnContentError: () => undefined,
    onLockChange: () => {},
  } satisfies Partial<EditorInstanceDeps>;
}
