# Changelog

What an app needs to know before upgrading `@ja/editor`. Newest first.

## Unreleased

First package version, moved from WebLARS `src/lib/editor`. For code coming from there:

### Breaking

- Import from `@ja/editor` (see README for the entry points) and import `@ja/ui/tokens.css`.
- `DEFAULT_WEBLARS_UPLOAD_URL` is gone. Pass `uploadUrl` or `uploadImage`.
- Dark mode is `data-theme="dark"`. The `.dark` class and `data-ed-theme` are no longer read.

### Changed

- Buttons, text fields and the loading skeleton are the kit's; colours, radii, spacing and
  layers come from kit tokens.
- The upload progress bar is the kit's `Progress`, so it takes the kit's `--accent` and no longer
  follows `--ed-primary`. The `.ed-imgbar-fill` and `.ed-imgbar--indeterminate` classes and the
  `--ed-dur-sheen` token are gone. Needs a kit whose `Progress` takes `ariaLabel` and
  `valueText`, not yet released (newer than 0.1.2).

### Fixed

- The upload status row shows during every toolbar, paste and drop upload, with its progress bar
  and Cancel. It used to appear only once there was a message, so a normal upload could not be
  cancelled. Dismissing a message mid-upload keeps the upload's progress.
- In Windows high-contrast mode, error text and destructive controls are readable: they are
  marked with a background, not written in the highlighter colour.
- Escape with the caret in the text closes the selection bubble and link card. It used to do
  nothing there.
- Inside a `@ja/ui` `Dialog` or `Drawer`, Escape that closes something in the editor no longer
  closes the dialog too. Needs a kit that exports `claimEscape`, which is not yet released
  (newer than 0.1.2).
- Closing the find bar with Escape no longer throws.
- Removing a focused control that shows a tooltip no longer throws `state_unsafe_mutation`.
