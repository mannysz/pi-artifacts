/**
 * pi-doc-reviewer — line-by-line document reviewer for the pi TUI.
 *
 * Entry points:
 *   - Slash command: /artifacts [path]   → no path: picker overlay with Live/Archived
 *     views (a=archive, r=restore, p=purge-all behind an internal y/n confirm,
 *     Tab=switch view, Enter=open for review, esc=close); with path: review that
 *     file directly. Sends the payload back as a user message.
 *   - Agent tool:    request_review      → returns the payload as the tool result.
 *
 * Lifecycle (v0.5.0): review sends AUTO-ARCHIVE the artifact; an archived
 * artifact revives to the active list only when its content hash changes.
 * Archive/restore/purge are state operations — files never move on their own.
 *
 * Review state lives in ~/.pi/agent/doc-reviewer/state.json — global, so
 * reviewing never dirties repos.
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
	hashContent,
	setArchived,
	clearArchived,
	splitByArchive,
	removeArtifactFiles,
	removeRecords,
	markReviewedAndArchive,
} from "./src/artifact-index.ts";
import {
	ArtifactPickerComponent,
	type PickerCallbacks,
	type PickerInitial,
	type PickerResult,
} from "./src/artifact-picker.ts";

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

/** Record a review send: mark reviewed AND auto-archive (v0.5.0 lifecycle —
 *  reviewed artifacts leave the active list; a content change revives them). */
async function recordSend(absPath: string, lines: string[]): Promise<void> {
	try {
		const store = await loadState();
		await saveState(markReviewedAndArchive(store, absPath, hashContent(lines.join("\n"))));
	} catch {
		/* never block the review flow on state bookkeeping */
	}
}

/** Open the artifact picker (Live/Archived views, internal keys). Resolves with
 *  the chosen entry for review, or null when closed.
 *
 *  Non-overlay on purpose: ctx.ui.custom without overlay mounts the component
 *  INLINE in the editor slot at the bottom of the screen — the exact same mount
 *  path as pi's native ui.select (verified in interactive-mode.js
 *  showExtensionCustom: editorContainer.addChild + auto-restore on close).
 *  The earlier 80%×70% center overlay floated mid-screen and was hard to see. */
function openPicker(ctx: ReviewCtx, initial: PickerInitial, cb: PickerCallbacks): Promise<PickerResult> {
	return ctx.ui.custom<PickerResult>(
		(tui: TUI, theme: Theme, _keybindings: KeybindingsManager, done) =>
			new ArtifactPickerComponent(tui, theme, initial, cb, done),
	);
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
				let store = await loadState();
				const { active, archived } = splitByArchive(entries, store);
				const picked = await openPicker(ctx, { active, archived, store }, {
					onArchive: async (entry) => {
						store = setArchived(store, entry.absPath, entry.hash);
						await saveState(store);
					},
					onRestore: async (entry) => {
						store = clearArchived(store, entry.absPath);
						await saveState(store);
					},
					onPurgeAll: async (victims) => {
						const paths = victims.map((e) => e.absPath);
						await removeArtifactFiles(paths);
						store = removeRecords(store, paths);
						await saveState(store);
					},
				});
				if (!picked) return;
				const entry = picked.entry;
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
			await recordSend(targetFile, targetLines);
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
			await recordSend(loaded.file, loaded.lines);
			return {
				content: [{ type: "text", text: buildSummaryText(outcome, params.context) }],
				details: outcome,
			};
		},
	});
}
