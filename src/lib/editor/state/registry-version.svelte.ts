// The reactive edge for HOST REGISTRATIONS: writes bump a plain module counter,
// so a `$derived` resolving the registry does not re-run (an open bubble keeps
// the previous row set, silently). One home, so no surface can forget it.

import { onRegistryChange } from "../editor-menus";

export function createRegistryVersion(): { readonly version: number; destroy: () => void } {
  let version = $state(0);
  // `$effect.root`, not `onMount`: a `state/` store must work outside component
  // init, where `onMount` registers nothing and leaves `version` frozen.
  const stop = $effect.root(() => onRegistryChange(() => version++));
  return {
    get version() {
      return version;
    },
    destroy: stop,
  };
}
