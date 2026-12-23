import type { EditorFns } from "../types";

export type FlushLog = {
  fns?: EditorFns;
  onDestroyJSON?: string;
  saves: [recordId: string, markdown: string][];
};
