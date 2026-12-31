# Editor URLs: normalization and the href gates

`link-url.ts` normalizes a typed URL and holds the three href gates; `link-commands.ts` opens and applies
a link, and `markdown-escapes.ts` writes one. This is the
URL half of three documents: the stored-content half is
[editor-safe-content.md](editor-safe-content.md), and the server half (the
importer's schema normalization and the `.docx` pair) is
[editor-docx.md](editor-docx.md).

## `normalizeUrl` is not a safety gate

Always pair it with `isSafeHref` — or use `safeHrefOrNull`, the single two-step gate, which
rejects the scheme and THEN normalizes. An unschemed `host:port` (`intranet:3000`) is
indistinguishable from an executable scheme, so `normalizeUrl` returns it verbatim and the gate
rejects it afterwards. Loopback (`localhost`, `127.x`, `[::1]`) is the deliberate exception: it
is allowlisted in BOTH functions, and its branch is linear, so it needs no length gate.

Every prefix branch in `link-url.ts` decides on the `parserView` (shared via `isRelativeRef`) —
the ignored-code-point class removed, `\` folded to `/` — rather than the raw string, so a value
the browser will read as cross-origin is never mistaken for root-relative. A raw
`startsWith('/')` test passes `/\n//evil.com/x`, which then resolves to `//evil.com/x`. Internal
spaces are preserved in returned relative values (`my notes/page` stays verbatim — the browser
encodes on click) while the scheme test strips them everywhere, so `java\tscript:` cannot hide
behind whitespace.

**The store gate is a strict SUPERSET of the render gate, and that direction is deliberate.**
`URL_IGNORED_RE` covers every code point `@tiptap/extension-link`'s own
`UNICODE_WHITESPACE_PATTERN` strips (plus DEL, NNBSP and BOM, which it does not), because this
module decides what may be PERSISTED and tiptap's decides what is RENDERED. A narrower store gate
means two answers to "is this URL safe", and the disagreement is silent in the accepting direction:
a C0-and-space-only class would let `javascript\u200B:alert(1)` fail the `^[a-z][a-z0-9+.-]*:` test,
read as "scheme-less, therefore relative", and be stored, while `SafeLink`'s `isAllowedUri` strips
U+200B and rejects the identical string. Not exploitable today, because ProseMirror's
`setAttribute` and `generateHTML`'s `&`-escaping both keep the entity literal — but that is a
property of two other libraries' serialisers, not of this gate. `link-url.dom.test.ts` reads the
installed package's class rather than transcribing it, so a tiptap bump that widens the set fails
the test instead of waiting for a reader. `\s` is not a substitute: JavaScript's excludes U+200B,
U+200C and U+180E.

**Markdown export is a serialiser that does not keep an entity literal.** A markdown reader decodes
character references in a destination, and `marked` copies them into the `href` for the HTML parser
to decode, a numeric one even without its `;`. `javascript&colon;x` passes both gates as a relative
value, so `markdownDestination` writes `&` as `%26` where it opens a reference in a destination with
no written scheme. After a written scheme a reference cannot change it, and the URL is left alone.

`normalizeUrl` also treats dotless `user@host` shapes (`user@localhost`) as `mailto:` instead of
a relative 404, and schemeless loopback shapes (`localhost:3000/x`, `127.0.0.1:4000`) as
`http://` for the same reason (no dot, so the bare-domain branch never fires).
`SafeLink`'s markdown import keeps the same loopback shapes so typed and imported dev links
agree — otherwise `[dev](localhost:3000/x)` would lose its mark while the typed equivalent
works.

### Which view a branch TESTS with is separate from which one it RETURNS

`parserView` strips all of `\x00-\x20`, so no branch may return the view: it would take the spaces
out of a filename or out of the middle of a URL, and store a link to a different resource.

**What a branch returns follows one rule:**

- **A branch that knows the SHAPE returns the STORED value** — the trimmed raw minus the ignored
  code points, EXCEPT the plain space. The plain space is the one ignored code point the URL
  parser does not drop: it percent-encodes it (`my%20doc.pdf`), so the browser resolves the value
  the user typed. Every other ignored code point is removed by the parser (tab, LF, CR) or
  percent-encoded in the path.
- **A branch that does NOT know the shape returns the RAW value.** Stripping an unknown shape can
  RESOLVE an obfuscation: `java\tscript:alert(1)` would come back as `javascript:alert(1)`, an
  executable scheme in plain sight. The gate (`isSafeHref`) rejects both, but a normalizer that
  hands back an executable scheme string is one refactor away from storing one. The file-like
  branch is in this class too, for the same reason: its suffix test is loose enough that
  `java\tscript:alert(1) notes.md` matched it.

**The bare-domain branch decides on the view and REWRITES with the stored value.** Its `{2,}` floor
is what keeps a single-char suffix out (`a.b`, `notes.c`), so only plausible TLDs gain the `https://`
prefix — and a filename (`notes.md`, `report.pdf`) matches the same shape, which is why the
branch carries a file-extension exception at all. The exception is checked only when the value
carries no path, query or fragment: `docs/report.pdf` never reaches it.

**The ignored code points are gone from the stored href, not only from the decision.** A value
like `x.com\x00/../evil` is decided on `x.com/../evil` and stored as `https://x.com/../evil`,
because the rewrite returns the stored value. The browser resolves that against the host the value
named, so the branch adds a PREFIX and never a host of its own — the value cannot be
re-expressed as something it did not name.

`FILE_LIKE_EXTENSIONS` contains `md`, which is also Moldova's ccTLD, so `example.md` takes the
filename branch and is stored as a relative path. That is deliberately left alone: `notes.md` is
far likelier than `example.md` is a real host, and the fence pins the
filename case.

### Both shape heuristics are linear

`normalizeUrl` runs on every keystroke of the link form's URL field and once per link token of an
imported markdown document (up to `MAX_MARKDOWN_BYTES`, through `SafeLink.parseMarkdown`), where a
short hostile destination can be repeated thousands of times. So both shape tests are linear in the
destination length, not length-capped: a cap per value does not bound the total.

- **mailto**: `/^[^\s/@]+@[^\s@/]+$/`, one character-class run per side, so there is nothing to
  backtrack into.
- **bare domain**: a regex with two runs around a literal `.` would try every dot as the split.
  `isBareDomainShape` answers in one pass: a dot at index 1 or later with at least two characters
  between it and the first `/` or the end.

`link-url.dom.test.ts` gives each shape a two-magnitude time budget, since one sample cannot see a
quadratic (§15 of `editor-audit-lessons.md`), and compares `normalizeUrl` with a reference pattern
over every short string of `a b . @ / ? # -`. `MAX_SHAPE_TEST_LENGTH` bounds the pattern the find
bar hands to RE2JS (`state/find.svelte.ts`).

The loopback branch is linear too, so its parity with `isSafeHref` holds at any length.

## Three href gates, read as a family

They are deliberately three, not one ladder, and the differences are the point.

| Gate                  | Accepts                                                    | Where                                                          |
| --------------------- | ---------------------------------------------------------- | -------------------------------------------------------------- |
| `isSafeHref`          | allowlisted scheme + relative, including protocol-relative | `link-url.ts` — the link/navigation shape                      |
| `isFetchableImageUrl` | `http(s)` or relative; rejects `//host/…` and `#anchor`    | `link-url.ts` — the image `src` shape                          |
| `safeHrefOrNull`      | reject the scheme, THEN normalize                          | `link-url.ts` — the two-step gate every href-writing path uses |

`isSafeHref` deliberately allows protocol-relative links (a navigation the user can see and back
out of), while an `<img src>` is a silent subresource fetch that would leak the reader's IP and
Referer — so `isFetchableImageUrl` rejects `//host/…`. The upload/insert path uses it for both the
returned URL and the JSON body.

**`isSafeHref` answers for STORAGE; `isRenderableHref` answers for RENDERING and OPENING, and the
two differ by `file:` and UNC paths.** `file:` is in the store allowlist so a typed local path
round-trips through markdown export → import, and it is deliberately absent from the render gate: a
stored `file:///…` — or the Windows UNC form `file://server/share`, which makes the reader's machine
authenticate to a remote host — must not be a live navigation, and in the desktop build it was one.
`SafeLink`'s `isAllowedUri`, the context menu's Open/Copy pair, `LinkPreviewCard`, `LinkForm`'s open
anchor and `openInNewTab` all read the render gate; the `safe-content.ts` audit and `SafeLink`'s
markdown parse/render keep the store gate. `safeRenderableHrefOrNull` is the render-side two-step
form, beside `safeHrefOrNull`.

**A UNC path is refused at render for the same reason.** `\\host\share`, `\/host` and `/\host`
pass the store gate, because `parserView` folds `\` to `/` and a browser does read them as
`//host`. Word, and a page served from `file:`, open a network share instead. The test runs on the
value before that folding, so `//host` stays a link. The Word export writes `//host` as
`https://host`, having no page to take the scheme from. Relative links are written as they are.

The bubble judges the stored URL, so Open, Copy URL and `needsSafeHref` actions are disabled on a
refused link. A host's menu action gets `''` as its `ctx.href` (`actionHref`). See
[editor-bubbles-actions.md](editor-bubbles-actions.md) §link.href.

**`safeHrefOrNull` is used by _every_ href-writing path, `applyLink` included.** Normalizing first
and gating second would be a second implementation of the contract where an `href` enters the
document.

**Apply compares the label against the whole link.** With a caret inside a link, `applyLink`
extends to the mark range before asking whether the display text changed, and puts the caret back
afterwards. Compared against the empty selection, every label read as changed and was rewritten as
plain text, losing bold and colour. A changed text is written back, so the form seeds a label whole
or leaves the field empty ("keep"); a truncated seed would cut the link.

**It does not coerce.** The gate takes `unknown` and answers `null` for a non-string, so
`safeHrefOrNull({a: 1})` is `null` rather than `'[object Object]'`. A non-string is not a URL, and
typing the parameter `unknown` keeps tiptap's `any` attributes from slipping through unchecked.

A gate that normalizes to nothing is one `null`, and skipping that second check in the image
renderer in `extensions.ts` emits `![](<>)`. `isSafeHref` rejects what `normalizeUrl` trims
away to empty, so the two cannot disagree.

**The depth cap is not a substitute for a TYPE gate on `href`.** tiptap's `isAllowedUri` calls
`uri.replace` and throws on a truthy non-string, the Link mark declares `href` with no type, and the
client mount runs no audit: a stored `href: 12345` would throw inside `Link.renderHTML` on every
mount. `SafeLink` puts a `typeof` test in front, so a non-string renders an inert `<a href="">`.
The audit's type test ([editor-content-walkers.md](editor-content-walkers.md)) is the earlier gate,
and the only one that rejects rather than neutralises.

**`isFetchableImageUrl` judges the _shape_, not the origin:** it deliberately permits any `https`
host, so a CDN or absolute asset URL still works. The `isRelativeRef` prefix set it shares with
the link gate also admits `./x` and `../x`, which resolve same-origin, so the third-party leak the
predicate exists to stop is still stopped. `#anchor` is in that set too and is taken back off.
