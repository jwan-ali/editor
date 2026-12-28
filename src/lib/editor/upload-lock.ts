// The per-EDITOR upload lease: one at a time per editor instance, held as an
// `AbortController` the holder can abort. The map is a `WeakMap`, so a destroyed
// editor's lease is collectable rather than leaked. See
// docs/details/editor-upload.md.

import type { Editor } from "@tiptap/core";
import { DEFAULT_MESSAGES, type EditorMessages } from "./messages.js";

export type UploadLockPhase = "pick" | "upload";

type UploadLock = {
  controller: AbortController;
  phase: UploadLockPhase;
};

const locks = new WeakMap<Editor, UploadLock>();

export function acquireUploadLock(editor: Editor, phase: UploadLockPhase = "upload") {
  if (locks.has(editor)) return null;
  const controller = new AbortController();
  locks.set(editor, { controller, phase });
  return controller;
}

export function setUploadLockPhase(
  editor: Editor,
  controller: AbortController,
  phase: UploadLockPhase,
): void {
  const lock = locks.get(editor);
  if (lock?.controller === controller) lock.phase = phase;
}

export function releaseUploadLock(editor: Editor, controller: AbortController): void {
  if (locks.get(editor)?.controller === controller) locks.delete(editor);
}

export function isUploadInFlight(editor: Editor): boolean {
  return locks.has(editor);
}

export function getUploadLockPhase(editor: Editor): UploadLockPhase | null {
  return locks.get(editor)?.phase ?? null;
}

export function abortUploadLock(editor: Editor, controller: AbortController): void {
  if (locks.get(editor)?.controller !== controller) return;
  controller.abort();
  locks.delete(editor);
}

/**
 * The status line for a REFUSED acquisition. A native picker that is still open
 * reports differently from an upload in flight — the first dialog stays alive,
 * so the message has to say so rather than implying a failure.
 *
 * ONE function, so the toolbar picker (`state/upload.svelte.ts`) and the slash
 * command (`slash-command.svelte.ts`) cannot spell the two-message choice two
 * ways. See docs/details/editor-upload.md.
 */
export function uploadLockRefusedMessage(
  editor: Editor,
  messages: Readonly<EditorMessages> = DEFAULT_MESSAGES,
): string {
  return getUploadLockPhase(editor) === "pick" ? messages.pickerOpen : messages.uploadInFlight;
}
