# Markdown text and line breaks

Stored documents are JSON. Markdown is `getMarkdown()` going out and
`markdownToPageContent` coming in. The rule: **text stays text, and a block stays
the block it was.** What markdown cannot express is listed in the README under
"Markdown limits". Code delimiters are
[editor-code-blocks.md §Markdown delimiters](editor-code-blocks.md#markdown-delimiters).

## Why a pass in front of the serializer

`@tiptap/markdown` backslash-escapes the inline delimiters and encodes `<`, `>`
and `&`, and nothing else. It has no hook for one character in context, and it
escapes whatever a text node holds. So `prepareTextForMarkdown`
(`markdown-text.ts`) puts noncharacter placeholders into a copy of the document,
and `restoreMarkdownEscapes` turns them into a backslash, a numeric reference or
`<br>` afterwards. It records only the positions it changes, because
A host may call `getMarkdown()` on every `onchange`.

The placeholders are U+FDD0 to U+FDD3. A paste or stored JSON can hold them too, and one
restored from the document would write a backslash, a `<br>` or a reference of the author's
choosing, after the URL gate had read something else. `stripPlaceholders` removes them from
every string before the pass, so they never appear in the output.

## What it escapes

- **Line starts** that would open another block: `#`, `-`, `+`, `1.`, a rule, a
  setext underline, a table delimiter row, and four columns of indent. The
  ordered list also accepts letters and roman numerals, so `Dr. Who` opening a
  paragraph is written `Dr\. Who`. A marked character is left alone, because the
  delimiter in front of it already does the job.
- **A trailing `#`** in a heading, which closes the heading.
- **`++` and `==`** once a textblock holds two of them. A table cell needs only
  one, because its paragraphs share a line. Inside underline or highlight the
  character is a reference, since a backslash does not stop the closing pattern.
- **Neighbours of `**`, `*` and `~~`.** CommonMark ignores a delimiter between a
  word and punctuation, so `a**(b)**c` is literal asterisks. The letter outside
  becomes a numeric reference: `&#97;**(b)**&#99;`.
- **Formatting on blank text** is dropped. `**  **` is not bold, and `~~~~` opens
  a code fence.
- **`(` after `]` in link text.** `marked` takes `\[` `\]` off a link label and reads it again,
  so `[a](javascript:…)` as link text would be a link.
- **The `.` or `:` of a bare address** that formatting, code or a link follows without a space,
  as a reference. `marked` runs an address on to the next space or `<`, so the backtick or
  bracket is lost and the code or link title behind it is live HTML.
- **Strikethrough that code follows directly** is written `<del>`. Where `marked` cannot pair a
  `~~`, it takes a backtick after it as text too.
- **The marker of an empty list item** with more under it has no space after it: `- ` alone is
  text to `marked`, and the code under it was live HTML.

A refused link is dropped before these guards, which would otherwise take its text for a link.
They answer what `marked` and `markdown-it` were seen to do. Neither they nor any list of escapes
makes raw HTML from a reader safe, which is why the README says to sanitize it.

Upstream escapes two more, and this pass must not repeat either, because two backslashes leave
the character bare: a `!` before a link, which would make an image, and every `|` in a table cell,
in text and in link and image attributes, which would split the row and leave HTML after it live.
`markdown-text.dom.test.ts` holds both.

Image alt text is outside this pass too, because it is an attribute and upstream encodes nothing
in it. `markdownAlt` escapes `\`, `[`, `]` and backticks, and writes `&`, `<` and `>` as
references: with an unpaired backtick `marked` does not read `![…]` as an image, and HTML in the
alt or title would be live. `marked` hands alt text over unread, so the image's `parseMarkdown`
undoes this with `readMarkdownAlt`.

Link and image titles are outside it as well. `markdownTitle` escapes `"` with a backslash and
writes `\`, `&`, `<` and `>` as references. It must not write `\\`: `marked` reads `\\"` as an
escaped quote, so a title ending in a backslash ran on into the next link or code span, and HTML
there was live. `marked` hands the references over unread, so both `parseMarkdown` halves undo
them with `readMarkdownTitle`.

Link and image destinations are escaped by `markdownDestination`, outside this pass:
[editor-urls-and-content.md](editor-urls-and-content.md) says why a `&` can become `%26`.

## Where code would stop being code

A reader takes a fence for more of the text above when what should hold it is not read as a list,
and HTML in the code is then live. `layOutLists` answers that:

- **What is under a numbered item** is indented by the marker's width: three spaces under `1. `,
  four under `10. `. Two left an inner list beside its parent.
- **A blank line** goes before a list that cannot interrupt a paragraph (one not starting at 1,
  or whose first item is empty), and before code, or what holds it, under a lettered or roman
  item. No reader but this editor takes `a.` for a marker, so there the code is read as an
  indented block, fences and all. It goes under no empty marker, where it would end the item.

A table row is one line, on which a fence holds nothing. A code block in a cell is written as one
code span per line, and it reads back that way. In a cell of several blocks, lists, quotes and
inner tables are unwrapped first: upstream joins what each holds with nothing between.

## Line breaks written as `<br>`

A newline is used where it works. `<br>` is used where it does not:

- in a heading, which is one line;
- in a list or task item, where the lexer checks an unindented continuation line
  after cutting off its first characters, and can end the item there;
- in a run of breaks, at the start of a paragraph, or before a blank line, where a
  newline would end the paragraph;
- in a table cell (upstream does this).

A newline in text is written `&#10;` where a real one would leave a blank line or a `<br>` on a
line of its own, which splits a link or opens an HTML block: after nothing but blanks or breaks,
and anywhere in a heading, table cell or list item. A carriage return is always written `&#13;`.

## Reading it back on a server

The importer has no `DOMParser`, so upstream keeps every inline HTML tag as
literal text. `markdownReaders`, part of the server extension set, reads what the
serializer writes (`<br>`, `<em>`, `<strong>` and numeric references) and what the
Word converter writes (also `<del>`). Foreign markdown using those is read the same
way. A `<br>` in code stays text.

An empty quote (`>`) or numbered item (`1. `) parses into a node with no content.
`normaliseForSchema` fills it, or the import would be refused.

Upstream's ordered list takes one column too few off what is under an item, which gave code
there a space. `readListIndents` takes it off first, only where a line is indented by the full
width of the marker, so an earlier export's two spaces read as they did.

Two things are kept that the parser alone would lose, on import and on paste:

- A refused image address leaves its description as text. Where that is where a block goes, it
  is wrapped in a paragraph (`wrapLoose`), or the whole document would be refused. Export does the
  same, with the alt text escaped as it is inside `![…]`. Both ask `isStorableImageSource`, so a
  `//host/x` that is safe as a link is still refused as an image.
- A table row with more cells than its header keeps them: `marked` drops them, so
  `keepExtraCells` widens the table with empty cells. A merged cell in a Word import is one
  way to get such a row. The merge is not restored, so cells can sit under another column.
  A table that would widen past 50,000 cells is refused.

## Pasting Markdown

A paste stays literal ([editor-clipboard.md](editor-clipboard.md#paste-and-drop) says why). When it
looks like Markdown, `MarkdownOffer.svelte` shows "Looks like Markdown · Convert · ✕" over the
top right corner of the text, under the toolbar.

**When it is offered** (`markdown-paste.ts`):

- The clipboard has plain text and no `text/html` or file, or VS Code says it came from a
  Markdown file. That one arrives as a code block, and Convert replaces the block. Word, Google
  Docs and other formatted pastes get no offer.
- The caret is not in code, and the text is at most 100,000 characters. The parser slows down
  faster than the text grows: in Chromium, about 1s at 50,000 and 3s at 100,000.
- The text has a `#` heading line, a fenced block, two list lines, two quote lines, a table
  separator row, a `[text](url)` link or `**bold**`. One `*`, `__init__` and `a**2 + b**2` do
  not count.

**Convert** parses the clipboard's text, not the document's (the plain paste dropped its blank
lines), and replaces what the paste inserted. A first or last paragraph joins the text around
it. It is one undo step, so Ctrl+Z brings back the literal paste. A soft line break becomes a
`<br>`: the paste showed those as lines.

The parser's JSON is not valid for the editor's schema as it comes, so Convert puts it through
the import's repair ([editor-docx.md](editor-docx.md#serverto-jsonts-normalizes-the-parsers-json-to-the-schema),
`schema-repair.ts`). Two things differ from what the Markdown says:

- An image inside a line, a heading or a table cell becomes a block after it. The editor's
  image is a block with no link, so a linked badge keeps its picture and loses its address.
- Inline code takes no other mark, so `**` around it is dropped. A link on it stays and the
  code style goes, as on import: the address is what cannot be typed again.

The import differs on a linked image: it writes the address as a link under the picture
(`keepImageLinks`, only in the server extension set).

If a conversion still fails, the box stays, says so, and offers only ✕. The text is untouched.

The result is checked like any other paste
([editor-stored-documents.md](editor-stored-documents.md#pasted-slices)). Raw HTML in the text is read
as HTML, as Markdown does; a tag HTML does not have, such as `List<String>`, stays text.

The offer is withdrawn by typing, moving the caret, a press or focus elsewhere, Escape, a mode
change and `setValue`.

**Placement.** The box is docked to the top right of what is on screen of the editor, below the
sticky toolbar and beside the scrollbar, so it is in one place however long the paste is, and it
hides only with the editor itself. In an editor under 480px it drops the "Looks like
Markdown" label and keeps the buttons, so it covers less of the first line; the announcement and
the group's name still say it, and a failure message is always shown. It floats: a row would push the text down and pull it back
when typing withdraws the offer. Scrolling must not withdraw it: a swipe and a press on a
scrollbar are let through (a tap is read from its `click`), and so is the focus that a scrollbar
drag gives to the wrapper around the editor. The keys are in
[editor-keyboard.md](editor-keyboard.md#mount-keyboardts-keydown).

## Testing

`markdown-text.dom.test.ts` compares the whole document after a round trip, both
without a `DOMParser` and with one. A case belongs there, not in an assertion on
the markdown string: the string is free to change while it reads back the same.
