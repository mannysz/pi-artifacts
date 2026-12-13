/**
 * Reviewer component: line-by-line document review surface for ctx.ui.custom().
 *
 * Browse mode: file lines with a 3-char gutter ("▸" current line, "●" commented
 * lines in accent), viewport windowing for long files, right-side comment panel
 * when the terminal is >= 100 cols wide (bottom panel when narrower).
 *
 * Comment mode ("c"): an embedded pi-tui Input in the panel area. Enter or esc
 * saves; esc with empty text on a new comment cancels; esc with cleared text on
 * an existing comment deletes it. Focus is forwarded to the Input child (IME).
 *
 * "y" finishes (confirm → payload), "d" deletes the current line's comment
 * (confirm), esc in browse mode asks before discarding everything.
 */

import { Input, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Component, Focusable, TUI } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { MarkdownHighlighter } from "./highlighter.ts";
import type { StyleFn } from "./highlighter.ts";
import { ReviewState, type ReviewPayload } from "./review-state.ts";

export type ReviewOutcome = ReviewPayload;
export type ConfirmFn = (title: string, message: string) => Promise<boolean>;

const GUTTER_WIDTH = 3; // " ▸ " / " ● " / "   "
const PANEL_BREAKPOINT = 100; // side panel at >= 100 cols, bottom panel below
const MIN_SIDE_PANEL = 28;
const MAX_SIDE_PANEL = 40;
const DEFAULT_TERM_HEIGHT = 24;
const MAX_BOTTOM_PANEL_BODY = 6;

export class ReviewerComponent implements Component, Focusable {
	private tui: TUI;
	private theme: Theme;
	private file: string;
	private lines: string[];
	private state: ReviewState;
	private confirm: ConfirmFn;
	private done: (result: ReviewOutcome) => void;
	private _focused = false;
	private mode: "browse" | "comment" = "browse";
	private cursor = 0; // 0-based logical line index
	private viewHeight = 16; // file display rows from the last render (for PageUp/Down)
	private busy = false; // true while a confirm dialog is open
	private doneCalled = false;
	private scrollStart: number | undefined;
	private input = new Input({ placeholder: "your comment…" });
	private highlighter = new MarkdownHighlighter();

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
		confirm: ConfirmFn,
		done: (result: ReviewOutcome) => void,
	) {
		this.tui = tui;
		this.theme = theme;
		this.file = file;
		this.lines = lines;
		this.state = state;
		this.confirm = confirm;
		this.done = done;
		if (this.lines.length === 0) this.lines = [""];
		this.input.onSubmit = () => this.submitComment();
		this.input.onEscape = () => this.escapeComment();
	}

	// ------------------------------------------------------------------ input

	handleInput(data: string): void {
		if (this.busy || this.doneCalled) return;
		if (this.mode === "comment") {
			// Browse keys are inert while commenting; the Input child owns everything.
			this.input.handleInput(data);
			this.tui.requestRender();
			return;
		}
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
			void this.deleteCurrentComment();
		} else if (data === "y") {
			void this.finishReview();
		} else if (matchesKey(data, "escape")) {
			void this.discardReview();
		}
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

	private exitCommentMode(): void {
		this.mode = "browse";
		this.input.focused = false;
		this.tui.requestRender();
	}

	/** Enter: save non-empty text; empty behaves like esc. */
	private submitComment(): void {
		const text = this.input.getValue();
		if (text.trim() === "") {
			this.escapeComment();
			return;
		}
		this.state.setComment(this.cursor + 1, text);
		this.exitCommentMode();
	}

	/** Esc: save non-empty text; empty on an existing comment deletes it; empty on a new one cancels. */
	private escapeComment(): void {
		const text = this.input.getValue();
		const line = this.cursor + 1;
		if (text.trim() === "") {
			if (this.state.hasComment(line)) this.state.deleteComment(line);
			this.exitCommentMode();
			return;
		}
		this.state.setComment(line, text);
		this.exitCommentMode();
	}

	// --------------------------------------------------------------- actions

	private async deleteCurrentComment(): Promise<void> {
		const line = this.cursor + 1;
		if (!this.state.hasComment(line)) return;
		this.busy = true;
		let ok = false;
		try {
			ok = await this.confirm("Delete comment?", `Delete the comment on line ${line}?`);
		} finally {
			this.busy = false;
		}
		if (ok) this.state.deleteComment(line);
		this.tui.requestRender();
	}

	private async finishReview(): Promise<void> {
		const count = this.state.count;
		this.busy = true;
		let ok = false;
		try {
			ok = await this.confirm("Done reviewing?", `Send ${count} comment${count === 1 ? "" : "s"} back to the agent?`);
		} finally {
			this.busy = false;
		}
		if (!ok) {
			this.tui.requestRender();
			return;
		}
		this.doneCalled = true;
		this.done(this.state.sortedPayload(this.file));
	}

	private async discardReview(): Promise<void> {
		this.busy = true;
		let ok = false;
		try {
			ok = await this.confirm("Discard review?", "Discard all review changes and exit?");
		} finally {
			this.busy = false;
		}
		if (!ok) {
			this.tui.requestRender();
			return;
		}
		this.doneCalled = true;
		this.done({ file: this.file, comments: [], cancelled: true });
	}

	// ---------------------------------------------------------------- render

	invalidate(): void {
		this.highlighter.invalidate();
	}

	dispose(): void {
		// No session-scoped resources; nothing to release.
	}

	private terminalHeight(): number {
		const rows = this.tui?.terminal?.rows;
		return typeof rows === "number" && rows > 0 ? rows : DEFAULT_TERM_HEIGHT;
	}

	private styleFn: StyleFn = (text, tokens) => {
		const t = this.theme;
		let out = text;
		for (const token of tokens) {
			switch (token) {
				case "heading1":
				case "heading2":
					// Terminals cannot change font size; h1/h2 get bold+accent as the size cue.
					out = t.style(out, { fg: "accent", bold: true });
					break;
				case "heading3":
				case "heading4":
				case "heading5":
				case "heading6":
					out = t.style(out, { fg: "accent", dim: true });
					break;
				case "bold":
					out = t.style(out, { bold: true });
					break;
				case "italic":
					out = t.style(out, { italic: true });
					break;
				case "code":
				case "fence":
					out = t.style(out, { fg: "success" });
					break;
				case "list":
					out = t.fg("accent", out);
					break;
				case "linkText":
					out = t.style(out, { fg: "accent", underline: true });
					break;
				case "linkUrl":
					out = t.fg("muted", out);
					break;
				case "blockquote":
					out = t.style(out, { fg: "muted", italic: true });
					break;
				case "hr":
					out = t.fg("borderMuted", out);
					break;
				case "table":
					out = t.fg("muted", out);
					break;
			}
		}
		return out;
	};

	render(width: number): readonly string[] {
		const t = this.theme;
		const w = Math.max(20, width);
		const sidePanel = w >= PANEL_BREAKPOINT;
		const panelWidth = sidePanel
			? Math.min(MAX_SIDE_PANEL, Math.max(MIN_SIDE_PANEL, Math.floor(w * 0.35)))
			: 0;
		const fileAreaWidth = sidePanel ? w - panelWidth - 1 : w; // -1: divider column
		const gutteredWidth = Math.max(8, fileAreaWidth - GUTTER_WIDTH);

		const highlighted = this.highlighter.result(this.lines, gutteredWidth, this.styleFn);
		const displayCount = highlighted.lines.length;

		// Budget: terminal rows minus a small margin (the component lives in the editor slot).
		const totalRows = Math.max(6, this.terminalHeight() - 4);
		const bodyRows = Math.max(3, totalRows - 2); // minus header + footer

		const commenting = this.mode === "comment";
		const inputRows = commenting ? 2 : 0; // prompt row + input row

		// Panel content first, so the narrow layout can size the file area around it.
		let panelInnerWidth: number;
		let panelLines: string[];
		if (sidePanel) {
			panelInnerWidth = panelWidth - 2;
			const entries = this.panelEntries(panelInnerWidth);
			let body = entries.lines;
			if (commenting) {
				// Keep room for the title + prompt + input row so the input stays visible.
				const keep = Math.max(0, bodyRows - 1 - inputRows);
				if (body.length > keep) body = body.slice(0, keep);
			}
			panelLines = [this.panelTitle(), ...body];
			if (commenting) panelLines.push(this.panelInputPrompt(panelInnerWidth), ...this.renderInputRow(panelInnerWidth));
			while (panelLines.length < bodyRows) panelLines.push("");
			if (panelLines.length > bodyRows) panelLines.length = bodyRows;
		} else {
			panelInnerWidth = Math.max(10, w - 4);
			const entries = this.panelEntries(panelInnerWidth);
			const rowCount = Math.min(MAX_BOTTOM_PANEL_BODY, Math.max(1, entries.rowCount + inputRows));
			let body = entries.lines;
			if (commenting) {
				const keep = Math.max(0, rowCount - 1 - inputRows);
				if (body.length > keep) body = body.slice(0, keep);
			}
			panelLines = [this.panelTitle(), ...body];
			if (commenting) panelLines.push(this.panelInputPrompt(panelInnerWidth), ...this.renderInputRow(panelInnerWidth));
			if (panelLines.length > rowCount + 1) panelLines.length = rowCount + 1;
			while (panelLines.length < rowCount + 1) panelLines.push("");
		}
		const panelRows = panelLines.length;

		const fileRows = sidePanel ? bodyRows : Math.max(3, bodyRows - panelRows);
		this.viewHeight = fileRows;

		// Scroll window: keep the cursor's display line visible.
		let cursorDisplay = highlighted.lineMap.indexOf(this.cursor);
		if (cursorDisplay < 0) cursorDisplay = 0;
		let start = this.scrollStart ?? 0;
		if (cursorDisplay < start) start = cursorDisplay;
		if (cursorDisplay >= start + fileRows) start = cursorDisplay - fileRows + 1;
		start = Math.max(0, Math.min(start, Math.max(0, displayCount - fileRows)));
		this.scrollStart = start;

		// File lines with gutter.
		const fileLines: string[] = [];
		for (let row = 0; row < fileRows; row++) {
			const di = start + row;
			if (di >= displayCount) {
				fileLines.push("");
				continue;
			}
			const logical = highlighted.lineMap[di]!;
			const isCurrent = logical === this.cursor;
			const isCommented = this.state.hasComment(logical + 1);
			const marker = isCurrent ? "▸" : isCommented ? "●" : " ";
			const gutter = isCurrent || isCommented ? t.fg("accent", ` ${marker} `) : "   ";
			const body = truncateToWidth(highlighted.lines[di]!, Math.max(1, gutteredWidth));
			fileLines.push(truncateToWidth(gutter + body, fileAreaWidth));
		}

		// Assemble: header, body, footer.
		const out: string[] = [this.renderHeader(w, t)];
		if (sidePanel) {
			const divider = t.fg("border", "│");
			for (let row = 0; row < bodyRows; row++) {
				const left = (fileLines[row] ?? "").padEnd(fileAreaWidth);
				const right = (panelLines[row] ?? "").padEnd(panelWidth);
				out.push(truncateToWidth(left + divider + right, w));
			}
		} else {
			for (let row = 0; row < fileRows; row++) out.push(fileLines[row] ?? "");
			for (const line of panelLines) out.push(truncateToWidth(line, w));
		}
		out.push(this.renderFooter(w, t));
		return out;
	}

	private panelTitle(): string {
		const title = `Comments (${this.state.count})`;
		return this.theme.fg("accent", this.theme.style(title, { bold: true }));
	}

	private panelInputPrompt(innerWidth: number): string {
		return truncateToWidth(this.theme.fg("accent", `L${this.cursor + 1} › comment:`), innerWidth);
	}

	/** The embedded Input child's line(s), constrained to the panel width. */
	private renderInputRow(innerWidth: number): string[] {
		return this.input
			.render(Math.max(1, innerWidth))
			.slice(0, 1)
			.map((line) => truncateToWidth(line, Math.max(1, innerWidth)));
	}

	private renderHeader(width: number, t: Theme): string {
		const modeLabel =
			this.mode === "comment" ? t.style(" COMMENT ", { fg: "text", bg: "accent", bold: true }) : "";
		const left =
			t.fg("accent", t.style(" Review ", { bold: true })) + t.fg("muted", this.file) + modeLabel;
		return truncateToWidth(left, width, "", true);
	}

	private renderFooter(width: number, t: Theme): string {
		const keys =
			this.mode === "comment"
				? "enter/esc save"
				: "↑↓/jk move · pgup/pgdn jump · c comment · d delete · y done · esc exit";
		const pos = `L ${this.cursor + 1}/${this.lines.length}`;
		const posText = t.fg("muted", pos);
		const keysText = t.fg("dim", truncateToWidth(keys, Math.max(0, width - pos.length - 1)));
		const gap = Math.max(1, width - visibleWidth(keys) - pos.length);
		return truncateToWidth(keysText + " ".repeat(gap) + posText, width);
	}

	/** Wrapped comment-panel entry lines: "L<line>: <text>", current line highlighted. */
	private panelEntries(innerWidth: number): { lines: string[]; rowCount: number } {
		const t = this.theme;
		const lines: string[] = [];
		if (this.state.count === 0) {
			lines.push(t.fg("dim", "No comments yet. Press c."));
			return { lines, rowCount: lines.length };
		}
		for (const line of this.state.lines()) {
			const text = this.state.getComment(line)!;
			const isCurrent = line === this.cursor + 1;
			const plain = `L${line}: ${text}`;
			const chunks = wrapTextWithAnsi(plain, innerWidth);
			chunks.forEach((chunk, i) => {
				const prefix = i === 0 ? "" : "   ";
				const styled = isCurrent ? t.style(chunk, { fg: "accent", bold: true }) : chunk;
				lines.push(truncateToWidth(prefix + styled, innerWidth));
			});
		}
		return { lines, rowCount: lines.length };
	}
}