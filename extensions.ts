// Single source of truth for Tiptap extension sets, shared by Editor.svelte,
// server/to-json.ts and server/word/export.ts.
// Each factory dynamically imports only the extensions it needs so the
// tiptap graph never loads at startup.
//
// **This module must never statically import a RUNTIME value from `@tiptap/*`.**
// `import type` is free (erased at build), but a static value import drags the
// whole package into whichever chunk pulls this module — and `index.ts`
// re-exports these factories, so that chunk is the EAGER host barrel: one static
// hop for `Extension`/`getStyleProperty` here was enough for a 6 kB barrel chunk
// to statically import a 305 kB `@tiptap/core` chunk, so every editor page paid
// the whole graph before the skeleton could paint — the opposite of what
// `mount-editor.ts`'s deferred graph is for. Use `loadCore()` (or one of the
// `import()` calls below) instead; `surface.test.ts` is the fence that keeps it
// that way.
//
// All three sets are the SAME base (StarterKit with Link/CodeBlock disabled +
// SafeLink + Image + a code block + the table node set + task list) plus per-surface
// deltas. The base lives in `baseExtensions()` so a node-registration change
// cannot drift between the editor, the import parser and the exporter.

import type { Extensions, MarkdownParseHelpers, MarkdownToken } from '@tiptap/core';
import { isSafeCssColor, MAX_SHAPE_TEST_LENGTH } from './constants';
import { markdownAlt, markdownDestination, markdownTitle, safeHrefOrNull } from './link-url';
import { withGatedCodeLanguage } from './code-block-language';
import {
	isSafeImageSource,
	isSafeTableSpan,
	isStorableImageSource,
	TABLE_ALIGNMENTS,
	TEXT_ALIGNMENTS
} from './safe-content';
// NOT `editor-menus#warnOnce`: that module pulls the whole lucide icon set in,
// and `editor-menus` itself reaches `table-handles` → this file, so importing it
// here is a cycle. `defer.ts` is dependency-free and owns the DEV-only gate.
import { reportDegradation } from './state/defer';

type AnyExtension = Extensions[number];

/** The one `@tiptap/core` read for this module, for the same reason the header
 * says: a static value import would put the package in the eager host barrel.
 * Every factory below already awaits, so this is awaited inline with them. */
function loadCore() {
	return import('@tiptap/core');
}

/** `Extension.create` as an injected value, so the two keymap factories stay
 * synchronous helpers instead of reading a module-level mutable binding. */
type CoreExtension = Awaited<ReturnType<typeof loadCore>>['Extension'];

/** `mergeAttributes` as an injected value — the second read in this module, and
 * for the same reason as {@link CoreExtension}: a static value import would put
 * `@tiptap/core` in the eager host barrel. `safeImage`/`safeTableCell` are
 * synchronous helpers holding already-built extensions, so they cannot await;
 * the caller resolves this once and hands it in. */
type CoreMergeAttributes = Awaited<ReturnType<typeof loadCore>>['mergeAttributes'];

/** `getStyleProperty` as an injected value — the one read in `stylingExtensions`,
 * inside `parseHTML`, i.e. long after the factory resolved. */
type CoreGetStyleProperty = Awaited<ReturnType<typeof loadCore>>['getStyleProperty'];

function safeImage(image: AnyExtension, mergeAttributes: CoreMergeAttributes): AnyExtension {
	// The extension context tiptap binds onto every config method (see
	// `getExtensionField`: `.bind({ name, options, storage, parent })`). `this` is
	// untyped on the `Partial<...>` the config object infers to, so the one shape
	// used is declared here rather than reached for with a cast at each site.
	type Ctx = { options: { HTMLAttributes?: Record<string, unknown> } };
	return image.extend({
		parseHTML() {
			return [
				{
					tag: 'img[src]',
					// The STORE gate, not the render gate: this is content
					// ARRIVING (a paste or an import), and inline base64 is never
					// persisted. The render gate is looser by exactly the inert
					// `data:` case, which has no business arriving from outside.
					getAttrs: (element: HTMLElement) =>
						isStorableImageSource(element.getAttribute('src')) ? null : false
				}
			];
		},
		renderHTML(
			this: Ctx,
			{
				node,
				HTMLAttributes
			}: {
				node: { attrs?: Record<string, unknown> };
				HTMLAttributes: Record<string, unknown>;
			}
		) {
			const src = typeof node.attrs?.src === 'string' ? node.attrs.src : '';
			if (isSafeImageSource(src))
				return ['img', mergeAttributes(this.options.HTMLAttributes ?? {}, HTMLAttributes)];
			// Drop `src` rather than blanking it: `<img src="">` is NOT inert —
			// the browser resolves it against the document URL and re-requests
			// the current page as an image. The merge has to happen on BOTH
			// branches: overriding `renderHTML` replaces upstream's
			// `mergeAttributes(this.options.HTMLAttributes, …)` wholesale, so a
			// host-configured node attribute set was silently discarded on every
			// render while the extension still advertised it.
			const { src: _dropped, ...safeAttrs } = HTMLAttributes;
			return ['img', mergeAttributes(this.options.HTMLAttributes ?? {}, safeAttrs)];
		},
		parseMarkdown: (token: MarkdownToken, helpers: MarkdownParseHelpers) => {
			// Reject unsafe schemes, then normalize — one gate so the image and
			// link parse paths cannot drift. `safeHrefOrNull` folds both steps.
			const src = safeHrefOrNull(token.href);
			// …and then the SHAPE gate the `parseHTML` half above already
			// applies. `safeHrefOrNull` resolves through `isSafeHref`, which
			// deliberately ALLOWS a protocol-relative link (`//host/x`) — a
			// navigation a user can see and back out of. An `<img src>` is a
			// silent subresource fetch that would leak the reader's IP and
			// Referer, so this is `isStorableImageSource`, the stricter
			// sibling, exactly as the HTML parse path uses. Without this the
			// two halves of ONE extension disagreed about the same node's
			// attribute, and a `//host/x` src from an imported markdown
			// document reached the store (the WordPress importer's
			// `safeRemoteUrl` does `new URL(src)` with no base, so it throws
			// and the re-host rewrite never fires).
			if (!src || !isStorableImageSource(src)) {
				const text = String(token.text ?? '');
				return text ? helpers.createTextNode(text) : [];
			}
			return helpers.createNode('image', {
				src,
				title: token.title || null,
				alt: token.text || null
			});
		},
		renderMarkdown: (node: { attrs?: Record<string, unknown> }) => {
			// `safeHrefOrNull` also rejects the values that normalize to empty
			// (whitespace-only, Unicode-space-only), which would otherwise emit
			// a broken `![](<>)` destination that re-imports with no source.
			// The degraded branch below still ESCAPES: returning the alt raw
			// emitted `](x) ![y` verbatim, which re-parses as inline markdown on
			// the way back in. The escape is not optional on either branch.
			const src = safeHrefOrNull(node.attrs?.src);
			const alt = markdownAlt(String(node.attrs?.alt ?? ''));
			if (!src) return alt;
			const title = String(node.attrs?.title ?? '');
			const destination = markdownDestination(src);
			return title
				? `![${alt}](${destination} "${markdownTitle(title)}")`
				: `![${alt}](${destination})`;
		}
	});
}

/**
 * The render-time backstop for a table cell's `align`, and the reason it needs
 * a docstring: the gate was SECURITY-shaped and it turned out to be doing
 * something else entirely.
 *
 * `@tiptap/extension-table` declares `align` as an attribute whose
 * `renderHTML` returns `{ style: \`text-align: ${attributes.align}\` }` — the
 * stored value interpolated into a live `style` attribute, with the same
 * unvalidated-render hole `safeTextAlign` below documents for `textAlign`. It
 * does NOT emit an `align` HTML attribute, and ProseMirror runs every
 * attribute through its own `renderHTML` BEFORE the node's `renderHTML` sees
 * `HTMLAttributes` — so by the time this function runs, the alignment has
 * already become a `style` string and `HTMLAttributes.align` is `undefined`.
 *
 * Reading `attrs.align` is the mistake this gate exists to prevent: tiptap never
 * emits it, so the `TABLE_ALIGNMENTS` test can never match, `delete attrs.style`
 * becomes the only live statement, and it strips the
 * injection AND every legitimate alignment, and `safe-content.ts`'s audit
 * (which accepts `align: 'center'` on the way IN) disagreed with the renderer
 * on the way OUT. Nothing caught it because `extensions.test.ts` asserted only
 * the *absence* of a bad value, which the delete satisfied.
 *
 * So the value has to be read back out of the `style` string the attribute
 * produced, and re-derived from the allow-list: parse the declaration, and
 * emit a style ONLY when the parsed value is a member. `center; position:
 * fixed` parses to `center; position: fixed`, which is not a member, so it
 * fails closed — which is the behaviour the gate is written for and must not
 * have.
 */
function safeTableCell(
	cell: AnyExtension,
	tag: 'td' | 'th',
	mergeAttributes: CoreMergeAttributes
): AnyExtension {
	return cell.extend({
		renderHTML(
			this: { options: { HTMLAttributes?: Record<string, unknown> } },
			{ HTMLAttributes }: { HTMLAttributes: Record<string, unknown> }
		) {
			const attrs = { ...HTMLAttributes };
			const align = readAlignFromStyle(attrs.style);
			delete attrs.align;
			delete attrs.style;
			if (align && TABLE_ALIGNMENTS.has(align)) attrs.style = `text-align: ${align}`;
			// The span clamp, the THIRD sink of `MAX_TABLE_SPAN` and the only one
			// that lives here. `safe-content.ts` rejects an out-of-range span at the
			// store gate and `mount-editor.ts` clamps the tree on the way in; this is
			// the render backstop for a value that arrived another way (an HTML paste
			// or an import that bypassed both). A `colspan` reaching the rendered
			// `colspan` attribute is what a browser and the DOCX exporter's
			// `createColGroup` both loop over, so dropping the attribute is what
			// actually stops the work — and dropping beats clamping to the ceiling,
			// which would still render a two-hundred-column cell.
			for (const span of ['colspan', 'rowspan'] as const) {
				const value = attrs[span];
				if (value != null && !isSafeTableSpan(value)) delete attrs[span];
			}
			// `mergeAttributes` on the way OUT, for the reason the image override
			// above records: replacing `renderHTML` replaces upstream's
			// `mergeAttributes(this.options.HTMLAttributes, …)` wholesale, so the
			// host's configured cell attributes were discarded on every render.
			// The gate's own deletes above run first, so a host cannot reintroduce
			// the unvetted `align`/`style` this exists to remove.
			return [tag, mergeAttributes(this.options.HTMLAttributes ?? {}, attrs), 0];
		}
	});
}

/**
 * Pull the `text-align` value back out of the `style` string
 * `@tiptap/extension-table`'s align attribute rendered.
 *
 * Deliberately NOT a general CSS parser and deliberately not a substring
 * search: the input is untrusted and the output is a decision about whether to
 * write a live `style` attribute, so the only thing that may survive is a
 * value that is an EXACT member of `TABLE_ALIGNMENTS`. A prefix match would
 * re-open the hole (`text-align: center; position: fixed`.startsWith the safe
 * value), which is why the whole declaration is trimmed and then compared
 * whole. Anything unparseable — a number, a `!important` suffix, an absent or
 * non-string `style` — is `null`, and `null` is not in the set.
 */
function readAlignFromStyle(style: unknown): string | null {
	if (typeof style !== 'string') return null;
	// `text-align:center`, and the trailing `;` tiptap's template does not add
	// but a hand-authored document can. Split on `;` so a smuggled SECOND
	// declaration is a separate entry rather than part of the value.
	for (const declaration of style.split(';')) {
		const colon = declaration.indexOf(':');
		if (colon === -1) continue;
		if (declaration.slice(0, colon).trim().toLowerCase() !== 'text-align') continue;
		const value = declaration
			.slice(colon + 1)
			.trim()
			.toLowerCase();
		return value === '' ? null : value;
	}
	return null;
}

/**
 * The render-time backstop for `textAlign`, and why it exists alongside
 * the audit in `safe-content.ts`.
 *
 * `@tiptap/extension-text-align` declares `textAlign` as a GLOBAL attribute
 * whose `renderHTML` returns `{ style: \`text-align: ${attributes.textAlign}\` }`
 * — the stored value interpolated into a live `style` attribute. Note what the
 * base does and does not check: its `parseHTML` validates against the
 * `alignments` option, its `renderHTML` consults nothing. So an attribute that
 * reached the schema by any route other than parsing (a stored document, an
 * import) was written through unvalidated.
 *
 * Every OTHER audited attribute has a second gate on the way out
 * (`isSafeImageSource` for an image `src`, `safeColor` for a colour, a
 * re-derivation from `TABLE_ALIGNMENTS` for a cell `align`, tiptap's own
 * `isAllowedUri` for a link `href`); without this one, `hasSafeContentAttributes`
 * is the sole enforcement — and the walk is depth-capped,
 * so a document nested past `MAX_CONTENT_WALK_DEPTH` is never checked at all.
 * Measured, at depth 0 vs depth 101 of the same payload: `isValidPageContent`
 * returned false and true respectively, and both rendered
 * `text-align: center; background: url("https://evil.example/beacon");` verbatim.
 *
 * Exported for `extensions.test.ts` only: the parity case below has to configure
 * `TextAlign` itself, and `createClientExtensions` hard-codes the shipped
 * `{ types: ['heading','paragraph'] }` with the default alignment list, which is
 * exactly the configuration that cannot observe the bug.
 *
 * This therefore REIMPLEMENTS the base's `addGlobalAttributes` rather than
 * patching it — the only public way to reach the base's field is through
 * `this.parent`, which is tiptap internals. `types`, `default` and `parseHTML`
 * are the base's own behaviour reproduced line for line; only `renderHTML`
 * differs, and it fails to "no alignment" rather than to "wrong alignment".
 * `extensions.test.ts` pins all three halves, so a tiptap change to this
 * option shape fails here rather than silently reverting the gate.
 */
export function safeTextAlign(align: AnyExtension): AnyExtension {
	return align.extend({
		addGlobalAttributes() {
			const options = this.options as {
				types: string[];
				alignments: string[];
				defaultAlignment: string | null;
			};
			// ONE list for both halves. `renderHTML` must consult the module's
			// `TEXT_ALIGNMENTS` — that set is the stored-content security gate
			// (`safe-content.ts` walks stored documents against it, and the walk is
			// depth-capped) — while `parseHTML` reads `options.alignments`, the base's
			// own behaviour. For the shipped `TextAlign.configure({ types: […] })`
			// they are equal, so nothing observed the gap. A host configuring
			// `alignments: ['start']` got a mark set that PARSED `start` and then
			// silently DROPPED it at render — fail-closed and therefore safe, but
			// lossy with no signal anywhere.
			//
			// Intersecting here makes the two halves agree by construction and
			// keeps the base's behaviour for every value the module can render, so
			// "reproduces the base line for line" still holds where it can be
			// observed. The dropped values are named rather than swallowed: a
			// silent config fault is the kind this module's own rules exist to
			// prevent, and DEV-only reporting is the documented answer for one.
			const allowed = options.alignments.filter((value) => TEXT_ALIGNMENTS.has(value));
			for (const dropped of options.alignments) {
				if (TEXT_ALIGNMENTS.has(dropped)) continue;
				if (reportedDropped.has(dropped)) continue;
				reportedDropped.add(dropped);
				reportDegradation(droppedTextAlignWarning(dropped));
			}
			return [
				{
					types: options.types,
					attributes: {
						textAlign: {
							default: options.defaultAlignment,
							parseHTML: (element: { style?: { textAlign?: string } }) => {
								const alignment = element.style?.textAlign;
								return alignment && allowed.includes(alignment)
									? alignment
									: options.defaultAlignment;
							},
							renderHTML: (attrs: Record<string, unknown>) => {
								const value = attrs.textAlign;
								if (typeof value !== 'string' || !TEXT_ALIGNMENTS.has(value)) return {};
								return { style: `text-align: ${value}` };
							}
						}
					}
				}
			];
		}
	});
}

/** One report per value. `addGlobalAttributes` runs on every schema build and a
 * bare `console` call here would repeat for every editor on the page, which is the
 * flood `editor-menus.ts#warnOnce` exists to prevent. A plain `Set` for the same
 * reason that module's ledger is one: this is module-private scratch state, read
 * by no `$derived`. */
const reportedDropped = new Set<string>();

/** Named, DEV-only, once per value. */
function droppedTextAlignWarning(value: string): string {
	return (
		`Editor: TextAlign alignments includes "${value}", which this module cannot render. ` +
		`It is dropped at parse time and never reaches the document. ` +
		`The renderable set is TEXT_ALIGNMENTS — see docs/details/editor-urls-and-content.md.`
	);
}

// ---------------------------------------------------------------------------
// Shared base
// ---------------------------------------------------------------------------

/**
 * The node/mark set every surface shares. StarterKit bundles Link + CodeBlock
 * — both disabled to avoid duplicate-name ProseMirror plugin crashes
 * (SafeLink / the caller's code block provide the real implementations).
 * TrailingNode is disabled too: it appends an empty paragraph after any
 * trailing non-paragraph block on the first transaction, so opening a page
 * that ends with a heading/image/table and clicking once lit the host's
 * dirty indicator with no visible change. Escaping a trailing node stays
 * possible through the GapCursor StarterKit still registers.
 */
function baseExtensions(
	parts: {
		StarterKit: {
			/**
			 * The options this function sets, and NOTHING else.
			 *
			 * `codeBlock` is `false | Partial<CodeBlockOptions>` in
			 * `StarterKitOptions`, and there is no `true`: leaving StarterKit's own
			 * code block ON means OMITTING the key, which is why the call site below
			 * passes `undefined` rather than `true`. The declared shape is therefore
			 * `codeBlock?: false` — optional, so `undefined` is assignable, and
			 * narrow enough that passing options by mistake is still a type error.
			 *
			 * Written as optionals rather than the all-literal object this used to
			 * declare, because that was a fence on WHICH options are configured, not
			 * on their types — and a parameter type is contravariant, so an extra
			 * literal is exactly what made it reject the legitimate caller.
			 */
			configure: (opts: { link?: false; codeBlock?: false; trailingNode?: false }) => AnyExtension;
		};
		SafeLink: AnyExtension;
		Image: AnyExtension;
		Table: AnyExtension;
		TableCell: AnyExtension;
		TableHeader: AnyExtension;
		TableRow: AnyExtension;
		TaskList: AnyExtension;
		TaskItem: { configure: (opts: { nested: boolean }) => AnyExtension };
		/** StarterKit's own plain code block, for the `codeBlock === null` fallback. */
		CodeBlock: AnyExtension;
	},
	/**
	 * The highlighting code block, or `null` when the grammar chunk was declined.
	 *
	 * `null` is NOT "no code block". StarterKit's own is configured OFF below and
	 * this slot is where the replacement goes, so passing `null` would drop the
	 * `codeBlock` node from the schema entirely — and a stored document containing
	 * one then fails to LOAD, which is a far worse outcome than rendering it
	 * unhighlighted. So `null` means "ask StarterKit for the plain one instead", and
	 * the degradation is exactly: correct node, correct schema, correct editing, no
	 * syntax colours and no language menu.
	 */
	codeBlock: AnyExtension | null,
	mergeAttributes: CoreMergeAttributes
): Extensions {
	return [
		parts.StarterKit.configure({
			link: false,
			// `false` UNCONDITIONALLY. It used to be `codeBlock === null ? undefined
			// : false`, on the reasoning that `undefined` means "keep the node in the
			// schema" — which is true, and was also true of `false` plus the plain
			// extension in the slot below. `undefined` left StarterKit's OWN
			// `@tiptap/extension-code-block` installed, and that extension's
			// `renderHTML` interpolates `node.attrs.language` into a class attribute
			// and its `renderMarkdown` into a fence delimiter, with NO language gate —
			// `withGatedCodeLanguage` was applied to the server set and to
			// `CodeBlockHighlight`, never here. That is a FOURTH sink for the
			// attribute whose other three `code-block-language.ts` was created to
			// cover, reachable whenever the content probe declines the grammar chunk.
			// There is no `true`; `StarterKitOptions` types this as
			// `false | Partial<CodeBlockOptions>`.
			codeBlock: false,
			trailingNode: false
		}),
		parts.SafeLink,
		safeImage(parts.Image, mergeAttributes),
		// The slot is conditional rather than filtered, so the array shape does not
		// depend on which extensions loaded — a filter would make the returned
		// length a function of a content probe, which is not a thing a reader of this
		// function can check. `null` resolves to StarterKit's plain code block,
		// GATED — the degradation is correct node, correct schema, correct editing
		// and no syntax colours, and it is not a hole in the language audit.
		...(codeBlock === null
			? [withGatedCodeLanguage(parts.CodeBlock, mergeAttributes)]
			: [codeBlock]),
		parts.Table,
		safeTableCell(parts.TableCell, 'td', mergeAttributes),
		safeTableCell(parts.TableHeader, 'th', mergeAttributes),
		parts.TableRow,
		parts.TaskList,
		parts.TaskItem.configure({ nested: true })
	];
}

/** The six shared dynamic imports (Tiptap nodes/marks, no surface-specifics). */
async function loadSharedParts() {
	const [
		{ StarterKit },
		{ SafeLink },
		{ Image },
		{ Table, TableCell, TableHeader, TableRow },
		{ TaskList },
		{ TaskItem },
		{ CodeBlock }
	] = await Promise.all([
		import('@tiptap/starter-kit'),
		import('./safe-link'),
		import('@tiptap/extension-image'),
		import('@tiptap/extension-table'),
		import('@tiptap/extension-task-list'),
		import('@tiptap/extension-task-item'),
		// The ungated plain code block, for the `codeBlock === null` fallback in
		// `baseExtensions`. Free in bundle terms: `@tiptap/starter-kit` depends on
		// this exact module, so the dynamic import resolves to the chunk already in
		// the graph rather than adding one — and without it the fallback branch had
		// no ungated-free way to obtain the extension at all.
		import('@tiptap/extension-code-block')
	]);
	return {
		StarterKit,
		SafeLink,
		Image,
		Table,
		TableCell,
		TableHeader,
		TableRow,
		TaskList,
		TaskItem,
		CodeBlock
	};
}

function safeColor(value: unknown): string | null {
	return isSafeCssColor(value) ? value.trim() : null;
}

/** JSON-only text styling (color / highlight / align) as an ordered delta. */
function stylingExtensions(
	parts: {
		TextStyle: AnyExtension;
		Color: AnyExtension;
		Highlight: AnyExtension;
		TextAlign: { configure: (opts: { types: string[] }) => AnyExtension };
	},
	readStyleProperty: CoreGetStyleProperty
): Extensions {
	const color = parts.Color.extend({
		addGlobalAttributes() {
			return [
				{
					types: this.options.types,
					attributes: {
						color: {
							default: null,
							parseHTML: (element: HTMLElement) =>
								safeColor(
									element.getAttribute('data-ed-color') ||
										element.style.getPropertyValue('--ed-authored-color') ||
										element.style.color
								),
							renderHTML: (attributes: { color?: string | null }) => {
								const color = safeColor(attributes.color);
								return color
									? {
											'data-ed-color': color,
											style: `--ed-authored-color: ${color}`
										}
									: {};
							}
						}
					}
				}
			];
		}
	});
	const highlight = parts.Highlight.configure({ multicolor: true }).extend({
		addAttributes() {
			return {
				color: {
					default: null,
					parseHTML: (element: HTMLElement) =>
						safeColor(
							element.getAttribute('data-ed-highlight') ||
								element.getAttribute('data-color') ||
								readStyleProperty(element, 'background-color')
						),
					renderHTML: (attributes: { color?: string | null }) => {
						const color = safeColor(attributes.color);
						return color
							? {
									'data-ed-highlight': color,
									// `var(--ed-on-tint)`, NOT a literal: the ink over an
									// authored highlight is a token (tokens.css), and the
									// stylesheet's own `[data-ed-highlight]` rule is DEAD
									// for these nodes — an inline `color` beats any
									// stylesheet rule, so a bare `#171717` here silently
									// overrode the token AND the host's re-skin of it, and
									// forced `@media print` to reach for `!important`.
									//
									// The FALLBACK is load-bearing: `--ed-on-tint` is
									// declared only on `.tiptap-wrap`/`.sc-*`/the code-lang
									// menu, and this inline style also travels to
									// `generateHTML()` output, which reaches the server DOCX
									// export and any host rendering a bare fragment with no
									// stylesheet. There the var() is invalid-at-computed-
									// value-time and `color` would resolve to `inherit`
									// (light-on-pastel, unreadable) instead of the value it
									// quotes.
									style: `background-color: ${color}; color: var(--ed-on-tint, #171717)`
								}
							: {};
					}
				}
			};
		}
	});
	return [
		parts.TextStyle,
		color,
		highlight,
		safeTextAlign(parts.TextAlign.configure({ types: ['heading', 'paragraph'] }))
	];
}

/** Horizontal-rule shortcut (Mod+Alt+--), the toolbar's Divider binding.
 * Client-only (edit affordance): the import/export sets stay keymap-free. */
function editorKeymap(Extension: CoreExtension): AnyExtension {
	return Extension.create({
		// `ed`-prefixed, not `weblars`-prefixed. An extension name is part of this
		// module's public surface: a ported host's `editor.extensions` array
		// contains these two strings, and they were named after the application
		// this module was copied FROM. That is the leak the portability contract is
		// about — `DEFAULT_WEBLARS_UPLOAD_URL` is a WebLARS *default* the editor
		// ignores unless a host passes `uploadUrl`, and an extension name is not
		// even configurable. The prefix matches the module's own class convention
		// (`ed-*` in the stylesheets).
		name: 'edEditorKeymap',
		addKeyboardShortcuts() {
			return {
				'Mod-Alt--': () => this.editor.commands.setHorizontalRule()
			};
		}
	});
}

/** Task-list toggle keymap (Mod+Shift+9, next to the bullet/ordered
 * Mod+Shift+8/7): tiptap ships no binding for `toggleTaskList`, so without
 * this the toolbar's shortcut label would promise a key that does nothing. */
function taskListKeymap(Extension: CoreExtension): AnyExtension {
	return Extension.create({
		name: 'edTaskListKeymap',
		addKeyboardShortcuts() {
			return {
				'Mod-Shift-9': () => {
					try {
						return this.editor.commands.toggleTaskList();
					} catch (error) {
						// Named cause, because `docs/editor.md` requires one for every
						// swallowed catch and "it threw" is not one.
						//
						// The likeliest cause is a teardown race — the editor destroyed
						// between the keydown dispatch and the command running — which is
						// RECOVERABLE-BY-DESIGN: `false` is the keymap's own decline
						// signal, tiptap's chaining turns it into a no-op rather than a
						// propagated error, and there is no status row on a keyboard
						// shortcut for it to report through.
						//
						// The cause that would NOT be benign is a schema/mark problem, and
						// it cannot be told apart here without threading the error. Since
						// the surrounding docstring exists BECAUSE "without this the
						// toolbar's shortcut label would promise a key that does nothing",
						// a silent dead binding is the failure this whole function is
						// about — so the DEV log is on the path where the distinction
						// cannot be made, and production stays silent.
						if (import.meta.env.DEV) console.warn('Editor: task-list shortcut threw.', error);
						return false;
					}
				}
			};
		}
	});
}

// ---------------------------------------------------------------------------
// Client (Editor.svelte)
// ---------------------------------------------------------------------------

/** Options for the client extension factory. */
export type ClientExtensionOpts = {
	/** Include / slash palette (edit mode only). */
	withSlash?: boolean;
	/**
	 * The document about to be loaded, for `mayHaveCodeBlock`. Omitting it — or
	 * passing anything falsy — answers YES, the expensive and safe direction.
	 */
	initialContent?: string | null;
};

/**
 * Might this stored document contain a code block? CONSERVATIVE BY DESIGN.
 *
 * `createClientExtensions` used to `import('./code-block-highlight')`
 * unconditionally, which put lowlight's whole `common` bundle — 37 grammars,
 * measured at 389 KB raw / **124 KB gzip** — on the critical path of EVERY
 * editor mount, including a readonly view of a document with no code block in
 * it at all. The extension's own module boundary was the only gate, and a
 * module boundary is not a question about the content.
 *
 * The asymmetry decides the shape. A false POSITIVE costs a wasted chunk fetch
 * on a document that did not need it. A false NEGATIVE costs the reader a
 * document whose code blocks render unhighlighted and whose language menu does
 * not exist — a functional regression, far worse than bytes. So every shape
 * this cannot cheaply rule out answers YES:
 *
 *  - not a string, or empty: unknown, and `mount-editor` falls back to
 *    `emptyDoc()` when `initialValue` does not parse — neither is visible here
 *  - a fence of either kind, or an INDENTED block: markdown's indented-code
 *    form has no marker, so "no fence" is not "no code block"
 *  - the stored-JSON node type (the shape `initialValue` actually has)
 *  - anything this cannot decide cheaply
 */
export function mayHaveCodeBlock(content: string | null | undefined): boolean {
	if (typeof content !== 'string') return true;
	const trimmed = content.trim();
	// Empty answers YES, not no: the reader can type a code block into an empty
	// document, and an unhighlighted one is a worse outcome than a wasted fetch.
	if (trimmed === '') return true;
	// The stored JSON shape: `{"type":"codeBlock","attrs":{"language":…}}`.
	if (/"type"\s*:\s*"codeBlock"/.test(trimmed)) return true;
	// Markdown. Fenced (``` or ~~~) and indented both, because an indented
	// block is indistinguishable from a continuation line without parsing.
	//
	// LENGTH-GATED, and the reason is the `m` flag. `\s` matches `\n`, and `^`
	// restarts at every line start, so each of the *k* line-starts inside a
	// blank-line run re-scans the rest of that run: 2 000 newlines took 7 ms,
	// 32 000 took 1 680 ms, and the ratio is a clean x4 per doubling — quadratic,
	// measured on Node 24. `initialContent` is a host-facing argument on the
	// PUBLIC barrel (`index.ts`), so a host passing a markdown document with a
	// long blank-line run blocked the main thread at mount. Nothing in WebLARS
	// hits it (all three in-repo callers pass single-line `JSON.stringify`), which
	// is exactly why it shipped.
	//
	// The gate answers YES past the ceiling, which is this function's documented
	// direction for anything it cannot cheaply decide — a document over 2 KB
	// without a fence is vanishingly rare to get wrong, and a wasted chunk fetch
	// is the cheap side of the asymmetry stated above. This is the same
	// `MAX_SHAPE_TEST_LENGTH` argument `link-url.ts` makes for its two
	// backtracking shape tests, for the same reason: a sample is not a bound.
	if (trimmed.length > MAX_SHAPE_TEST_LENGTH) return true;
	if (/^\s*(?:```|~~~)/m.test(trimmed)) return true;
	if (/^(?: {4}|\t)/m.test(trimmed)) return true;
	// The only shape left is a single line with no marker of any kind, which
	// cannot be a code block. Longer or multi-line is NOT confidently
	// decidable from here, so it answers yes.
	return !/^\s*\S[^\n]*$/.test(trimmed);
}

export async function createClientExtensions(opts: ClientExtensionOpts = {}): Promise<Extensions> {
	const { withSlash = false } = opts;
	// Decided BEFORE the `Promise.all` below, because the decision is what keeps
	// the grammars out of the array — asking afterwards would have loaded them.
	const withCodeBlocks = mayHaveCodeBlock(opts.initialContent);

	const [
		core,
		shared,
		{ Markdown },
		{ Placeholder },
		{ TextAlign },
		{ TextStyle },
		{ Color },
		{ Highlight },
		{ FindAndReplace },
		codeBlockMod,
		slashMod
	] = await Promise.all([
		loadCore(),
		loadSharedParts(),
		import('@tiptap/markdown'),
		import('@tiptap/extension-placeholder'),
		import('@tiptap/extension-text-align'),
		import('@tiptap/extension-text-style'),
		import('@tiptap/extension-color'),
		import('@tiptap/extension-highlight'),
		import('@tiptap/extension-find-and-replace'),
		withCodeBlocks ? import('./code-block-highlight') : Promise.resolve(null),
		withSlash ? import('./slash-command.svelte') : Promise.resolve(null)
	]);

	// The non-`common` grammars (powershell/dockerfile/nginx) load in the
	// background: awaiting them here blocked first paint on a best-effort
	// chunk (offline/slow networks delayed the whole mount). A saved
	// non-common block renders via the `highlightAuto` fallback until the
	// grammars land; the language menu ensures/rebuilds on open (see
	// code-block-highlight.ts), so nothing stays stale. Best-effort: a failed
	// chunk never rejects into the mount (the loader resolves silently and
	// retries on the next call).
	//
	// `CodeBlockHighlight` is `AnyExtension | null` — the honest shape now that
	// `mayHaveCodeBlock` can decline the chunk. `baseExtensions` asks StarterKit
	// for its PLAIN `CodeBlock` in that case, so the node and the schema are
	// unchanged either way; a document that turned out to have a code block after
	// all still loads and edits correctly, it just renders unhighlighted and has
	// no language menu. That is the deliberate cost of the cheap probe, and
	// `mayHaveCodeBlock` is conservative precisely to make it rare.
	const extensions: Extensions = [
		...baseExtensions(shared, codeBlockMod?.CodeBlockHighlight ?? null, core.mergeAttributes),
		// Markdown stays registered for `getMarkdown()` only — the form's
		// markdown tab is a read-only source view, see frontend-conventions.
		Markdown,
		// Task-list toggle key (see taskListKeymap above).
		taskListKeymap(core.Extension),
		editorKeymap(core.Extension),
		// Slash hint only when the palette exists (edit mode): a readonly
		// empty doc must not advertise a command that does nothing.
		Placeholder.configure({
			placeholder: withSlash ? "Type '/' for commands…" : 'Empty document',
			showOnlyWhenEditable: false
		}),
		// JSON-only formatting — stored inline, dropped from markdown export.
		// TextStyle must be registered or Color's setColor throws.
		...stylingExtensions({ TextStyle, Color, Highlight, TextAlign }, core.getStyleProperty),
		FindAndReplace.configure({ searchDebounceMs: 0, injectCSS: false })
	];

	if (slashMod) {
		extensions.push(slashMod.SlashCommand);
	}

	return extensions;
}

// ---------------------------------------------------------------------------
// Server: markdown → JSON (WordPress / Word import) and JSON → HTML → .docx
// (Word export). One shared factory — the two sets are intentionally
// identical (plain `CodeBlock`, not the client's `CodeBlockHighlight`: the
// lowlight plugin is render-only and the stored `language` attr is identical,
// so code blocks round-trip without server grammars). Two named aliases keep
// the call sites readable; a styling/schema change lands in both at once.
// ---------------------------------------------------------------------------

/** Base + styling delta shared by the import and export surfaces. */
async function createServerExtensions(): Promise<Extensions> {
	const [core, shared, { CodeBlock }, { TextAlign }, { TextStyle }, { Color }, { Highlight }] =
		await Promise.all([
			loadCore(),
			loadSharedParts(),
			import('@tiptap/extension-code-block'),
			import('@tiptap/extension-text-align'),
			import('@tiptap/extension-text-style'),
			import('@tiptap/extension-color'),
			import('@tiptap/extension-highlight')
		]);

	// Styling included (not stripped): an import that drops color/highlight/
	// align would silently lose formatting the editor can represent — the
	// server set mirrors the client schema minus interactive-only nodes.
	return [
		// The server set gets PLAIN `CodeBlock` — no lowlight, no node view — and
		// that is where the `language` gate was missing entirely.
		//
		// The audit names two sinks for `codeBlock.language`: the `class`
		// attribute and the markdown fence delimiter. The client path re-gated the
		// class through the node view; the server path has no node view, so
		// `generateHTML` here ran upstream's `renderHTML` and interpolated the
		// stored string straight into a class attribute — where a space splits the
		// class list and `.ed-panel` is a bare, unscoped `position: fixed;
		// z-index: 70` selector. `pageContentToDocx` never calls
		// `hasSafeContentAttributes`, so nothing else on this path audits the
		// attribute either.
		//
		// Same `withGatedCodeLanguage` wrapper the client extension uses, so the
		// two are one answer rather than two spellings — and `safeCodeLanguage`
		// lives in `safe-content.ts` beside the regex, so this file is not a third
		// place the predicate is written. `core.mergeAttributes` is handed in
		// rather than imported by `code-block-language.ts`, which is what keeps
		// that file off the eager host barrel.
		...baseExtensions(
			shared,
			withGatedCodeLanguage(CodeBlock, core.mergeAttributes),
			core.mergeAttributes
		),
		...stylingExtensions({ TextStyle, Color, Highlight, TextAlign }, core.getStyleProperty)
	];
}

export async function createImportExtensions(): Promise<Extensions> {
	return createServerExtensions();
}

export async function createExportExtensions(): Promise<Extensions> {
	return createServerExtensions();
}
