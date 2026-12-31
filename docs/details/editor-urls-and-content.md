# Editor URLs: normalization and the href gates

`link-url.ts` normalizes a typed URL and holds the three href gates; `link-commands.ts` opens and applies
a link, and `markdown-escapes.ts` writes one. This is the
URL half of three documents: the stored-content half is
[editor-safe-content.md](editor-safe-content.md), and the server half (the
importer's schema normalization and the `.docx` pair) is
[editor-docx.md](editor-docx.md).

Everything here is shared by more than one caller, and each of these rules had a
second implementation somewhere until the caller list stopped growing.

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
a C0-and-space-only class let `javascript\u200B:alert(1)` fail the `^[a-z][a-z0-9+.-]*:` test, read
as "scheme-less, therefore relative", and be stored — while `SafeLink`'s `isAllowedUri` strips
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

`parserView` strips all of `\x00-\x20`, so the file-like branch (`notes.md` / `report.pdf`,
which exists so a filename is not turned into a bogus `https://` host) returns the RAW value
rather than the stripped one — returning the view renamed the file, so
`normalizeUrl('my notes.md')` came back as `'mynotes.md'`, and through `safeHrefOrNull` that
corrupted path is what got STORED. A bare spaced _filename_ reaches that branch rather than the
`isRelativeRef` one — it has no `.`/`/` prefix to match on — which is why the two halves are
fenced separately and the conjunction is not.

**The repair generalised, and the generalisation is the rule.** The file-like branch was the only
one that returned the raw value, so the OTHER branches were still storing the view — and the view
has every space removed from the middle of the URL. `normalizeUrl('https://example.com/my
doc.pdf')` came back as `'https://example.com/mydoc.pdf'`: a link to a DIFFERENT resource, stored
without an error anywhere. The two answers disagreed, which is the shape of the defect rather than
a decision.

So there is now ONE rule for what a branch returns, and it is the rule the file-like branch was
already an instance of:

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
far likelier in a knowledge base than `example.md` is a real host, and the fence pins the
filename case.

### Both shape heuristics are linear

`normalizeUrl` runs on every keystroke of the link form's URL field and once per link token of an
imported markdown document. A short attacker-chosen destination is enough to matter, and the same
value is one link destination in a 10 MB `MAX_MARKDOWN_BYTES` document on an authenticated import
route (`server/to-json.ts` → `SafeLink.parseMarkdown`, once per token). Both shape tests are
therefore linear in the destination length — not merely length-capped.

**The mailto pattern.** It used to read `/^[^\s/@]+@[^\s@/]+(?:\.[^.\s@/]+)*$/`. The trailing group
was inert: `[^\s@/]+` already admits `.`, so it could always swallow the whole host and leave the
group matching zero times. It contributed no acceptance, only BACKTRACKING — every dot became an
extra decomposition of the same run — so a failing tail forced the engine through all of them.
Measured through `safeHrefOrNull` on `'a@a' + '.a'.repeat(n) + '/x'` (the `/x` tail is the FAILING
shape), the cost was 35 ms at 3,200 dots, 561 ms at 12,800, and **13,973 ms at 64,000**. The
pattern is now `/^[^\s/@]+@[^\s@/]+$/`: one character-class run per side, nothing to backtrack
into, and an identity on the accept set (fenced exhaustively by the differential test below).

**The bare-domain pattern.** `/^[^\s/]+\.[^\s/]{2,}([/?#].*)?$/` had two overlapping `[^\s/]` runs
across the literal `.`, so every dot was a split candidate in the raw string. The test runs on the
PARSER VIEW, and the ignored class is a strict superset of `\s`, so no whitespace ever reaches it —
`/` is the only character that can cut the token. With that, the pattern reduces to "a dot at
index >= 1 with at least two characters between it and the first `/` or the end", which
`isBareDomainShape` answers in one pass.

**Why the ceiling is gone.** `MAX_SHAPE_TEST_LENGTH` was a per-value bound, and the quantity that
mattered was the aggregate. Measured end to end through `markdownToPageContent` (the importer →
`SafeLink.parseMarkdown` → `safeHrefOrNull` → `normalizeUrl`), two 6 MB documents of 3,000
destinations each took 4.3 s benign and **14.4 s** hostile — about ten seconds of pure
backtracking on the authenticated route, inside a document cap that was never exceeded. Linear
tests remove the amplification instead of capping it one value at a time, so the two URL branches
no longer gate. `MAX_SHAPE_TEST_LENGTH` still bounds the pattern the find bar hands to RE2JS
(`state/find.svelte.ts`).

The durable claim is `link-url.dom.test.ts`. Each shape has a two-magnitude budget — a fence that
samples one coordinate on a quadratic curve cannot see growth, because 400 dots cost 4 ms and the
assertion passes (§15 of `editor-audit-lessons.md`). And a differential test runs every short
string over `a b . @ / ? # -` through `normalizeUrl` against the patterns that used to ship, plus
a table of the cases a hand-written reader gets wrong: the FIRST dot is the witness (a label may
contain dots), the two-character floor, `/` cutting the token, and `?`/`#` as ordinary token
characters.

The loopback branch is linear and was always ungated, so its parity with `isSafeHref` holds at
any length.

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
[editor-bubbles.md](editor-bubbles.md) §link.href.

**`safeHrefOrNull` is the single two-step href gate, and it is used by _every_ href-writing
path, `applyLink` included.** Normalizing first and gating second is a second implementation of
the module's stated contract in the one place that writes an `href` into the document, which is
the shape that becomes a hole when either half changes. Both orders reject the same values
today, so the difference is structural rather than live.

**Apply compares the label against the whole link.** With a caret inside a link, `applyLink`
extends to the mark range before asking whether the display text changed, and puts the caret back
afterwards. Compared against the empty selection, every label read as changed and was rewritten as
plain text, losing bold and colour. A changed text is written back, so the form seeds a label whole
or leaves the field empty ("keep"); a truncated seed would cut the link.

**It does not coerce.** The gate takes `unknown` and answers `null` for a non-string, so
`safeHrefOrNull({a: 1})` is `null` rather than `'[object Object]'` — the value
`extensions.ts`'s image renderer would have written into `markdownDestination(src)` as
`![alt](<%5Bobject%20Object%5D>)`. A non-string is not a URL, and a coercion would also be a compile hole: an `unknown` parameter lets
`extensions.ts` pass `node.attrs?.src` (which tiptap types as `any`) with no error at all.
`typeof raw !== 'string'` is the answer
`safe-content.ts#isSafeStringAttr` already gives, from one shared rule.

A gate that normalizes to nothing is one `null`, and skipping that second check in the image
renderer in `extensions.ts` emits `![](<>)`. `isSafeHref` rejects what `normalizeUrl` trims
away to empty, so the two cannot disagree.

**The depth cap is not a substitute for a TYPE gate on `href`.** `safe-content.ts` argues that
an attribute escaping the depth-capped walk cannot then escape the RENDER, naming tiptap's own
`isAllowedUri` as the backstop for a link `href`. But `isAllowedUri` is a VALUE gate: it ends in
`uri.replace(UNICODE_WHITESPACE_REGEX_GLOBAL, "")` and throws `TypeError: uri.replace is not a
function` on a non-string truthy `href`. It only ever does not crash because ProseMirror normally
guarantees the type, and it does not here — the Link mark declares `href` with no attribute type,
so `computeAttrs` runs no `validate` and nothing coerces it. The client mount runs no audit, so a
stored non-string `href` reaches the mark and throws inside
`Link.renderHTML` on every reader's mount: the permanent "The editor failed to load." panel,
whose Retry re-runs the same failing mount. `SafeLink` configures `isAllowedUri` with a `typeof`
test in front of tiptap's own helper, so a non-string href takes tiptap's "rejected" branch —
`<a href="">`, inert — instead. `isSafeStringAttr` therefore stays load-bearing rather than
redundant: the walk is the cheaper, earlier rejection, and the only one that rejects rather than
neutralises. See [editor-safe-content.md](editor-safe-content.md).

**`isFetchableImageUrl` judges the _shape_, not the origin:** it deliberately permits any `https`
host, so a CDN or absolute asset URL still works. The `isRelativeRef` prefix set it shares with
the link gate also admits `./x` and `../x`, which resolve same-origin, so the third-party leak the
predicate exists to stop is still stopped. `#anchor` is in that set too and is taken back off.

**Reading `isSafeHref` at all three gates quietly lets a protocol-relative image through**, while
each docstring claims otherwise — the WordPress importer's `safeRemoteUrl` does
`new URL(src)` with no base, so a `//host/…` src throws, the re-host rewrite never fires, and
the markdown image reaches a saved page untouched.
