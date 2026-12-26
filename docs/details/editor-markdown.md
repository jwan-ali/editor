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
- **`!` before a link**, which makes an image.
- **`|` in a table cell**, in text and in link attributes.

Link and image destinations are escaped by `markdownDestination`, outside this pass:
[editor-urls-and-content.md](editor-urls-and-content.md) says why a `&` can become `%26`.

## Line breaks written as `<br>`

A newline is used where it works. `<br>` is used where it does not:

- in a heading, which is one line;
- in a list or task item, where the lexer checks an unindented continuation line
  after cutting off its first characters, and can end the item there;
- in a run of breaks, at the start of a paragraph, or before a blank line, where a
  newline would end the paragraph;
- in a table cell (upstream does this).

## Reading it back on a server

The importer has no `DOMParser`, so upstream keeps every inline HTML tag as
literal text. `markdownReaders`, part of the server extension set, reads what the
serializer writes: `<br>`, `<em>`, `<strong>` and numeric references. Foreign
markdown using those is read the same way. A `<br>` in code stays text.

An empty quote (`>`) or numbered item (`1. `) parses into a node with no content.
`normaliseForSchema` fills it, where the import used to be refused.

## Testing

`markdown-text.dom.test.ts` compares the whole document after a round trip, both
without a `DOMParser` and with one. A case belongs there, not in an assertion on
the markdown string: the string is free to change while it reads back the same.
