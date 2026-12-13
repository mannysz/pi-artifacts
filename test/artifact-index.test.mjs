/**
 * Artifact discovery + review-state store tests (temp-dir fixtures).
 * Convention under test: ONLY <cwd>/.pi/artifacts/** is scanned — the worktree
 * outside the artifacts root is never listed (regression: worktree-wide scan).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, mkdir, utimes, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	scanArtifacts, loadState, saveState, flagFor, recordReviewed,
	formatOption, hashContent, setArchived, clearArchived, splitByArchive,
	removeArtifactFiles, removeRecords, markReviewedAndArchive, EXCLUDED_DIRS,
} from "../src/artifact-index.ts";

async function fixture() {
	const dir = await mkdtemp(path.join(tmpdir(), "artifact-index-"));
	const art = path.join(dir, ".pi", "artifacts");
	// session folders with review docs
	await mkdir(path.join(art, "sess-1"), { recursive: true });
	await mkdir(path.join(art, "sess-2"), { recursive: true });
	await writeFile(path.join(art, "sess-1", "b-newer.md"), "# B\nline2\nline3\n");
	await writeFile(path.join(art, "sess-1", "notes.md"), "plain notes");
	await writeFile(path.join(art, "sess-2", "a-older.md"), "# A\n");
	// noise that MUST be excluded (outside root / excluded dirs / non-md)
	await writeFile(path.join(dir, "file.md"), "# outside root");
	await mkdir(path.join(dir, "docs"), { recursive: true });
	await writeFile(path.join(dir, "docs", "x.md"), "# outside root 2");
	await mkdir(path.join(art, "sess-1", "node_modules"), { recursive: true });
	await writeFile(path.join(art, "sess-1", "node_modules", "dep.md"), "# vendor");
	await mkdir(path.join(dir, ".pi"), { recursive: true });
	await writeFile(path.join(dir, ".pi", "config.json"), "{}");
	// mtimes: b-newer > a-older > notes
	const now = Date.now() / 1000;
	await utimes(path.join(art, "sess-2", "a-older.md"), now - 3600, now - 3600);
	await utimes(path.join(art, "sess-1", "b-newer.md"), now, now);
	await utimes(path.join(art, "sess-1", "notes.md"), now - 7200, now - 7200);
	return dir;
}

test("scanArtifacts lists ONLY .pi/artifacts docs, sorted mtime desc", async () => {
	const dir = await fixture();
	try {
		const all = await scanArtifacts(dir);
		const rels = all.map((e) => e.relPath);
		assert.deepEqual(rels, [
			path.join(".pi", "artifacts", "sess-1", "b-newer.md"),
			path.join(".pi", "artifacts", "sess-2", "a-older.md"),
			path.join(".pi", "artifacts", "sess-1", "notes.md"),
		]);
		// worktree noise excluded
		assert.ok(!rels.some((r) => r === "file.md" || r.startsWith("docs")), "outside-root file leaked");
		assert.ok(!rels.some((r) => r.includes("node_modules")), "vendor leaked");
		assert.ok(!rels.some((r) => r.endsWith(".json")));
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("scanArtifacts caps results", async () => {
	const dir = await fixture();
	try {
		const capped = await scanArtifacts(dir, { cap: 2 });
		assert.equal(capped.length, 2);
		assert.ok(capped[0].relPath.endsWith("b-newer.md"));
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("scanArtifacts on missing artifacts root returns [] (guided fallback)", async () => {
	const dir = await mkdtemp(path.join(tmpdir(), "artifact-empty-"));
	try {
		await writeFile(path.join(dir, "anywhere.md"), "# not in .pi/artifacts");
		const entries = await scanArtifacts(dir);
		assert.deepEqual(entries, []);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("scanArtifacts entries carry hash, lines, mtime, size", async () => {
	const dir = await fixture();
	try {
		const first = (await scanArtifacts(dir))[0];
		assert.ok(first.relPath.endsWith("b-newer.md"));
		assert.equal(first.lines, 4); // "# B\nline2\nline3\n".split("\n") → 4 segments
		assert.equal(first.hash.length, 64);
		assert.ok(first.sizeBytes > 0);
		assert.ok(first.mtimeMs > 0);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("hashContent is deterministic and content-sensitive", () => {
	assert.equal(hashContent("abc"), hashContent("abc"));
	assert.notEqual(hashContent("abc"), hashContent("abd"));
	assert.equal(hashContent("abc").length, 64);
});

test("flagFor: never-reviewed → unreviewed; matching hash → clean; changed → unreviewed", () => {
	const entry = { absPath: "/x/.pi/artifacts/s/plan.md", hash: "hash1" };
	assert.equal(flagFor(entry, {}), "unreviewed");
	assert.equal(flagFor(entry, { [entry.absPath]: { hash: "hash1", lastReviewedAt: 1, lastSentAt: 1 } }), "clean");
	assert.equal(flagFor(entry, { [entry.absPath]: { hash: "hash2", lastReviewedAt: 1, lastSentAt: 1 } }), "unreviewed");
	assert.equal(flagFor(entry, { [entry.absPath]: { lastReviewedAt: 1 } }), "unreviewed"); // corrupt record
});

test("recordReviewed is an immutable update keyed by absolute path", () => {
	const store = { "/other.md": { hash: "h", lastReviewedAt: 1, lastSentAt: 1 } };
	const next = recordReviewed(store, "/x/y.md", "hash1", 12345);
	assert.notEqual(next, store);
	assert.equal(store["/x/y.md"], undefined);
	assert.deepEqual(next["/x/y.md"], { hash: "hash1", lastReviewedAt: 12345, lastSentAt: 12345 });
	assert.ok(next["/other.md"]);
});

test("state store: round-trip, missing file, corrupt file all behave", async () => {
	const dir = await mkdtemp(path.join(tmpdir(), "artifact-state-"));
	try {
		const file = path.join(dir, "state.json");
		assert.deepEqual(await loadState(file), {});
		const store = recordReviewed({}, "/a.md", "h1", 1);
		await saveState(store, file);
		assert.deepEqual(await loadState(file), store);
		await writeFile(file, "{corrupt json!!");
		assert.deepEqual(await loadState(file), {});
		await writeFile(file, "[1,2,3]");
		assert.deepEqual(await loadState(file), {});
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("formatOption shows flag, relative path (with session folder), line count", () => {
	const entry = { relPath: ".pi/artifacts/2026-12-13/plan.md", lines: 340, mtimeMs: new Date("2026-12-13T18:40:00Z").getTime() };
	const unrev = formatOption(entry, "unreviewed");
	assert.match(unrev, /● UNREVIEWED/);
	assert.match(unrev, /2026-12-13\/plan\.md/);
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

test("recordReviewed merges and preserves archivedAt", () => {
	const archivedStore = setArchived({}, "/x/y.md", "h9", 999);
	const reviewed = recordReviewed(archivedStore, "/x/y.md", "hash2", 12345);
	assert.equal(reviewed["/x/y.md"].archivedAt, 999);
	assert.equal(reviewed["/x/y.md"].hash, "hash2");
	assert.equal(reviewed["/x/y.md"].lastSentAt, 12345);
});

test("markReviewedAndArchive stamps hash + archivedAt + timestamps in one step", () => {
	const store = recordReviewed({}, "/a.md", "old", 1);
	const next = markReviewedAndArchive(store, "/a.md", "new", 500);
	assert.deepEqual(next["/a.md"], { hash: "new", lastReviewedAt: 500, lastSentAt: 500, archivedAt: 500 });
});

test("setArchived stamps the current hash (revival baseline)", () => {
	const store = setArchived({}, "/a.md", "h-current", 200);
	assert.equal(store["/a.md"].archivedAt, 200);
	assert.equal(store["/a.md"].hash, "h-current");
});

test("setArchived/clearArchived round-trip preserves review fields", () => {
	let store = recordReviewed({}, "/a.md", "h1", 100);
	store = setArchived(store, "/a.md", "h1", 200);
	assert.equal(store["/a.md"].archivedAt, 200);
	assert.equal(store["/a.md"].hash, "h1");
	store = clearArchived(store, "/a.md");
	assert.equal(store["/a.md"].archivedAt, undefined);
	assert.equal(store["/a.md"].hash, "h1");
	assert.equal(clearArchived(store, "/missing.md")["/missing.md"], undefined);
});

test("splitByArchive partitions active vs archived (hash-matched)", () => {
	const entries = [
		{ absPath: "/a.md", hash: "h1" },
		{ absPath: "/b.md", hash: "h2" },
		{ absPath: "/c.md", hash: "h3" },
	];
	const store = { "/b.md": { archivedAt: 1, hash: "h2" } };
	const { active, archived } = splitByArchive(entries, store);
	assert.deepEqual(active.map((e) => e.absPath), ["/a.md", "/c.md"]);
	assert.deepEqual(archived.map((e) => e.absPath), ["/b.md"]);
});

test("revival rule: archived entry with CHANGED hash returns to active", () => {
	const entries = [{ absPath: "/b.md", hash: "h2-NEW" }];
	const store = { "/b.md": { archivedAt: 1, hash: "h2-old" } };
	const { active, archived } = splitByArchive(entries, store);
	assert.deepEqual(active.map((e) => e.absPath), ["/b.md"]);
	assert.deepEqual(archived, []);
});

test("removeArtifactFiles deletes files and tolerates missing ones", async () => {
	const dir = await mkdtemp(path.join(tmpdir(), "artifact-purge-"));
	try {
		const f1 = path.join(dir, "one.md");
		const f2 = path.join(dir, "two.md");
		await writeFile(f1, "x");
		await writeFile(f2, "x");
		const deleted = await removeArtifactFiles([f1, f2, path.join(dir, "gone.md")]);
		assert.equal(deleted.length, 3); // rm --force tolerates missing
		const { readdir } = await import("node:fs/promises");
		assert.deepEqual(await readdir(dir), []);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("removeRecords drops only the purged keys", () => {
	const store = { "/a.md": { hash: "h" }, "/b.md": { hash: "h" }, "/c.md": { hash: "h" } };
	const next = removeRecords(store, ["/a.md", "/c.md"]);
	assert.deepEqual(Object.keys(next), ["/b.md"]);
});
