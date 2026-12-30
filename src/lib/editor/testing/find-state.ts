import { DEFAULT_MESSAGES } from "../messages";
import { createFindState } from "../state/find.svelte";
import { createPanelState } from "../state/panel.svelte";

type Options = Parameters<typeof createFindState>[0];

/** A find store wired to its panel as `shell.ts` does. Without a `panel` of the test's own, the bar
 * is already open, and opening it has not searched yet. */
export function createTestFindState({
  panel,
  ...opts
}: Pick<Options, "getEditor"> & Partial<Options>) {
  const slot = panel ?? createPanelState({ getReadonly: opts.getReadonly ?? (() => false) });
  if (!panel) slot.openMenuForced("find", null);
  const find = createFindState({
    getContainerEl: () => null,
    getReadonly: () => false,
    messages: DEFAULT_MESSAGES,
    ...opts,
    panel: slot,
  });
  slot.setPanelHooks(find.panelHooks);
  return find;
}
