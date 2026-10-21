// The slash command's per-EDITOR host handlers: how an upload is performed and
// where an error message goes. Keyed by the editor instance, so two editors on
// one page keep their own pair, and a `null` handler unregisters. This module is
// the canonical home for them — the barrel re-exports it for module hygiene, not
// for bytes. See docs/details/editor-public-surface.md.

import type { Editor } from '@tiptap/core';
import type { UploadResult } from './upload';

type SlashErrorHandler = (message: string) => void;
type SlashUploadHandler = (file: File, signal?: AbortSignal) => Promise<UploadResult>;

const errorHandlers = new WeakMap<Editor, SlashErrorHandler>();
const uploadHandlers = new WeakMap<Editor, SlashUploadHandler>();

export function setSlashErrorHandler(editor: Editor, handler: SlashErrorHandler | null): void {
	if (handler) errorHandlers.set(editor, handler);
	else errorHandlers.delete(editor);
}

export function setSlashUploadHandler(editor: Editor, handler: SlashUploadHandler | null): void {
	if (handler) uploadHandlers.set(editor, handler);
	else uploadHandlers.delete(editor);
}

export function getSlashErrorHandler(editor: Editor): SlashErrorHandler | undefined {
	return errorHandlers.get(editor);
}

export function getSlashUploadHandler(editor: Editor): SlashUploadHandler | undefined {
	return uploadHandlers.get(editor);
}
