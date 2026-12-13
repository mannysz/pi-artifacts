/**
 * Artifact discovery + review-state store (pure logic; fs via node:fs/promises).
 *
 * "Artifacts" are the markdown documents an agent places for review under
 * `.pi/artifacts/` (convention taught by the bundled artifact-review skill;
 * one folder per review batch/session). The scan NEVER wanders the whole
 * worktree — only the artifacts root — so /artifacts lists exactly what was
 * offered for review, with the session folder visible in each entry.
 *
 * "Unreviewed changes" = file never reviewed OR content hash differs from the
 * hash recorded at the last successful review send. State lives globally at
 * ~/.pi/agent/pi-artifacts/state.json (keyed by absolute path) so reviewing
 * never dirties the reviewed repo. All IO is best-effort: failures degrade to
 * "unreviewed" / empty state, never crash the review flow.
 */

import { createHash } from "node:crypto";
import { readdir, readFile, stat, mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";

/** Directories never scanned (vendor/VCS/build/memory noise). */
export const EXCLUDED_DIRS = new Set([
	"node_modules", ".git", ".memory", "dist", "build", ".pi", ".wrangler", ".next", "coverage", "__pycache__",
]);

/** Global review-state store location. */
export const STATE_FILE = path.join(os.homedir(), ".pi", "agent", "pi-artifacts", "state.json");

export interface ArtifactEntry {
	absPath: string;
	relPath: string;
	mtimeMs: number;
	lines: number;
	hash: string;
	sizeBytes: number;
}

export interface StateRecord {
	hash?: string;
	lastReviewedAt?: number;
	lastSentAt?: number;
	/** Set when the user archived the artifact from the picker. Archived docs are excluded from the active list until restored. */
	archivedAt?: number;
}

export type ReviewStore = Record<string, StateRecord>;

export type Flag = "unreviewed" | "clean";

/** sha256 of file content (hex). */
export function hashContent(content: string): string {
	return createHash("sha256").update(content).digest("hex");
}

/**
 * Scan the artifacts root (default: <cwd>/.pi/artifacts) recursively for
 * markdown documents. Sorted by mtime desc, capped. relPath is relative to
 * cwd so the session folder shows in the picker. Missing root → [].
 * Unreadable files are skipped; walk depth and entry guards keep it cheap.
 */
export async function scanArtifacts(
	cwd: string,
	opts: { cap?: number; maxDepth?: number; root?: string } = {},
): Promise<ArtifactEntry[]> {
	const cap = opts.cap ?? 50;
	const maxDepth = opts.maxDepth ?? 6;
	const rootDir = path.join(cwd, opts.root ?? ".pi/artifacts");
	const out: ArtifactEntry[] = [];
	let visited = 0;

	async function walk(dir: string, depth: number): Promise<void> {
		if (depth > maxDepth || visited > 4000) return;
		let entries;
		try {
			entries = await readdir(dir, { withFileTypes: true });
		} catch {
			return; // unreadable dir: skip
		}
		for (const e of entries) {
			if (out.length >= cap * 4) return; // plenty for sort+cap
			const abs = path.join(dir, e.name);
			if (e.isDirectory()) {
				if (!EXCLUDED_DIRS.has(e.name) && !e.name.startsWith(".")) await walk(abs, depth + 1);
			} else if (e.isFile() && e.name.toLowerCase().endsWith(".md")) {
				visited += 1;
				try {
					const [content, st] = await Promise.all([readFile(abs, "utf-8"), stat(abs)]);
					out.push({
						absPath: abs,
						relPath: path.relative(cwd, abs),
						mtimeMs: st.mtimeMs,
						lines: content.split("\n").length,
						hash: hashContent(content),
						sizeBytes: st.size,
					});
				} catch {
					// unreadable file: skip silently
				}
			}
		}
	}

	await walk(rootDir, 0);
	out.sort((a, b) => b.mtimeMs - a.mtimeMs);
	return out.slice(0, cap);
}

/** Load the review-state store. Missing/corrupt → {} (never throws). */
export async function loadState(file: string = STATE_FILE): Promise<ReviewStore> {
	try {
		const raw = await readFile(file, "utf-8");
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as ReviewStore) : {};
	} catch {
		return {};
	}
}

/** Persist the store (best-effort; creates the directory). */
export async function saveState(store: ReviewStore, file: string = STATE_FILE): Promise<void> {
	try {
		await mkdir(path.dirname(file), { recursive: true });
		await writeFile(file, JSON.stringify(store, null, 2) + "\n", "utf-8");
	} catch {
		// best-effort: a failed state write must never break reviewing
	}
}

/** Flag an entry: "clean" only when the store's hash matches current content. */
export function flagFor(entry: Pick<ArtifactEntry, "absPath" | "hash">, store: ReviewStore): Flag {
	const rec = store[entry.absPath];
	return rec && typeof rec.hash === "string" && rec.hash === entry.hash ? "clean" : "unreviewed";
}

/** Record a successful review send for a file (immutable merge — preserves other fields). */
export function recordReviewed(store: ReviewStore, absPath: string, hash: string, now: number = Date.now()): ReviewStore {
	return { ...store, [absPath]: { ...store[absPath], hash, lastReviewedAt: now, lastSentAt: now } };
}

/**
 * Review-send + auto-archive in one step (v0.5.0 lifecycle: reviewed artifacts
 * leave the active list automatically and return only when content changes).
 */
export function markReviewedAndArchive(store: ReviewStore, absPath: string, hash: string, now: number = Date.now()): ReviewStore {
	return { ...store, [absPath]: { ...store[absPath], hash, lastReviewedAt: now, lastSentAt: now, archivedAt: now } };
}

/**
 * Mark an artifact archived. Stamps the CURRENT content hash so the revival
 * rule ("only back if there is a new change") compares against archive time.
 */
export function setArchived(store: ReviewStore, absPath: string, hash: string, now: number = Date.now()): ReviewStore {
	return { ...store, [absPath]: { ...store[absPath], archivedAt: now, hash } };
}

/** Remove the archive flag (restores to the active list; review fields untouched). */
export function clearArchived(store: ReviewStore, absPath: string): ReviewStore {
	const rec = store[absPath];
	if (!rec) return store;
	const { archivedAt: _drop, ...rest } = rec;
	return { ...store, [absPath]: rest };
}

/**
 * Partition scanned entries into active vs archived per the state store.
 * Revival rule (v0.5.0): an archived entry returns to ACTIVE when its content
 * hash differs from the hash stamped at archive time — "only brought back if
 * there is a new change".
 */
export function splitByArchive(
	entries: ArtifactEntry[],
	store: ReviewStore,
): { active: ArtifactEntry[]; archived: ArtifactEntry[] } {
	const active: ArtifactEntry[] = [];
	const archived: ArtifactEntry[] = [];
	for (const e of entries) {
		const rec = store[e.absPath];
		const staysArchived = Boolean(rec?.archivedAt) && rec?.hash === e.hash;
		(staysArchived ? archived : active).push(e);
	}
	return { active, archived };
}

/** Permanently delete artifact files (purge). Best-effort per file; returns deleted paths. */
export async function removeArtifactFiles(absPaths: readonly string[]): Promise<string[]> {
	const deleted: string[] = [];
	for (const p of absPaths) {
		try {
			await rm(p, { force: true });
			deleted.push(p);
		} catch {
			// unreadable/unlinked file: continue with the rest
		}
	}
	return deleted;
}

/** Drop state records for purged paths (immutable). */
export function removeRecords(store: ReviewStore, absPaths: readonly string[]): ReviewStore {
	const next: ReviewStore = {};
	const drop = new Set(absPaths);
	for (const [k, v] of Object.entries(store)) {
		if (!drop.has(k)) next[k] = v;
	}
	return next;
}

/** One select() option string: flag mark, relative path, line count, mtime stamp. */
export function formatOption(entry: Pick<ArtifactEntry, "relPath" | "lines" | "mtimeMs">, flag: Flag): string {
	const when = new Date(entry.mtimeMs);
	const date = when.toLocaleDateString("en-US", { month: "short", day: "numeric" });
	const time = when.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
	const mark = flag === "unreviewed" ? "● UNREVIEWED" : "✓ clean    ";
	return `${mark} · ${entry.relPath} · ${entry.lines}L · ${date} ${time}`;
}
