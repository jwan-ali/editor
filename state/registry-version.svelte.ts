// The reactive edge for HOST REGISTRATIONS: writes bump a plain module counter,
// so a `$derived` resolving the registry does not re-run (an open bubble keeps
// the previous row set, silently). One home, so no surface can forget it.

import { onMount } from 'svelte';
import { onRegistryChange } from '../editor-menus';

export function createRegistryVersion(): { readonly version: number } {
	let version = $state(0);
	// `onMount`'s return is the cleanup, so a remount cannot leave a listener.
	onMount(() => onRegistryChange(() => version++));
	return {
		get version() {
			return version;
		}
	};
}
