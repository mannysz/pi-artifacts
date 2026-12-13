/**
 * Reviewer component: FULL-WIDTH line-by-line document review surface for
 * ctx.ui.custom() (full-screen overlay).
 *
 * Layout: markdown view spans the entire width with a 3-char gutter
 * ("▸" current line, "●" commented lines). No side panel — comments are
 * captured through an in-overlay dialog box and tracked via gutter markers
 * plus a footer preview.
 *
 * ALL interactions are internal key-states (doom-overlay pattern). NO host
 * dialogs (ctx.ui.confirm/input/editor) are opened while this overlay is up:
 * a focused full-screen overlay retains input ownership, so host dialogs
 * render BENEATH it (invisible) while stealing input — that deadlock froze
 * the TUI on esc (caught in initial smoke testing). Confirmation prompts are
 * rendered as in-overlay boxes with y/n handling.
 *
 * Modes:
 * - browse:          ↑↓/jk move, PageUp/Down jump, c comment, d delete,
 *                    y send, esc discard
 * - comment:         dialog box with embedded Input; enter = save, esc = discard
 * - confirm-delete:  "Delete comment on L<n>?"   y = delete, n/esc = keep
 * - confirm-send:    "Send N comment(s)?"         y = send, n/esc = keep reviewing
 * - confirm-discard: "Discard everything?"        y = discard, n/esc = keep reviewing
 */

import { Input, matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { Component, Focusable, TUI } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { MarkdownHighlighter } from "./highlighter.ts";
import type { StyleFn } from "./highlighter.ts";
import { ReviewState, type ReviewPayload } from "./review-state.ts";
import { buildStyleFn, safeStyle, asThemeLike, type ThemeLike } from "./theme-style.ts";

export type ReviewOutcome = ReviewPayload;

const GUTTER_WIDTH = 3; // " ▸ " / " ● " / "   "
const DEFAULT_TERM_HEIGHT = 24;
const DIALOG_MIN_WIDTH = 44;
const DIALOG_MAX_WIDTH = 88;
const COMMENT_PREVIEW_WIDTH = 60;

type Mode = "browse" | "comment" | "confirm-delete" | "confirm-send" | "confirm-discard";

export class ReviewerComponent implements Component, Focusable {
	private tui: TUI;
	private theme: Theme;
	private file: string;
	private lines: string[];
	private state: ReviewState;
	private done: (result: ReviewOutcome) => void;
	private _focused = false;
	private mode: Mode = "browse";
	private cursor = 0; // 0-based logical line index
	private viewHeight = 16; // file display rows from the last render (for PageUp/Down)
	private doneCalled = false;
	private scrollStart: number | undefined;
	private input = new Input({ placeholder: "your comment…" });
	private highlighter = new MarkdownHighlighter();
	private tl: ThemeLike;
	private styleFn: StyleFn;

	/** Focusable: forwarded to the Input child so IME candidate windows land correctly. */
	get focused(): boolean {
		return this._focused;
	}
	set focused(value: boolean) {
		this._focused = value;
		this.input.focused = value && this.mode === "comment";
	}

	constructor(
		tui: TUI,
		theme: Theme,
		file: string,
		lines: string[],
		state: ReviewState,
		done: (result: ReviewOutcome) => void,
	) {
		this.tui = tui;
		this.theme = theme;
		this.file = file;
		this.lines = lines;
		this.state = state;
		this.done = done;
		this.tl = asThemeLike(theme);
		this.styleFn = buildStyleFn(this.tl);
		if (this.lines.length === 0) this.lines = [""];
		this.input.onSubmit = () => this.saveComment();
		this.input.onEscape = () => this.discardComment();
	}

	// ------------------------------------------------------------------ input

	handleInput(data: string): void {
		if (this.doneCalled) return;

		if (this.mode === "comment") {
			// The Input child owns everything (onSubmit/onEscape fire callbacks).
			this.input.handleInput(data);
			this.tui.requestRender();
			return;
		}

		if (this.mode.startsWith("confirm-")) {
			this.handleConfirmKey(data);
			return;
		}

		// browse mode
		if (matchesKey(data, "up") || data === "k") {
			this.move(-1);
		} else if (matchesKey(data, "down") || data === "j") {
			this.move(1);
		} else if (matchesKey(data, "pageUp")) {
			this.move(-Math.max(1, Math.floor(this.viewHeight / 2)));
		} else if (matchesKey(data, "pageDown")) {
			this.move(Math.max(1, Math.floor(this.viewHeight / 2)));
		} else if (data === "c") {
			this.enterCommentMode();
		} else if (data === "d") {
			if (this.state.hasComment(this.cursor + 1)) this.mode = "confirm-delete";
			this.tui.requestRender();
		} else if (data === "y") {
			this.mode = "confirm-send";
			this.tui.requestRender();
		} else if (matchesKey(data, "escape")) {
			this.mode = "confirm-discard";
			this.tui.requestRender();
		}
	}

	private handleConfirmKey(data: string): void {
		const yes = data === "y" || data === "Y" || matchesKey(data, "enter");
		const no = data === "n" || data === "N" || matchesKey(data, "escape");
		if (!yes && !no) return;
		const mode = this.mode;
		this.mode = "browse";
		if (yes) {
			if (mode === "confirm-delete") {
				this.state.deleteComment(this.cursor + 1);
			} else if (mode === "confirm-send") {
				this.doneCalled = true;
				this.done(this.state.sortedPayload(this.file));
				return;
			} else if (mode === "confirm-discard") {
				this.doneCalled = true;
				this.done({ file: this.file, comments: [], cancelled: true });
				return;
			}
		}
		this.tui.requestRender();
	}

	private move(delta: number): void {
		const next = Math.min(this.lines.length - 1, Math.max(0, this.cursor + delta));
		if (next !== this.cursor) {
			this.cursor = next;
			this.tui.requestRender();
		}
	}

	// ---------------------------------------------------------- comment mode

	private enterCommentMode(): void {
		this.mode = "comment";
		this.input.setValue(this.state.getComment(this.cursor + 1) ?? "");
		this.input.focused = this._focused;
		this.tui.requestRender();
	}

	/** Enter: save non-empty text. Empty input behaves like esc (discard). */
	private saveComment(): void {
		const text = this.input.getValue();
		if (text.trim() !== "") {
			this.state.setComment(this.cursor + 1, text.trim());
		}
		this.exitCommentMode();
	}

	/** Esc: discard changes to this comment — restore the pre-dialog state exactly. */
	private discardComment(): void {
		// Input holds the prefill unless the user typed; discarding means the
		// state simply keeps whatever it had (we never mutated it mid-dialog).
		this.exitCommentMode();
	}

	private exitCommentMode(): void {
		this.mode = "browse";
		this.input.focused = false;
		this.tui.requestRender();
	}

	// ---------------------------------------------------------------- render

	invalidate(): void {
		this.highlighter.invalidate();
	}

	dispose(): void {
		// No session-scoped resources; nothing to release.
	}

	private terminalHeight(): number {
		const rows = (this.tui as { terminal?: { rows?: number } })?.terminal?.rows;
		return typeof rows === "number" && rows > 0 ? rows : DEFAULT_TERM_HEIGHT;
	}

	render(width: number): string[] {
		const w = Math.max(20, width);
		const gutteredWidth = Math.max(8, w - GUTTER_WIDTH);

		const highlighted = this.highlighter.result(this.lines, gutteredWidth, this.styleFn);
		const displayCount = highlighted.lines.length;

		// Full-screen overlay owns the terminal: full row budget, minus header+footer.
		const totalRows = Math.max(6, this.terminalHeight());
		const bodyRows = Math.max(3, totalRows - 2);

		// Scroll window: keep the cursor's display line visible.
		let cursorDisplay = highlighted.lineMap.indexOf(this.cursor);
		if (cursorDisplay < 0) cursorDisplay = 0;
		let start = this.scrollStart ?? 0;
		if (cursorDisplay < start) start = cursorDisplay;
		if (cursorDisplay >= start + bodyRows) start = cursorDisplay - bodyRows + 1;
		start = Math.max(0, Math.min(start, Math.max(0, displayCount - bodyRows)));
		this.scrollStart = start;
		this.viewHeight = bodyRows;

		// File lines with gutter (full width — no panel, no divider).
		const fileLines: string[] = [];
		for (let row = 0; row < bodyRows; row++) {
			const di = start + row;
			if (di >= displayCount) {
				fileLines.push("");
				continue;
			}
			const logical = highlighted.lineMap[di]!;
			const isCurrent = logical === this.cursor;
			const isCommented = this.state.hasComment(logical + 1);
			// Gutter markers: ▸ current line, 💬 commented line. The emoji is a WIDE
			// character (2 cols on most terminals), so pad via visibleWidth() to keep
			// columns aligned even where the emoji renders narrow.
			const rawGutter = isCurrent
				? safeStyle(this.tl, " ▸ ", { fg: "accent" })
				: isCommented
					? safeStyle(this.tl, "💬 ", { fg: "accent" })
					: "   ";
			const gutter =
				visibleWidth(rawGutter) < GUTTER_WIDTH
					? rawGutter + " ".repeat(GUTTER_WIDTH - visibleWidth(rawGutter))
					: rawGutter;
			const body = truncateToWidth(highlighted.lines[di]!, Math.max(1, gutteredWidth));
			fileLines.push(truncateToWidth(gutter + body, w));
		}

		// Overlay the active dialog box onto the file view (centered vertically).
		if (this.mode !== "browse") {
			this.overlayDialog(fileLines, w);
		}

		const out: string[] = [this.renderHeader(w)];
		out.push(...fileLines.slice(0, bodyRows));
		out.push(this.renderFooter(w));
		return out;
	}

	/** Render the in-overlay dialog box (comment input or y/n confirmation). */
	private overlayDialog(fileLines: string[], w: number): void {
		const boxWidth = Math.min(DIALOG_MAX_WIDTH, Math.max(DIALOG_MIN_WIDTH, Math.floor(w * 0.7)));
		const inner = boxWidth - 4; // "│ " + content + " │"
		const lines: string[] = [];

		if (this.mode === "comment") {
			const prompt = safeStyle(this.tl, `L${this.cursor + 1} › comment`, { fg: "accent", bold: true });
			lines.push(prompt);
			lines.push(...this.input.render(Math.max(4, inner)).slice(0, 1));
			lines.push(safeStyle(this.tl, "enter: save · esc: discard", { fg: "muted" }));
		} else {
			const questions: Record<string, string> = {
				"confirm-delete": `Delete the comment on L${this.cursor + 1}?`,
				"confirm-send": `Send ${this.state.count} comment${this.state.count === 1 ? "" : "s"} back to the agent?`,
				"confirm-discard": "Discard all review changes and exit?",
			};
			const hints: Record<string, string> = {
				"confirm-delete": "y: delete · n/esc: keep comment",
				"confirm-send": "y: send · n/esc: keep reviewing",
				"confirm-discard": "y: discard & exit · n/esc: keep reviewing",
			};
			lines.push(safeStyle(this.tl, questions[this.mode]!, { bold: true }));
			lines.push(safeStyle(this.tl, hints[this.mode]!, { fg: "muted" }));
		}

		const boxHeight = lines.length + 2; // + top/bottom borders
		const boxStart = Math.max(0, Math.floor((fileLines.length - boxHeight) / 2));
		const pad = " ".repeat(Math.max(0, Math.floor((w - boxWidth) / 2)));
		const border = safeStyle(this.tl, "─".repeat(boxWidth), { fg: "border" });

		const renderBoxRow = (content: string): string => {
			const clamped = truncateToWidth(content, Math.max(1, inner));
			const filler = " ".repeat(Math.max(0, inner - visibleWidth(clamped)));
			return pad + safeStyle(this.tl, "│ ", { fg: "border" }) + clamped + filler + safeStyle(this.tl, " │", { fg: "border" });
		};

		fileLines[boxStart] = pad + truncateToWidth(border, w - Math.floor((w - boxWidth) / 2));
		for (let i = 0; i < lines.length; i++) {
			const row = boxStart + 1 + i;
			if (row < fileLines.length) fileLines[row] = renderBoxRow(lines[i]!);
		}
		const bottom = boxStart + lines.length + 1;
		if (bottom < fileLines.length) fileLines[bottom] = pad + truncateToWidth(border, w - Math.floor((w - boxWidth) / 2));
	}

	private renderHeader(width: number): string {
		const modeLabel = this.mode === "browse" ? "" : safeStyle(this.tl, ` ${this.mode.toUpperCase()} `, { fg: "text", bg: "accent", bold: true });
		const left =
			safeStyle(this.tl, " Review ", { fg: "accent", bold: true }) +
			safeStyle(this.tl, this.file, { fg: "muted" }) +
			modeLabel;
		return truncateToWidth(left, width, "", true);
	}

	private renderFooter(width: number): string {
		const hint =
			this.mode === "browse"
				? "↑↓/jk move · pgup/pgdn jump · c comment · d delete · y done · esc exit"
				: this.mode === "comment"
					? "type comment"
					: "y/n";
		const pos = `L ${this.cursor + 1}/${this.lines.length}`;
		const current = this.state.getComment(this.cursor + 1);
		const commentInfo =
			this.state.count > 0
				? ` · ${this.state.count} comment${this.state.count === 1 ? "" : "s"}` +
				  (current ? safeStyle(this.tl, ` · L${this.cursor + 1}: ${truncateToWidth(current, COMMENT_PREVIEW_WIDTH)}`, { fg: "dim" }) : "")
				: "";
		const keysText = safeStyle(this.tl, truncateToWidth(hint, Math.max(0, width - pos.length - commentPlainLength(commentInfo))), { fg: "dim" });
		const posText = safeStyle(this.tl, pos, { fg: "muted" });
		return truncateToWidth(keysText + commentInfo + " ".repeat(Math.max(1, width - visibleWidth(keysText) - commentPlainLength(commentInfo) - pos.length)) + posText, width);
	}
}

/** Visible length of styled footer commentary (ANSI-aware). */
function commentPlainLength(styled: string): number {
	return visibleWidth(styled);
}
