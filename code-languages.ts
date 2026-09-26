/**
 * Friendly labels + groups for the code-block language selector.
 *
 * highlight.js ids are technical (`cpp`, `csharp`, `objectivec`, `tex`),
 * so the selector labels them with proper names and groups related
 * languages under "General", "Web", "Data", and "Ops" headers instead of
 * listing everything in registration order. Anything not catalogued
 * (custom-registered grammars, unknown languages persisted by documents)
 * falls into a trailing "Other" group so nothing ever disappears.
 */

type LangGroup = 'General' | 'Web' | 'Data' | 'Ops';

/** Grammar id → display label. Ids not listed here keep their raw id. */
const LABELS: Record<string, string> = {
	plaintext: 'Plain text',
	c: 'C',
	'c-like': 'C-like',
	cpp: 'C++',
	csharp: 'C#',
	java: 'Java',
	kotlin: 'Kotlin',
	objectivec: 'Objective-C',
	swift: 'Swift',
	go: 'Go',
	rust: 'Rust',
	php: 'PHP',
	perl: 'Perl',
	lua: 'Lua',
	ruby: 'Ruby',
	r: 'R',
	vbnet: 'VB.NET',
	dart: 'Dart',
	javascript: 'JavaScript',
	typescript: 'TypeScript',
	coffeescript: 'CoffeeScript',
	json: 'JSON',
	yaml: 'YAML',
	sql: 'SQL',
	bash: 'Bash',
	shell: 'Shell',
	scala: 'Scala',
	powershell: 'PowerShell',
	python: 'Python',
	clojure: 'Clojure',
	elixir: 'Elixir',
	haskell: 'Haskell',
	latex: 'LaTeX',
	tex: 'TeX',
	css: 'CSS',
	less: 'Less',
	scss: 'SCSS',
	xml: 'HTML/XML',
	markdown: 'Markdown',
	graphql: 'GraphQL',
	// One grammar covers both: highlight.js ships a single `ini` grammar
	// used for TOML and INI (TOML is a strict superset for highlighting).
	ini: 'TOML/INI',
	diff: 'Diff',
	makefile: 'Makefile',
	dockerfile: 'Dockerfile',
	nginx: 'Nginx',
	wasm: 'WebAssembly',
	brainfuck: 'Brainfuck',
	delphi: 'Delphi',
	fsharp: 'F#',
	csp: 'CSP',
	armasm: 'ARM Assembly',
	avrasm: 'AVR Assembly',
	gherkin: 'Gherkin',
	nim: 'Nim',
	nix: 'Nix',
	zig: 'Zig',
	glsl: 'GLSL',
	protobuf: 'Protobuf',
	'php-template': 'PHP (template)'
};

/** Canonical group per grammar — each id lives in exactly one group (ids
 * absent here land in "Other"). Only ids that actually exist in the loaded
 * grammars produce options — the selector filters by `lowlight.listLanguages()`. */
const GROUP_OF: Record<string, LangGroup> = {
	plaintext: 'General',
	diff: 'General',
	markdown: 'General',
	makefile: 'General',
	ini: 'General',
	c: 'General',
	'c-like': 'General',
	cpp: 'General',
	csharp: 'General',
	java: 'General',
	kotlin: 'General',
	scala: 'General',
	objectivec: 'General',
	swift: 'General',
	dart: 'General',
	go: 'General',
	rust: 'General',
	php: 'General',
	'php-template': 'General',
	perl: 'General',
	lua: 'General',
	ruby: 'General',
	r: 'General',
	vbnet: 'General',
	python: 'General',
	clojure: 'General',
	elixir: 'General',
	haskell: 'General',
	latex: 'General',
	tex: 'General',
	delphi: 'General',
	fsharp: 'General',
	gherkin: 'General',
	nim: 'General',
	nix: 'General',
	zig: 'General',
	glsl: 'General',
	armasm: 'General',
	avrasm: 'General',
	brainfuck: 'General',
	javascript: 'Web',
	typescript: 'Web',
	coffeescript: 'Web',
	css: 'Web',
	less: 'Web',
	scss: 'Web',
	xml: 'Web',
	wasm: 'Web',
	json: 'Data',
	yaml: 'Data',
	graphql: 'Data',
	protobuf: 'Data',
	sql: 'Data',
	bash: 'Ops',
	powershell: 'Ops',
	shell: 'Ops',
	dockerfile: 'Ops',
	nginx: 'Ops',
	csp: 'Ops'
};

const GROUPS: Partial<Record<LangGroup, readonly string[]>> = (() => {
	const g: Partial<Record<LangGroup, string[]>> = {};
	for (const [id, grp] of Object.entries(GROUP_OF)) (g[grp] ??= []).push(id);
	return g;
})();

// Catalog coverage, both directions. A labeled id without a group silently
// lands in "Other"; a grouped id without a label renders as the raw grammar id
// (worse — the user sees `nginx` where every neighbour says "Nginx config").
// Both fail fast in DEV so a one-sided addition is found at the call site
// rather than in a screenshot.
if (import.meta.env.DEV) {
	for (const id of Object.keys(LABELS)) {
		if (!(id in GROUP_OF)) {
			console.warn(
				`Editor: code-languages "${id}" has a label but no group — it lands in "Other".`
			);
		}
	}
	for (const id of Object.keys(GROUP_OF)) {
		if (!(id in LABELS)) {
			console.warn(
				`Editor: code-languages "${id}" has a group but no label — it renders as its raw grammar id.`
			);
		}
	}
}

/** Base-sensitive comparator shared by the "Other" bucket here and the menu
 * buckets in `code-block-highlight.ts` (which alphabetize on render), so the
 * two orderings cannot drift. */
export function compareLanguageLabels(a: string, b: string): number {
	return a.localeCompare(b, 'en', { sensitivity: 'base' });
}

/** One selectable language in the code-block picker. */
export interface LanguageOption {
	/** Value written to the node attribute (the grammar id). */
	value: string;
	/** Human label shown in the selector. */
	label: string;
	/** Header this option is listed under. */
	group: LangGroup | 'Other';
}

/** Render order for the language menu's group headers. Single source of
 * truth — the menu (`code-block-highlight.ts`) reads this instead of its
 * own copy, so a regrouping can't drift between the catalog and the menu. */
export const GROUP_ORDER: readonly (LangGroup | 'Other')[] = [
	'General',
	'Web',
	'Data',
	'Ops',
	'Other'
] as const;

/** One row in the grouped language menu: a non-focusable group header or a
 * selectable language item. Headers carry only the group; items carry the
 * grammar id + label. */
export type GroupedLanguageRow =
	| { kind: 'header'; group: LangGroup | 'Other' }
	| { kind: 'item'; value: string; label: string; group: LangGroup | 'Other' };

/**
 * Build the selector's option list from the actually-loaded grammars:
 * catalogued ids in curated group order (group order preserved; ids in
 * catalog order within a group — the menu alphabetizes each bucket on
 * render, see getGroupedLanguageRows), everything else in "Other" sorted
 * alphabetically. `auto` (empty value) is prepended by the caller.
 */
export function buildLanguageOptions(loaded: readonly string[]): LanguageOption[] {
	const available = new Set(loaded);
	const options: LanguageOption[] = [];
	const seen = new Set<string>();

	const pushOther = (value: string) => {
		if (seen.has(value) || !available.has(value)) return;
		seen.add(value);
		options.push({ value, label: LABELS[value] ?? value, group: 'Other' });
	};

	// GROUP_ORDER is canonical (not Object.keys(GROUPS)): a later group
	// addition must not silently drift menu order. `isGroup` narrows so the
	// lookup needs no `as LangGroup`.
	const isGroup = (g: LangGroup | 'Other'): g is LangGroup => g !== 'Other';
	for (const group of GROUP_ORDER) {
		if (!isGroup(group)) continue;
		for (const id of GROUPS[group] ?? []) {
			if (!available.has(id) || seen.has(id)) continue;
			seen.add(id);
			options.push({
				value: id,
				label: LABELS[id] ?? id,
				group
			});
		}
	}

	// Loaded grammars not mentioned in the catalog (or future additions)
	// stay visible under "Other" instead of silently vanishing.
	const rest = [...available].filter((id) => !seen.has(id)).sort(compareLanguageLabels);
	for (const id of rest) pushOther(id);

	return options;
}
