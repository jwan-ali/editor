// Single source of truth for Tiptap extension sets — previously duplicated
// across Editor.svelte, server/to-json.ts and server/word/export.ts.
// Each factory dynamically imports only the extensions it needs so the
// ~200 KB tiptap graph never loads at startup.
//
// All three sets are the SAME base (StarterKit with Link/CodeBlock disabled +
// SafeLink + Image + a code block + the table node set + task list) plus per-surface
// deltas. The base lives in `baseExtensions()` so a node-registration change
// can no longer drift between the editor, the import parser and the exporter.

import type { Extensions, MarkdownParseHelpers, MarkdownToken } from '@tiptap/core';
import { Extension, getStyleProperty } from '@tiptap/core';
import { isSafeCssColor } from './constants';
import {
	isSafeHref,
	markdownAlt,
	markdownDestination,
	markdownTitle,
	safeHrefOrNull
} from './link-url';
import { SAFE_DATA_IMAGE_RE, TABLE_ALIGNMENTS } from './safe-content';

type AnyExtension = Extensions[number];

/**
 * Whether an image `src` may reach `renderHTML` as a live `<img>`. Looser than
 * the upload/insert gate on purpose: `data:` is inert (no network) so it is
 * safe to *render*, which is what the DOCX embedding path needs. It is still
 * rejected on the way in by the stored-content validator
 * (`hasSafeContentAttributes`) and by `parseMarkdown`, so in practice only a
 * host that bypasses those can produce one.
 */
function isSafeRenderedImageSource(value: string): boolean {
	return isSafeHref(value) || SAFE_DATA_IMAGE_RE.test(value);
}

function safeImage(image: AnyExtension): AnyExtension {
	return image.extend({
		parseHTML() {
			return [
				{
					tag: 'img[src]',
					getAttrs: (element: HTMLElement) =>
						isSafeHref(element.getAttribute('src')) ? null : false
				}
			];
		},
		renderHTML({
			node,
			HTMLAttributes
		}: {
			node: { attrs?: Record<string, unknown> };
			HTMLAttributes: Record<string, unknown>;
		}) {
			const src = typeof node.attrs?.src === 'string' ? node.attrs.src : '';
			if (isSafeRenderedImageSource(src)) return ['img', HTMLAttributes];
			// Drop `src` rather than blanking it: `<img src="">` is NOT inert —
			// the browser resolves it against the document URL and re-requests
			// the current page as an image.
			const { src: _dropped, ...safeAttrs } = HTMLAttributes;
			return ['img', safeAttrs];
		},
		parseMarkdown: (token: MarkdownToken, helpers: MarkdownParseHelpers) => {
			// Reject unsafe schemes, then normalize — one gate so the image and
			// link parse paths cannot drift. `safeHrefOrNull` folds both steps.
			const src = safeHrefOrNull(token.href);
			if (!src) {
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
			const src = safeHrefOrNull(node.attrs?.src);
			if (!src) return String(node.attrs?.alt ?? '');
			const alt = markdownAlt(String(node.attrs?.alt ?? ''));
			const title = String(node.attrs?.title ?? '');
			const destination = markdownDestination(src);
			return title
				? `![${alt}](${destination} "${markdownTitle(title)}")`
				: `![${alt}](${destination})`;
		}
	});
}

function safeTableCell(cell: AnyExtension, tag: 'td' | 'th'): AnyExtension {
	return cell.extend({
		renderHTML({ HTMLAttributes }: { HTMLAttributes: Record<string, unknown> }) {
			const attrs = { ...HTMLAttributes };
			const align = typeof attrs.align === 'string' ? attrs.align : '';
			delete attrs.align;
			delete attrs.style;
			if (TABLE_ALIGNMENTS.has(align)) attrs.style = `text-align: ${align}`;
			return [tag, attrs, 0];
		}
	});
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
			configure: (opts: { link: false; codeBlock: false; trailingNode: false }) => AnyExtension;
		};
		SafeLink: AnyExtension;
		Image: AnyExtension;
		Table: AnyExtension;
		TableCell: AnyExtension;
		TableHeader: AnyExtension;
		TableRow: AnyExtension;
		TaskList: AnyExtension;
		TaskItem: { configure: (opts: { nested: boolean }) => AnyExtension };
	},
	codeBlock: AnyExtension
): Extensions {
	return [
		parts.StarterKit.configure({ link: false, codeBlock: false, trailingNode: false }),
		parts.SafeLink,
		safeImage(parts.Image),
		codeBlock,
		parts.Table,
		safeTableCell(parts.TableCell, 'td'),
		safeTableCell(parts.TableHeader, 'th'),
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
		{ TaskItem }
	] = await Promise.all([
		import('@tiptap/starter-kit'),
		import('./safe-link'),
		import('@tiptap/extension-image'),
		import('@tiptap/extension-table'),
		import('@tiptap/extension-task-list'),
		import('@tiptap/extension-task-item')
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
		TaskItem
	};
}

function safeColor(value: unknown): string | null {
	return isSafeCssColor(value) ? value.trim() : null;
}

/** JSON-only text styling (color / highlight / align) as an ordered delta. */
function stylingExtensions(parts: {
	TextStyle: AnyExtension;
	Color: AnyExtension;
	Highlight: AnyExtension;
	TextAlign: { configure: (opts: { types: string[] }) => AnyExtension };
}): Extensions {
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
								getStyleProperty(element, 'background-color')
						),
					renderHTML: (attributes: { color?: string | null }) => {
						const color = safeColor(attributes.color);
						return color
							? {
									'data-ed-highlight': color,
									style: `background-color: ${color}; color: #171717`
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
		parts.TextAlign.configure({ types: ['heading', 'paragraph'] })
	];
}

/** Horizontal-rule shortcut (Mod+Alt+--), the toolbar's Divider binding.
 * Client-only (edit affordance): the import/export sets stay keymap-free. */
function editorKeymap(): AnyExtension {
	return Extension.create({
		name: 'weblarsEditorKeymap',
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
function taskListKeymap(): AnyExtension {
	return Extension.create({
		name: 'weblarsTaskListKeymap',
		addKeyboardShortcuts() {
			return {
				'Mod-Shift-9': () => {
					try {
						return this.editor.commands.toggleTaskList();
					} catch {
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
};

export async function createClientExtensions(opts: ClientExtensionOpts = {}): Promise<Extensions> {
	const { withSlash = false } = opts;

	const [
		shared,
		{ Markdown },
		{ Placeholder },
		{ TextAlign },
		{ TextStyle },
		{ Color },
		{ Highlight },
		{ FindAndReplace },
		{ CodeBlockHighlight },
		slashMod
	] = await Promise.all([
		loadSharedParts(),
		import('@tiptap/markdown'),
		import('@tiptap/extension-placeholder'),
		import('@tiptap/extension-text-align'),
		import('@tiptap/extension-text-style'),
		import('@tiptap/extension-color'),
		import('@tiptap/extension-highlight'),
		import('@tiptap/extension-find-and-replace'),
		import('./code-block-highlight'),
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
	const extensions: Extensions = [
		...baseExtensions(shared, CodeBlockHighlight),
		// Markdown stays registered for `getMarkdown()` only — the form's
		// markdown tab is a read-only source view, see frontend-conventions.
		Markdown,
		// Task-list toggle key (see taskListKeymap above).
		taskListKeymap(),
		editorKeymap(),
		// Slash hint only when the palette exists (edit mode): a readonly
		// empty doc must not advertise a command that does nothing.
		Placeholder.configure({
			placeholder: withSlash ? "Type '/' for commands…" : 'Empty document',
			showOnlyWhenEditable: false
		}),
		// JSON-only formatting — stored inline, dropped from markdown export.
		// TextStyle must be registered or Color's setColor throws.
		...stylingExtensions({ TextStyle, Color, Highlight, TextAlign }),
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
	const [shared, { CodeBlock }, { TextAlign }, { TextStyle }, { Color }, { Highlight }] =
		await Promise.all([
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
		...baseExtensions(shared, CodeBlock),
		...stylingExtensions({ TextStyle, Color, Highlight, TextAlign })
	];
}

export async function createImportExtensions(): Promise<Extensions> {
	return createServerExtensions();
}

export async function createExportExtensions(): Promise<Extensions> {
	return createServerExtensions();
}
