/**
 * pi-doc-reviewer — line-by-line document reviewer for the pi TUI.
 *
 * Entry points:
 *   - Slash command: /artifacts [path]   → no path: pick from a scanned list of
 *     markdown artifacts (flagged with unreviewed changes since last review);
 *     with path: review that file directly. Sends the payload back as a user message.
 *   - Agent tool:    request_review      → returns the payload as the tool result.
 *
 * Review state (which files are reviewed and at which content hash) lives in
 * ~/.pi/agent/doc-reviewer/state.json — global, so reviewing never dirties repos.
 *
 * The factory only registers capabilities; no side effects at load time.
 * All UI paths are guarded behind ctx.mode === "tui".
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TUI, KeybindingsManager } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { ReviewerComponent, type ReviewOutcome } from "./src/reviewer-component.ts";
import { ReviewState, buildSummaryText } from "./src/review-state.ts";
import {
	scanArtifacts,
	loadState,
	saveState,
	flagFor,
	recordReviewed,
	formatOption,
	hashContent,
	setArchived,
	clearArchived,
	splitByArchive,
	removeArtifactFiles,
	removeRecords,
	type ArtifactEntry,
	type ReviewStore,
} from "./src/artifact-index.ts";

type ReviewCtx = Pick<ExtensionContext, "mode" | "cwd" | "ui">;

/** Read the file; returns null when missing/unreadable (caller notifies). */
async function loadLines(cwd: string, fileArg: string): Promise<{ file: string; lines: string[] } | null> {
	const resolved = path.resolve(cwd, fileArg);
	try {
		const content = await readFile(resolved, "utf-8");
		// split("\n") on "" yields [""], so an empty file still reviews line 1.
		return { file: resolved, lines: content.split("\n") };
	} catch {
		return null;
	}
}

/** Open the reviewer UI as a FULL-SCREEN overlay and resolve with the outcome. */
function openReviewer(ctx: ReviewCtx, file: string, lines: string[]): Promise<ReviewOutcome> {
	return ctx.ui.custom<ReviewOutcome>(
		(tui: TUI, theme: Theme, _keybindings: KeybindingsManager, done) => {
			// No host dialogs: the component handles ALL confirmation internally.
			// Host dialogs over a full-screen overlay deadlock input (harness freeze —
			// KNOWN-ISSUES bug 2), so confirmations are in-overlay y/n states.
			return new ReviewerComponent(tui, theme, file, lines, new ReviewState(), done);
		},
		{
			// Full-screen: the overlay owns the terminal. The previous editor-slot
			// hosting was the narrow-layout bug (right edge stopped short of screen).
			overlay: true,
			overlayOptions: { width: "100%", maxHeight: "100%", anchor: "top-left", margin: 0 },
		},
	);
}

/** Mark a file reviewed (current-content hash) in the global state store. Best-effort. */
async function markReviewed(absPath: string, lines: string[]): Promise<void> {
	try {
		const store = await loadState();
		await saveState(recordReviewed(store, absPath, hashContent(lines.join("\n"))));
	} catch {
		/* never block the review flow on state bookkeeping */
	}
}

/** Pick an active artifact and archive it (state flag; the file stays put). */
async function archiveFlow(ctx: ReviewCtx, store: ReviewStore, active: ArtifactEntry[]): Promise<void> {
	if (active.length === 0) {
		ctx.ui.notify("No active artifacts to archive.", "info");
		return;
	}
	const options = active.map((e) => formatOption(e, flagFor(e, store)));
	const choice = await ctx.ui.select("Which artifact to archive?", options);
	if (!choice) return;
	const idx = options.indexOf(choice);
	if (idx < 0) return;
	const entry = active[idx]!;
	await saveState(setArchived(store, entry.absPath));
	ctx.ui.notify(`Archived ${entry.relPath} — restore via 📦 Manage archived`, "info");
}

/**
 * Archived list: per-item restore, or purge-all behind a confirmation
 * (permanent file deletion). Host confirm is SAFE here: no overlay is open
 * (the harness freeze was a host dialog rendered beneath a full-screen overlay).
 */
async function manageArchivedFlow(ctx: ReviewCtx, store: ReviewStore, archived: ArtifactEntry[]): Promise<void> {
	if (archived.length === 0) {
		ctx.ui.notify("No archived artifacts.", "info");
		return;
	}
	const PURGE = `💥 Purge ALL archived (${archived.length}) — permanent delete`;
	const options = [...archived.map((e) => `↩ Restore · ${e.relPath}`), PURGE];
	const choice = await ctx.ui.select("Archived artifacts", options);
	if (!choice) return;
	if (choice === PURGE) {
		const ok = await ctx.ui.confirm(
			"Purge all archived artifacts?",
			`Permanently delete ${archived.length} file(s):\n${archived.map((e) => "• " + e.relPath).join("\n")}`,
		);
		if (!ok) return;
		const paths = archived.map((e) => e.absPath);
		const deleted = await removeArtifactFiles(paths);
		await saveState(removeRecords(store, paths));
		ctx.ui.notify(`Purged ${deleted.length}/${paths.length} archived artifact(s).`, "info");
		return;
	}
	const idx = options.indexOf(choice);
	if (idx >= 0 && idx < archived.length) {
		const entry = archived[idx]!;
		await saveState(clearArchived(store, entry.absPath));
		ctx.ui.notify(`Restored ${entry.relPath}`, "info");
	}
}

export default function docReviewer(pi: ExtensionAPI) {
	pi.registerCommand("artifacts", {
		description:
			"Review an artifact line by line: /artifacts [path] — no path lists reviewable markdown with unreviewed-change flags",
		handler: async (args, ctx) => {
			if (ctx.mode !== "tui") {
				ctx.ui.notify("The review UI requires interactive pi mode (TUI)", "error");
				return;
			}
			const fileArg = (args ?? "").trim();
			let targetFile: string;
			let targetLines: string[];

			if (fileArg) {
				const loaded = await loadLines(ctx.cwd, fileArg);
				if (!loaded) {
					ctx.ui.notify(`Cannot read file for review: ${path.resolve(ctx.cwd, fileArg)}`, "error");
					return;
				}
				targetFile = loaded.file;
				targetLines = loaded.lines;
			} else {
				const entries = await scanArtifacts(ctx.cwd);
				if (entries.length === 0) {
					ctx.ui.notify("No artifacts in .pi/artifacts/. Ask the agent to place documents there (artifact-review skill), or review a specific file: /artifacts <path>", "info");
					return;
				}
				const store = await loadState();
				const { active, archived } = splitByArchive(entries, store);

				const ARCHIVE_ACTION = "🗄 Archive an artifact…";
				const MANAGE_ACTION = `📦 Manage archived (${archived.length})`;
				const options = [
					...active.map((e) => formatOption(e, flagFor(e, store))),
					ARCHIVE_ACTION,
					MANAGE_ACTION,
				];
				const choice = await ctx.ui.select("Review an artifact", options);
				if (!choice) return;
				const idx = options.indexOf(choice);
				if (idx < 0) return;

				if (choice === ARCHIVE_ACTION) {
					await archiveFlow(ctx, store, active);
					return;
				}
				if (choice === MANAGE_ACTION) {
					await manageArchivedFlow(ctx, store, archived);
					return;
				}

				const entry = active[idx]!;
				let content: string;
				try {
					content = await readFile(entry.absPath, "utf-8");
				} catch {
					ctx.ui.notify(`Cannot read ${entry.relPath}`, "error");
					return;
				}
				targetFile = entry.absPath;
				targetLines = content.split("\n");
			}

			const outcome = await openReviewer(ctx, targetFile, targetLines);
			if (outcome.cancelled) {
				ctx.ui.notify("Review discarded", "info");
				return;
			}
			// Readable markdown summary followed by the exact payload as a fenced json block.
			pi.sendUserMessage(buildSummaryText(outcome));
			await markReviewed(targetFile, targetLines);
		},
	});

	pi.registerTool({
		name: "request_review",
		label: "Request Document Review",
		description:
			"Open an interactive line-by-line review UI for a file and collect the user's comments. " +
			"Blocks until the user is done reviewing (or discards). The result contains a readable " +
			"summary of the comments plus a json payload with {file, comments:[{line,action,text}]}.",
		promptSnippet: "Ask the user to review a file line by line and collect their comments",
		promptGuidelines: [
			"Use request_review when the user asks to review a document or when a document needs human line-level feedback.",
		],
		parameters: Type.Object({
			path: Type.String({ description: "Path to the file to review" }),
			context: Type.Optional(
				Type.String({ description: "Optional context or instructions shown to the reviewer" }),
			),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			if (ctx.mode !== "tui") {
				return {
					content: [{ type: "text", text: "review UI unavailable in this mode" }],
					details: { file: params.path, comments: [], cancelled: true },
					isError: true,
				};
			}
			const loaded = await loadLines(ctx.cwd, params.path);
			if (!loaded) {
				return {
					content: [{ type: "text", text: `Could not open review for: ${path.resolve(ctx.cwd, params.path)}` }],
					details: { file: params.path, comments: [], cancelled: true },
					isError: true,
				};
			}
			const outcome = await openReviewer(ctx, loaded.file, loaded.lines);
			if (outcome.cancelled) {
				return {
					content: [{ type: "text", text: "The user discarded the review. No comments were produced." }],
					details: outcome,
				};
			}
			await markReviewed(loaded.file, loaded.lines);
			return {
				content: [{ type: "text", text: buildSummaryText(outcome, params.context) }],
				details: outcome,
			};
		},
	});
}
