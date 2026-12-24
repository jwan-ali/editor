import type { EditorHandle } from "../types";

export type FlushLog = {
  fns?: EditorHandle;
  onDestroyJSON?: string;
  saves: [recordId: string, markdown: string][];
};
