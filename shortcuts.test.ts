/**
 * @vitest-environment jsdom
 */
/**
 * The toolbar's ADVERTISED shortcuts must be the editor's REAL ones.
 *
 * ## Why this fence exists
 *
 * `Toolbar.svelte` carries one `SHORTCUTS` record, and both halves a button
 * shows come from a single row: the `kbd` chip in its tooltip AND the
 * `aria-keyshortcuts` value a screen reader announces. That pairing is why the
 * record exists — it replaced a `KEYS` record plus a parallel `K` of getters,
 * passed as two positional arguments at fourteen call sites, so renaming a key
 * in one was silent and the button showed the wrong `kbd` next to a wrong
 * `aria-keyshortcuts`.
 *
 * The record is not the question. The question is the rule the module states
 * about it, in two places:
 *
 *   - `Toolbar.svelte`: "a row may carry `keys` only once the keymap actually
 *     registers it."
 *   - `state/toolbar.svelte.ts`: the same sentence, with the reason in
 *     concrete terms — "tiptap ships no binding for `toggleTaskList`, so
 *     without this the toolbar's shortcut label would promise a key that does
 *     nothing."
 *
 * And then the module adds a keymap (`extensions.ts#taskListKeymap`) to fix
 * exactly that symptom. Right fix, and the rule stayed unfenced: nothing checked
 * it before or after.
 *
 * That is worth more than a normal unfenced rule, because the rule is mostly a
 * claim about somebody else's code. Of the fifteen rows, three are bound in
 * `mount-editor.ts` and two in `extensions.ts`. The other TEN are
 * `@tiptap/starter-kit` defaults this module does not own — undo, redo, bold,
 * italic, strike, code, blockquote, code block, bullet list, ordered list. A
 * StarterKit major bump, or a host that `disable()`s one of those marks,
 * silently turns an announced binding into a lie with no test failing. That is
 * the species of drift `defer.test.ts` fences `clearTimeout` outside its helper
 * for: a "we always call it correctly" convention is not a contract.
 *
 * ## Why it presses keys rather than reading a keymap
 *
 * The first version of this fence read the registered keymap out of
 * `editor.extensionManager.plugins[i].keymap.getHandler(key)`. It does not
 * work: no plugin in the assembled set exposes a `keymap` key at its top level,
 * so the loop registered nothing and only the "non-empty keymap" floor stood
 * between a green suite and a fence that had stopped reading — which is the
 * failure this module's 16th–18th passes are about. Replaced with something
 * that cannot have that failure mode.
 *
 * What is here presses the key on a REAL editor and asserts the DOCUMENT
 * changed in the way the button is labelled. That needs no private API, and it
 * catches more: a StarterKit bump that rebinds `Mod-b`, drops `Mod-Shift-b`, or
 * renames `toggleStrike` changes what this test observes, and the toolbar's
 * announcement stops matching the editor's behaviour at the same moment.
 *
 * The `SHORTCUTS` record is IMPORTED from `Toolbar.svelte`'s module script
 * rather than retyped. A fence handed its own copy would assert against a
 * literal the test itself typed, so renaming a row would leave the test green
 * and the button announcing the old binding — the same "a claim nothing
 * checks" shape, one layer in.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Editor } from '@tiptap/core';
import { createClientExtensions } from './extensions';
import { SHORTCUTS } from './components/Toolbar.svelte';

type KeyList = readonly string[];

/**
 * The record widened to a string-keyed view.
 *
 * `SHORTCUTS` is a `as const` object literal, and reading it out of a `.svelte`
 * module script gives this file the literal VALUE types but not the literal KEY
 * types — so `SHORTCUTS[id]` with an `id: string` is an error, and widening the
 * parameter to `ShortcutId` instead is a lie about what the compiler checked.
 * A record view is the honest shape: the ids still come from the table, and the
 * canonical list below is what pins them.
 */
const SHORTCUT_ROWS = SHORTCUTS as Readonly<Record<string, KeyList>>;
type ShortcutId = keyof typeof SHORTCUT_ROWS;

/**
 * One row → the `KeyboardEvent` a real browser sends for it.
 *
 * ## `keyCode` is load-bearing, and dropping it is how this fence first failed
 *
 * `prosemirror-keymap` matches `modifiers(event.key, event)` against a table
 * keyed by `normalizeKeyName(binding)` — and neither lowercases. So a real
 * `Ctrl+Shift+S` (which a browser reports as `key: 'S'`, `keyCode: 83`) does NOT
 * match the normalised `Mod-Shift-s` on the direct path. It matches on the
 * THIRD path, the one its source calls a keyCode fallback for "#668, #1060,
 * #1529": `base[event.keyCode]` yields the lowercase base name, and the shifted
 * lookup then succeeds. A synthetic event with no `keyCode` cannot take that
 * path, so a fence that dispatched only `key` reported a working binding as
 * dead — the instrument disagreeing with the product.
 *
 * So every case below is spelled the way a browser spells it, `key` and
 * `keyCode` together: `Shift+8` is `key: '*', keyCode: 56`, and `-` is
 * `keyCode: 189` (not its char code 45). That is also why the shift rows are
 * checked with the SHIFTED `key` rather than the row's own capital letter — a
 * row saying `['Shift','S']` means "Ctrl+Shift+S", and a synthetic `'s'` with
 * `shiftKey` is a combination no keyboard produces.
 */
/**
 * The init a row produces.
 *
 * `keyCode` is a LEGACY property and is deliberately not in
 * `KeyboardEventInit`, so the shape is spelled here and the `KeyboardEvent`
 * construction casts once. The alternative — reaching for `code`, which IS in
 * the init — is the mistake the first run of this fence made: `code` is the
 * physical-key string (`"KeyS"`), so passing a number there stringifies it and
 * leaves `keyCode` at 0, which puts the binding back on the path that needs it.
 * A fence's instrument failing for a reason that looks exactly like a product
 * bug is the reason the instrument gets its own cases.
 */
type RowKeyEvent = {
	key: string;
	keyCode: number;
	ctrlKey: boolean;
	shiftKey: boolean;
	altKey: boolean;
};

function keyEventFor(keys: KeyList): RowKeyEvent {
	const bare = keys[keys.length - 1];
	const shift = keys.includes('Shift');
	const alt = keys.includes('Alt');
	return {
		// `Mod` is tiptap's platform-abstract modifier and this runs in jsdom,
		// where `navigator.platform` is not Apple — so `Mod` is `Control`.
		//
		// `key` is the CHARACTER the keyboard produces, which is what a real
		// event carries: Shift+S is `S`, and Shift+8 is `*` — not the `8` on the
		// key. It matters because the row's own spelling is the unshifted
		// character, and prosemirror-keymap reaches these bindings only through
		// the `keyCode` path described above, so a `key` the keyboard cannot
		// produce would test something no user can do.
		key: shift ? (SHIFTED[bare] ?? bare) : bare.toLowerCase(),
		keyCode: KEY_CODES[bare],
		ctrlKey: true,
		shiftKey: shift,
		altKey: alt
	};
}

/** The US-layout glyphs a shift turns each row key into. A browser fact, not a
 * module claim — the alternative is a `key` no keyboard produces, which is how
 * the first run of this fence reported working shift bindings as dead. */
const SHIFTED: Record<string, string> = {
	'8': '*',
	'7': '&',
	'9': '(',
	B: 'B',
	S: 'S',
	Z: 'Z',
	T: 'T'
};

/** Legacy `keyCode` per row key — the third prosemirror-keymap lookup path. */
const KEY_CODES: Record<string, number> = {
	Z: 90,
	B: 66,
	I: 73,
	S: 83,
	E: 69,
	K: 75,
	C: 67,
	T: 84,
	F: 70,
	'8': 56,
	'7': 55,
	'9': 57,
	'-': 189
};

/** The canonical spelling of every row this file presses, written out. */
const CANONICAL: Record<string, RowKeyEvent> = {
	UNDO: { key: 'z', keyCode: 90, ctrlKey: true, shiftKey: false, altKey: false },
	REDO: { key: 'Z', keyCode: 90, ctrlKey: true, shiftKey: true, altKey: false },
	BOLD: { key: 'b', keyCode: 66, ctrlKey: true, shiftKey: false, altKey: false },
	ITALIC: { key: 'i', keyCode: 73, ctrlKey: true, shiftKey: false, altKey: false },
	STRIKE: { key: 'S', keyCode: 83, ctrlKey: true, shiftKey: true, altKey: false },
	CODE: { key: 'e', keyCode: 69, ctrlKey: true, shiftKey: false, altKey: false },
	QUOTE: { key: 'B', keyCode: 66, ctrlKey: true, shiftKey: true, altKey: false },
	CODE_BLOCK: { key: 'c', keyCode: 67, ctrlKey: true, shiftKey: false, altKey: true },
	BULLET: { key: '*', keyCode: 56, ctrlKey: true, shiftKey: true, altKey: false },
	ORDERED: { key: '&', keyCode: 55, ctrlKey: true, shiftKey: true, altKey: false },
	TASK: { key: '(', keyCode: 57, ctrlKey: true, shiftKey: true, altKey: false },
	DIVIDER: { key: '-', keyCode: 189, ctrlKey: true, shiftKey: false, altKey: true }
};

/** The rows `mount-editor.ts` dispatches from its own keydown listener, so they
 * are in no extension's keymap and this file cannot press them. Each is covered
 * behaviourally in `mount-editor.test.ts` — checked by name below, so the claim
 * is verified rather than written here and trusted. */
const DISPATCHED_ELSEWHERE = ['LINK', 'TABLE', 'FIND'] as const;

describe('the row → keystroke translation', () => {
	// An instrument with no isolating case is evidence about the fence rather
	// than about the module — the lesson `placement.test.ts` and
	// `a11y.test.ts` both carry in their own reader suites. These are inputs.
	it('splits a row into a key, a legacy code and its modifier flags', () => {
		expect(keyEventFor(['Z'])).toEqual({
			key: 'z',
			keyCode: 90,
			ctrlKey: true,
			shiftKey: false,
			altKey: false
		});
		expect(keyEventFor(['Shift', 'Z'])).toEqual({
			key: 'Z',
			keyCode: 90,
			ctrlKey: true,
			shiftKey: true,
			altKey: false
		});
		expect(keyEventFor(['Alt', 'C'])).toEqual({
			key: 'c',
			keyCode: 67,
			ctrlKey: true,
			shiftKey: false,
			altKey: true
		});
		expect(keyEventFor(['Alt', 'Shift', 'T'])).toEqual({
			key: 'T',
			keyCode: 84,
			ctrlKey: true,
			shiftKey: true,
			altKey: true
		});
		// A row leads with its MODIFIERS and trails with the key, so the last
		// entry is the key. This is the one structural assumption the fence rests
		// on, and it is checked over every row rather than assumed.
		for (const [id, keys] of Object.entries(SHORTCUT_ROWS)) {
			expect(KEY_CODES, `${id} has no keyCode, so it cannot be pressed here`).toHaveProperty(
				keys[keys.length - 1]
			);
		}
	});

	it('reproduces the canonical spelling of every pressed row', () => {
		for (const [id, expected] of Object.entries(CANONICAL)) {
			expect(keyEventFor(SHORTCUT_ROWS[id]), id).toEqual(expected);
		}
	});
});

describe('every advertised binding actually does something', () => {
	let editor: Editor;

	/** Press the row's keys on the real view and report whether the document
	 * changed at all — the floor every specific assertion below also implies. */
	function press(id: ShortcutId): boolean {
		const before = JSON.stringify(editor.getJSON());
		editor.view.dom.dispatchEvent(
			new KeyboardEvent('keydown', {
				bubbles: true,
				cancelable: true,
				...keyEventFor(SHORTCUT_ROWS[id])
			} as KeyboardEventInit)
		);
		return JSON.stringify(editor.getJSON()) !== before;
	}

	/** Every node type currently in the document, for the block rows.
	 *
	 * `isActive` answers "is the CARET in this", which is the right question for
	 * a mark and the wrong one for a block action: pressing the divider with a
	 * whole-document selection inserts the rule and leaves the caret in the
	 * trailing paragraph, so `isActive('horizontalRule')` is false on a press
	 * that plainly worked. Node types describe the DOCUMENT, which is what these
	 * rows actually change. */
	function nodeTypes(): Set<string> {
		const found = new Set<string>();
		type JsonNode = { type?: string; content?: JsonNode[] };
		const walk = (node: JsonNode | undefined) => {
			if (node?.type) found.add(node.type);
			for (const child of node?.content ?? []) walk(child);
		};
		walk(editor.getJSON() as unknown as JsonNode);
		return found;
	}

	/** A fresh document with a CARET inside its single paragraph.
	 *
	 * A whole-document selection was the first choice and it is wrong for a block
	 * toggle: pressing blockquote with the whole document selected wraps it, and
	 * pressing again does not come back clean — the second press re-wraps rather
	 * than unwrapping, so an on/off assertion fails on a binding that works. A
	 * caret is also what a user actually has when they press a block shortcut. */
	function caret() {
		editor.commands.setContent('<p>hello world</p>');
		editor.commands.setTextSelection(3);
	}

	/** Assert a row toggles its own state on and back off, leaving the document
	 * exactly as it started. The identity check is the strong half: a binding that
	 * applied once and never undid would pass an `isActive` pair.
	 *
	 * `select` is the selection to press against, and it is a parameter because
	 * the two kinds genuinely differ: a MARK needs a range to apply to or
	 * `isActive` reports the caret's stored marks, which a press alone does not
	 * change, while a BLOCK needs a caret or a whole-document wrap does not come
	 * back clean. Fixing one for the other is what the first run got wrong in both
	 * directions. */
	function assertToggles(id: ShortcutId, active: () => boolean, select: () => void = caret) {
		select();
		const before = JSON.stringify(editor.getJSON());
		expect(press(id), `${id} changed nothing`).toBe(true);
		expect(active(), `${id} did not turn it on`).toBe(true);
		expect(press(id), `${id} did not change the document on the way back`).toBe(true);
		expect(active(), `${id} left it on`).toBe(false);
		expect(JSON.stringify(editor.getJSON()), `${id} is not a toggle`).toBe(before);
	}

	beforeAll(async () => {
		const host = document.createElement('div');
		document.body.append(host);
		editor = new Editor({
			extensions: await createClientExtensions({ withSlash: true }),
			content: '<p>hello world</p>',
			element: host
		});
	}, 30000);

	it('binds the four mark toggles, on and off', () => {
		// A mark applies to the CARET's stored marks, so a whole-document selection
		// is what makes `isActive` see it — a caret alone reports the mark as
		// inactive until text is typed.
		const selectAll = () => {
			caret();
			editor.commands.selectAll();
		};
		for (const [id, mark] of [
			['BOLD', 'bold'],
			['ITALIC', 'italic'],
			['STRIKE', 'strike'],
			['CODE', 'code']
		] as const) {
			assertToggles(id, () => editor.isActive(mark), selectAll);
		}
	});

	it('binds the blockquote and code-block toggles', () => {
		assertToggles('QUOTE', () => editor.isActive('blockquote'));
		assertToggles('CODE_BLOCK', () => editor.isActive('codeBlock'));
	});

	it('binds the three list toggles', () => {
		for (const [id, list] of [
			['BULLET', 'bulletList'],
			['ORDERED', 'orderedList'],
			['TASK', 'taskList']
		] as const) {
			assertToggles(id, () => nodeTypes().has(list));
		}
	});

	it('binds the divider', () => {
		// The one row that is NOT a toggle: `setHorizontalRule` inserts, so there
		// is no "off" and asserting one would be asserting a product decision the
		// module does not make. The row is checked in the on direction and the
		// absence of an off is why it is spelled separately.
		caret();
		expect(press('DIVIDER')).toBe(true);
		expect(nodeTypes(), 'the divider row inserted no horizontalRule').toContain('horizontalRule');
	});

	it('binds undo and redo, in the pair they only work as', () => {
		caret();
		editor.commands.selectAll();
		expect(press('CODE')).toBe(true);
		expect(editor.isActive('code')).toBe(true);
		expect(editor.can().undo()).toBe(true);
		expect(press('UNDO'), 'undo changed nothing').toBe(true);
		expect(editor.isActive('code')).toBe(false);
		expect(press('REDO'), 'redo changed nothing').toBe(true);
		expect(editor.isActive('code')).toBe(true);
	});

	it('accounts for every row in the table', () => {
		// The closing balance, and the reason the file can be trusted when a row
		// is added: a new shortcut is either pressed here, named in
		// `DISPATCHED_ELSEWHERE`, or this fails. Without it the fence would
		// quietly cover only the rows that existed when it was written — which is
		// the 18th pass's shape for a fence.
		const covered = [...Object.keys(CANONICAL), ...DISPATCHED_ELSEWHERE];
		expect([...Object.keys(SHORTCUTS)].sort()).toEqual(covered.sort());
	});
});

describe('the rows mount-editor.ts owns', () => {
	/**
	 * The chord a row's keys spell to a user, as `mount-editor.ts` guards it.
	 *
	 * A row that carries its OWN modifiers is not a platform-modifier shortcut:
	 * the handler tests `altKey && shiftKey` and never tests `ctrlKey`, so the
	 * row's bare chord is the one it accepts. A row with no explicit modifier IS
	 * one, and the handler tests `metaKey || ctrlKey`. Both spellings have to
	 * work — `ariaShortcut` prepends the platform modifier to the announced value
	 * regardless — which is why `mount-editor.test.ts` presses the `TABLE` row
	 * both ways.
	 */
	function chordFor(id: ShortcutId): string {
		const keys = SHORTCUT_ROWS[id];
		const explicit = keys.filter((k) => k === 'Alt' || k === 'Shift');
		return explicit.length ? keys.join('+') : 'Ctrl+' + keys.join('+');
	}

	it('are covered by name in mount-editor.test.ts, not merely claimed to be', () => {
		// These three are dispatched from `mount-editor.ts`'s own keydown
		// listener, so no extension keymap contains them and this file cannot press
		// them. `mount-editor.test.ts` covers all three behaviourally; the claim is
		// CHECKED here rather than written in a comment and trusted, so a test
		// renamed or deleted reports instead of leaving three rows unfenced.
		//
		// The chord is DERIVED from the row, not typed: a literal would be this
		// test's own claim about what the row should be, and it would keep passing
		// if the row changed. `Cmd/Ctrl+K` CONTAINS the derived `Ctrl+K`, which is
		// the point — the names in that file are written the way a user reads the
		// binding, and the check is that the row still names a chord that file
		// claims to press.
		const source = readFileSync(
			resolve(process.cwd(), 'src/lib/editor/mount-editor.test.ts'),
			'utf8'
		);
		for (const id of DISPATCHED_ELSEWHERE) {
			expect(
				source.includes(chordFor(id)),
				`${id} advertises ${chordFor(id)}, and mount-editor.test.ts presses no test by that name`
			).toBe(true);
		}
		// …and the panel each of the two that opens a slot actually opens is
		// asserted there too, since "pressed the key" without "opened the thing"
		// is the same shape of claim one level down. `TABLE` is excluded: it opens
		// a BUBBLE rather than a panel slot, and the assertion for it is the
		// `openTableMenu` call the test above checks.
		for (const [id, slot] of [
			['LINK', 'link'],
			['FIND', 'find']
		] as const) {
			expect(
				source.includes(`openMenu).toBe('${slot}')`),
				`${id} opens '${slot}' but no test asserts the slot`
			).toBe(true);
		}
		expect(
			source.includes('openTableMenu'),
			'TABLE opens a bubble and no test asserts openTableMenu was called'
		).toBe(true);
	});
});
