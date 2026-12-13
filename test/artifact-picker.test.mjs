/**
 * ArtifactPickerComponent tests — the picker is plain JS driven by handleInput
 * strings and spy callbacks, so it IS unit-testable headlessly (no TUI needed):
 * views, keys, in-place archive/restore/purge, internal confirm, busy guard.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { ArtifactPickerComponent } from "../src/artifact-picker.ts";

function mockTheme() {
	const tokens = ["accent", "muted", "dim", "border", "borderMuted", "success", "text",
		"selectedBg", "toolSuccessBg", "toolErrorBg", "toolPendingBg", "userMessageBg",
		"customMessageBg", "customMessageText", "searchMatchBg", "searchMatchText"];
	const colors = {};
	for (const t of tokens) colors[t] = { r: 1, g: 2, b: 3, _token: t };
	return { colors, style: (text) => text };
}

function entry(name, hash) {
	return {
		absPath: `/repo/.pi/artifacts/b/${name}.md`,
		relPath: `.pi/artifacts/b/${name}.md`,
		mtimeMs: Date.now(),
		lines: 10,
		hash,
		sizeBytes: 100,
	};
}

function setup(initial = {}) {
	const active = initial.active ?? [entry("one", "h1"), entry("two", "h2")];
	const archived = initial.archived ?? [entry("old", "h3")];
	const store = initial.store ?? {};
	const calls = { archive: [], restore: [], purge: [] };
	let result;
	const comp = new ArtifactPickerComponent(
		{ requestRender() {} },
		mockTheme(),
		{ active, archived, store },
		{
			onArchive: (e) => { calls.archive.push(e); },
			onRestore: (e) => { calls.restore.push(e); },
			onPurgeAll: (es) => { calls.purge.push(es); },
		},
		(r) => { result = r; },
	);
	return { comp, calls, getResult: () => result, render: () => comp.render(100).join("\n") };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

test("renders live view with tab counts; archived hidden", () => {
	const { render } = setup();
	const out = render();
	assert.match(out, /Live \(2\)/);
	assert.match(out, /Archived \(1\)/);
	assert.match(out, /one\.md/);
	assert.match(out, /two\.md/);
	assert.doesNotMatch(out, /old\.md/);
});

test("Enter resolves with the highlighted entry for review; esc closes with null", () => {
	const a = setup();
	a.comp.handleInput("\r");
	assert.equal(a.getResult()?.type, "review");
	assert.match(a.getResult().entry.relPath, /one\.md/);

	const b = setup();
	b.comp.handleInput("\x1b");
	assert.equal(b.getResult(), null);
});

test("Tab switches to archived view; r restores the entry", async () => {
	const { comp, calls, render } = setup();
	comp.handleInput("\t");
	assert.match(render(), /old\.md/);
	assert.doesNotMatch(render(), /one\.md/);
	comp.handleInput("r");
	await flush();
	assert.equal(calls.restore.length, 1);
	assert.match(calls.restore[0].relPath, /old\.md/);
	assert.match(render(), /Restored/);
	comp.handleInput("\t"); // back to live
	assert.match(render(), /old\.md/);
	assert.match(render(), /Live \(3\)/);
});

test("'a' archives the highlighted artifact in place (list updates, status shown)", async () => {
	const { comp, calls, render } = setup();
	comp.handleInput("j"); // move cursor to two.md
	comp.handleInput("a");
	await flush();
	assert.equal(calls.archive.length, 1);
	assert.match(calls.archive[0].relPath, /two\.md/);
	const out = render();
	assert.match(out, /Live \(1\)/);
	// the ROW for two.md is gone (flag-prefixed label); the footer STATUS may mention it
	assert.doesNotMatch(out, /UNREVIEWED · \.pi\/artifacts\/b\/two\.md/);
	assert.match(out, /Archived \.pi\/artifacts\/b\/two\.md/); // footer status
});

test("'p' in archived view: internal confirm box; n cancels; p+y purges all", async () => {
	const { comp, calls, render } = setup();
	comp.handleInput("\t"); // archived view
	comp.handleInput("p");
	assert.match(render(), /Purge ALL archived \(1\)\?/);
	assert.match(render(), /y: purge/);
	comp.handleInput("n");
	assert.doesNotMatch(render(), /Purge ALL archived \(1\)\?/);
	assert.equal(calls.purge.length, 0);
	assert.match(render(), /Purge cancelled/);
	comp.handleInput("p");
	comp.handleInput("y");
	await flush();
	assert.equal(calls.purge.length, 1);
	assert.equal(calls.purge[0].length, 1);
	const out = render();
	assert.match(out, /Purged 1/);
	assert.match(out, /Nothing archived/);
});

test("busy guard ignores keys while an async callback is in flight", async () => {
	let resolveGate;
	const gate = new Promise((r) => { resolveGate = r; });
	const seen = [];
	let result;
	const comp = new ArtifactPickerComponent(
		{ requestRender() {} },
		mockTheme(),
		{ active: [entry("slow", "h1")], archived: [], store: {} },
		{
			onArchive: async () => { seen.push("started"); await gate; },
			onRestore: () => {},
			onPurgeAll: () => {},
		},
		(r) => { result = r; },
	);
	comp.handleInput("a"); // starts async archive (busy)
	comp.handleInput("\r"); // must be ignored while busy
	assert.equal(result, undefined, "picker must not close mid-operation");
	resolveGate();
	await flush();
	assert.equal(seen.length, 1);
});

test("empty archived view shows guidance and p is inert", () => {
	const { comp, calls, render } = setup({ archived: [] });
	comp.handleInput("\t");
	assert.match(render(), /Nothing archived/);
	comp.handleInput("p");
	assert.equal(calls.purge.length, 0);
	assert.doesNotMatch(render(), /Purge ALL/);
});
