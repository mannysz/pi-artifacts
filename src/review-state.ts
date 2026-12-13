/**
 * Pure review state: comment map + payload builder. No TUI, no I/O.
 *
 * A review attaches comments to lines (1-based) of a file being reviewed.
 * Actions in the payload are "add" (first comment on that line during this
 * review) or "edit" (comment on that line was set more than once). A deleted
 * comment simply disappears from the payload.
 */

export type CommentAction = "add" | "edit";

/** One comment in the outbound payload. `line` is 1-based. */
export interface ReviewComment {
	line: number;
	action: CommentAction;
	text: string;
}

/** Full payload shared by the command flow and the tool flow. */
export interface ReviewPayload {
	file: string;
	comments: ReviewComment[];
	cancelled: boolean;
}

/** Internal per-line record. */
export interface StoredComment {
	text: string;
	updatedAt: number;
	/** True once the comment has been replaced at least once (so it is now an "edit"). */
	edited: boolean;
}

export class ReviewState {
	private comments = new Map<number, StoredComment>();

	/** Set (or replace) the comment on `line`. First set → "add"; later sets mark it "edit". */
	setComment(line: number, text: string, now: number = Date.now()): void {
		const existing = this.comments.get(line);
		this.comments.set(line, { text, updatedAt: now, edited: Boolean(existing) });
	}

	/** Remove the comment on `line`. Returns true when a comment was removed. */
	deleteComment(line: number): boolean {
		return this.comments.delete(line);
	}

	getComment(line: number): string | undefined {
		return this.comments.get(line)?.text;
	}

	getEntry(line: number): StoredComment | undefined {
		return this.comments.get(line);
	}

	hasComment(line: number): boolean {
		return this.comments.has(line);
	}

	/** Number of lines with comments. */
	get count(): number {
		return this.comments.size;
	}

	/** Commented line numbers in ascending order. */
	lines(): number[] {
		return [...this.comments.keys()].sort((a, b) => a - b);
	}

	/** Payload with comments sorted by line, actions derived from add/edit history. */
	sortedPayload(file: string, cancelled: boolean = false): ReviewPayload {
		const comments: ReviewComment[] = this.lines().map((line) => {
			const entry = this.comments.get(line)!;
			return { line, action: entry.edited ? ("edit" as const) : ("add" as const), text: entry.text };
		});
		return { file, comments, cancelled };
	}
}

/**
 * Human-readable markdown summary of a payload, followed by a fenced json
 * block containing the exact payload (JSON.stringify'd). Used by both the
 * command flow (as the user message) and the tool flow (as tool content).
 */
export function buildSummaryText(payload: ReviewPayload, context?: string): string {
	const lines: string[] = [];
	lines.push(`# Document review: ${payload.file}`);
	lines.push("");
	if (context && context.trim()) {
		lines.push(`Context from agent: ${context.trim()}`);
		lines.push("");
	}
	if (payload.cancelled) {
		lines.push("The review was cancelled by the user. No comments were produced.");
	} else if (payload.comments.length === 0) {
		lines.push("No comments were added during the review.");
	} else {
		const n = payload.comments.length;
		lines.push(`${n} comment${n === 1 ? "" : "s"}:`);
		lines.push("");
		for (const c of payload.comments) {
			lines.push(`- **L${c.line}** (${c.action}): ${c.text}`);
		}
	}
	lines.push("");
	lines.push("```json");
	lines.push(JSON.stringify(payload, null, 2));
	lines.push("```");
	return lines.join("\n");
}