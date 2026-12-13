/**
 * Artifact discovery + review-state store tests (temp-dir fixtures, no side effects).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, mkdir, utimes, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	scanArtifacts, loadState, saveState, flagFor, recordReviewed,
	formatOption, hashContent, EXCLUDED_DIRS,
} from "../src/artifact-index.ts";

async function fixture() {
	const dir = await mkdtemp(path.join(tmpdir(), "artifact-index-"));
	await writeFile(path.join(dir, "b-newer.md"), "# B\nline2\nline3\n");
	await mkdir(path.join(dir, "nested"), { recursive: true });
	await writeFile(path.join(dir, "nested", "a-older.md"), "# A\n");
	await writeFile(path.join(dir, "notes.md"), "plain notes");
	await writeFile(path.join(dir, "skip.txt"), "not markdown");
	await mkdir(path.join(dir, "node_modules"), { recursive: true });
	await writeFile(path.join(dir, "node_modules", "dep.md"), "# skip me");
	await mkdir(path.join(dir, ".git"), { recursive: true });
	await writeFile(path.join(dir, ".git", "x.md"), "# skip me");
	await mkdir(path.join(dir, ".memory"), { recursive: true });
	await writeFile(path.join(dir, ".memory", "logs.md"), "# skip me");
	// make b-newer strictly newer than a-older
	const now = Date.now() / 1000;
	await utimes(path.join(dir, "nested", "a-older.md"), now - 3600, now - 3600);
	await utimes(path.join(dir, "b-newer.md"), now, now);
	await utimes(path.join(dir, "notes.md"), now - 7200, now - 7200);
	return dir;
}

test("scanArtifacts finds md files, honors exclusions, sorts mtime desc, caps", async () => {
	const dir = await fixture();
	try {
		const all = await scanArtifacts(dir);
		const rels = all.map((e) => e.relPath);
		assert.deepEqual(rels, ["b-newer.md", path.join("nested", "a-older.md"), "notes.md"]);
		for (const bad of ["node_modules", ".git", ".memory"]) {
			assert.ok(!rels.some((r) => r.includes(bad)), `${bad} leaked into scan`);
		}
		assert.ok(!rels.some((r) => r.endsWith(".txt")));
		const capped = await scanArtifacts(dir, { cap: 2 });
		assert.equal(capped.length, 2);
		assert.equal(capped[0].relPath, "b-newer.md");
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("scanArtifacts entries carry hash, lines, mtime, size", async () => {
	const dir = await fixture();
	try {
		const [first] = await scanArtifacts(dir);
		assert.equal(first.lines, 4); // "# B\nline2\nline3\n".split("\n") → ["# B","line2","line3",""] = 4
		assert.ok(first.hash.length === 64);
		assert.ok(first.sizeBytes > 0);
		assert.ok(first.mtimeMs > 0);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("hashContent is deterministic and content-sensitive", () => {
	const h1 = hashContent("abc");
	const h2 = hashContent("abc");
	const h3 = hashContent("abd");
	assert.equal(h1, h2);
	assert.notEqual(h1, h3);
	assert.equal(h1.length, 64);
});

test("flagFor: never-reviewed → unreviewed; matching hash → clean; changed content → unreviewed", () => {
	const entry = { absPath: "/x/y.md", hash: "hash1" };
	assert.equal(flagFor(entry, {}), "unreviewed");
	assert.equal(flagFor(entry, { "/x/y.md": { hash: "hash1", lastReviewedAt: 1, lastSentAt: 1 } }), "clean");
	assert.equal(flagFor(entry, { "/x/y.md": { hash: "hash2", lastReviewedAt: 1, lastSentAt: 1 } }), "unreviewed");
	assert.equal(flagFor(entry, { "/x/y.md": { lastReviewedAt: 1 } }), "unreviewed"); // corrupt record
});

test("recordReviewed is an immutable update keyed by absolute path", () => {
	const store = { "/other.md": { hash: "h", lastReviewedAt: 1, lastSentAt: 1 } };
	const next = recordReviewed(store, "/x/y.md", "hash1", 12345);
	assert.notEqual(next, store);
	assert.equal(store["/x/y.md"], undefined);
	assert.deepEqual(next["/x/y.md"], { hash: "hash1", lastReviewedAt: 12345, lastSentAt: 12345 });
	assert.ok(next["/other.md"]); // untouched
});

test("state store: round-trip, missing file, corrupt file all behave", async () => {
	const dir = await mkdtemp(path.join(tmpdir(), "artifact-state-"));
	try {
		const file = path.join(dir, "state.json");
		assert.deepEqual(await loadState(file), {}); // missing → {}
		const store = recordReviewed({}, "/a.md", "h1", 1);
		await saveState(store, file);
		assert.deepEqual(await loadState(file), store); // round-trip
		await writeFile(file, "{corrupt json!!");
		assert.deepEqual(await loadState(file), {}); // corrupt → {} (never throws)
		await writeFile(file, "[1,2,3]");
		assert.deepEqual(await loadState(file), {}); // array → {}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("formatOption shows flag, relative path, line count, date", () => {
	const entry = { relPath: "docs/plan.md", lines: 340, mtimeMs: new Date("2026-12-13T18:40:00Z").getTime() };
	const unrev = formatOption(entry, "unreviewed");
	assert.match(unrev, /● UNREVIEWED/);
	assert.match(unrev, /docs\/plan\.md/);
	assert.match(unrev, /340L/);
	const clean = formatOption(entry, "clean");
	assert.match(clean, /✓ clean/);
	assert.ok(!clean.includes("●"));
});

test("EXCLUDED_DIRS covers the noise set", () => {
	for (const d of ["node_modules", ".git", ".memory", "dist", "build", ".pi", ".wrangler"]) {
		assert.ok(EXCLUDED_DIRS.has(d), `${d} should be excluded`);
	}
});
