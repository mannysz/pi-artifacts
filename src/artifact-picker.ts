/**
 * ArtifactPickerComponent — inline picker (editor slot, bottom of screen, same
 * mount path as pi's native ui.select) for review artifacts with TWO VIEWS
 * (Live / Archived) and fully internal key handling.
 *
 * Keys (live view):    ↑↓/jk move · Enter open for review · a archive ·
 *                      Tab switch view · esc close
 * Keys (archived view):↑↓/jk move · r restore · p purge all (internal y/n
 *                      confirm) · Tab switch view · esc close
 *
 * NO host dialogs anywhere: the purge confirmation is an internal y/n state
 * rendered as an in-component box (doom pattern). Host dialogs under an open
 * overlay deadlock input — that froze the harness (KNOWN-ISSUES
 * v0.3.0 bug 2). All styling goes through safeStyle (concrete colors; token
 * strings to theme.style() can throw at runtime).
 *
 * Callbacks (onArchive/onRestore/onPurgeAll) own state-store persistence; the
 * component mirrors its lists after each successful callback so archiving feels
 * instant without leaving the picker.
 */

import { matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { Component, Focusable, TUI } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { safeStyle, asThemeLike, type ThemeLike } from "./theme-style.ts";
import { flagFor, formatOption, type ArtifactEntry, type ReviewStore } from "./artifact-index.ts";

export type PickerResult = { type: "review"; entry: ArtifactEntry } | null;

export interface PickerCallbacks {
	onArchive(entry: ArtifactEntry): Promise<void> | void;
	onRestore(entry: ArtifactEntry): Promise<void> | void;
	onPurgeAll(entries: ArtifactEntry[]): Promise<void> | void;
}

export interface PickerInitial {
	active: ArtifactEntry[];
	archived: ArtifactEntry[];
	store: ReviewStore;
}

const WINDOW_ROWS = 12;

export class ArtifactPickerComponent implements Component, Focusable {
	private tui: TUI;
	private tl: ThemeLike;
	private active: ArtifactEntry[];
	private archived: ArtifactEntry[];
	private store: ReviewStore;
	private cb: PickerCallbacks;
	private done: (result: PickerResult) => void;
	private view: "live" | "archived" = "live";
	private cursor = 0;
	private scrollStart = 0;
	private busy = false;
	private doneCalled = false;
	private confirmPurge = false;
	private status = "";
	private _focused = false;

	get focused(): boolean {
		return this._focused;
	}
	set focused(value: boolean) {
		this._focused = value;
	}

	constructor(
		tui: TUI,
		theme: Theme,
		initial: PickerInitial,
		cb: PickerCallbacks,
		done: (result: PickerResult) => void,
	) {
		this.tui = tui;
		this.tl = asThemeLike(theme);
		this.active = [...initial.active];
		this.archived = [...initial.archived];
		this.store = initial.store;
		this.cb = cb;
		this.done = done;
	}

	private list(): ArtifactEntry[] {
		return this.view === "live" ? this.active : this.archived;
	}

	// ------------------------------------------------------------------ input

	handleInput(data: string): void {
		if (this.doneCalled || this.busy) return;

		if (this.confirmPurge) {
			if (data === "y" || data === "Y" || matchesKey(data, "enter")) {
				void this.doPurge();
			} else if (data === "n" || data === "N" || matchesKey(data, "escape")) {
				this.confirmPurge = false;
				this.status = "Purge cancelled";
				this.tui.requestRender();
			}
			return;
		}

		if (matchesKey(data, "up") || data === "k") {
			this.move(-1);
		} else if (matchesKey(data, "down") || data === "j") {
			this.move(1);
		} else if (matchesKey(data, "tab")) {
			this.switchView();
		} else if (matchesKey(data, "escape")) {
			this.close(null);
		} else if (this.view === "live") {
			if (matchesKey(data, "enter")) {
				const entry = this.active[this.cursor];
				if (entry) this.close({ type: "review", entry });
			} else if (data === "a") {
				const entry = this.active[this.cursor];
				if (entry) void this.doArchive(entry);
			}
		} else {
			if (data === "r") {
				const entry = this.archived[this.cursor];
				if (entry) void this.doRestore(entry);
			} else if (data === "p" && this.archived.length > 0) {
				this.confirmPurge = true;
				this.tui.requestRender();
			}
		}
	}

	private move(delta: number): void {
		const len = this.list().length;
		if (len === 0) return;
		const next = Math.min(len - 1, Math.max(0, this.cursor + delta));
		if (next !== this.cursor) {
			this.cursor = next;
			this.tui.requestRender();
		}
	}

	private switchView(): void {
		this.view = this.view === "live" ? "archived" : "live";
		this.cursor = Math.min(this.cursor, Math.max(0, this.list().length - 1));
		this.scrollStart = 0;
		this.tui.requestRender();
	}

	private close(result: PickerResult): void {
		this.doneCalled = true;
		this.done(result);
	}

	private async doArchive(entry: ArtifactEntry): Promise<void> {
		this.busy = true;
		this.tui.requestRender();
		try {
			await this.cb.onArchive(entry);
			this.active = this.active.filter((e) => e.absPath !== entry.absPath);
			this.cursor = Math.min(this.cursor, Math.max(0, this.active.length - 1));
			this.status = `Archived ${entry.relPath}`;
		} catch (err) {
			this.status = `Archive failed: ${err instanceof Error ? err.message : String(err)}`;
		} finally {
			this.busy = false;
			this.tui.requestRender();
		}
	}

	private async doRestore(entry: ArtifactEntry): Promise<void> {
		this.busy = true;
		this.tui.requestRender();
		try {
			await this.cb.onRestore(entry);
			this.archived = this.archived.filter((e) => e.absPath !== entry.absPath);
			this.cursor = Math.min(this.cursor, Math.max(0, this.archived.length - 1));
			this.active.push(entry);
			this.status = `Restored ${entry.relPath}`;
		} catch (err) {
			this.status = `Restore failed: ${err instanceof Error ? err.message : String(err)}`;
		} finally {
			this.busy = false;
			this.tui.requestRender();
		}
	}

	private async doPurge(): Promise<void> {
		this.busy = true;
		this.confirmPurge = false;
		this.tui.requestRender();
		try {
			const victims = [...this.archived];
			await this.cb.onPurgeAll(victims);
			this.archived = [];
			this.cursor = 0;
			this.status = `Purged ${victims.length} archived artifact(s)`;
		} catch (err) {
			this.status = `Purge failed: ${err instanceof Error ? err.message : String(err)}`;
		} finally {
			this.busy = false;
			this.tui.requestRender();
		}
	}

	// ----------------------------------------------------------------- render

	invalidate(): void {}

	dispose(): void {}

	render(width: number): string[] {
		const w = Math.max(30, width);
		const out: string[] = [];

		// Header: title + view tabs.
		const liveTab = this.view === "live"
			? safeStyle(this.tl, ` Live (${this.active.length}) `, { fg: "accent", bold: true })
			: safeStyle(this.tl, ` Live (${this.active.length}) `, { fg: "dim" });
		const archTab = this.view === "archived"
			? safeStyle(this.tl, ` Archived (${this.archived.length}) `, { fg: "accent", bold: true })
			: safeStyle(this.tl, ` Archived (${this.archived.length}) `, { fg: "dim" });
		const header =
			safeStyle(this.tl, " Artifacts ", { fg: "text", bold: true }) +
			safeStyle(this.tl, "│", { fg: "border" }) +
			liveTab + archTab;
		out.push(truncateToWidth(header, w));

		// Body: windowed list rows (or empty-state message).
		const list = this.list();
		const body = this.renderRows(list, w);
		out.push(...body.lines);

		// Purge confirmation box overlays the body (internal — never a host dialog).
		if (this.confirmPurge) {
			this.overlayConfirm(out, w, this.archived.length);
		}

		// Footer: status + key hints + position.
		out.push(this.renderFooter(w, list.length));
		return out;
	}

	private renderRows(list: ArtifactEntry[], w: number): { lines: string[]; } {
		const lines: string[] = [];
		if (list.length === 0) {
			lines.push(truncateToWidth(
				safeStyle(this.tl, this.view === "live" ? "  No active artifacts." : "  Nothing archived.", { fg: "dim" }),
				w,
			));
			return { lines };
		}
		// Keep the cursor visible within the window.
		if (this.cursor < this.scrollStart) this.scrollStart = this.cursor;
		if (this.cursor >= this.scrollStart + WINDOW_ROWS) this.scrollStart = this.cursor - WINDOW_ROWS + 1;
		this.scrollStart = Math.max(0, Math.min(this.scrollStart, Math.max(0, list.length - WINDOW_ROWS)));

		for (let i = this.scrollStart; i < Math.min(list.length, this.scrollStart + WINDOW_ROWS); i++) {
			const entry = list[i]!;
			const isCurrent = i === this.cursor;
			const arrow = isCurrent ? safeStyle(this.tl, "▸ ", { fg: "accent" }) : "  ";
			let label: string;
			if (this.view === "live") {
				label = formatOption(entry, flagFor(entry, this.store));
			} else {
				const when = new Date(entry.mtimeMs);
				label = `${entry.relPath} · ${entry.lines}L · ${when.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
			}
			const row =
				arrow +
				safeStyle(this.tl, label, isCurrent ? { fg: "text", bold: true } : { fg: "muted" });
			lines.push(truncateToWidth(row, w));
		}
		return { lines };
	}

	private overlayConfirm(out: string[], w: number, count: number): void {
		const boxWidth = Math.min(72, Math.max(44, Math.floor(w * 0.7)));
		const inner = boxWidth - 4;
		const pad = " ".repeat(Math.max(0, Math.floor((w - boxWidth) / 2)));
		const border = pad + safeStyle(this.tl, "─".repeat(boxWidth), { fg: "border" });
		const row = (content: string): string => {
			const clamped = truncateToWidth(content, Math.max(1, inner));
			const filler = " ".repeat(Math.max(0, inner - visibleWidth(clamped)));
			return pad + safeStyle(this.tl, "│ ", { fg: "border" }) + clamped + filler + safeStyle(this.tl, " │", { fg: "border" });
		};
		const box = [
			border,
			row(safeStyle(this.tl, `Purge ALL archived (${count})?`, { bold: true })),
			row(safeStyle(this.tl, "This PERMANENTLY deletes the files.", { fg: "muted" })),
			row(safeStyle(this.tl, "y: purge · n/esc: cancel", { fg: "dim" })),
			border,
		];
		const start = Math.max(1, out.length - 2 - Math.floor(box.length / 2));
		for (let i = 0; i < box.length; i++) {
			const idx = start + i;
			if (idx >= 0 && idx < out.length) out[idx] = box[i]!;
			else if (idx >= out.length) out.push(box[i]!);
		}
	}

	private renderFooter(w: number, listLength: number): string {
		const hints = this.view === "live"
			? "↑↓ move · Enter open · a archive · Tab views · esc close"
			: "↑↓ move · r restore · p purge all · Tab views · esc close";
		const pos = listLength > 0 ? `${this.cursor + 1}/${listLength}` : "";
		const statusPart = this.status ? safeStyle(this.tl, ` ${this.status} `, { fg: "success" }) : "";
		const hintPart = safeStyle(this.tl, hints, { fg: "dim" });
		const posPart = pos ? safeStyle(this.tl, pos, { fg: "muted" }) : "";
		const gap = " ".repeat(Math.max(1, w - visibleWidth(statusPart) - visibleWidth(hintPart) - pos.length - 2));
		return truncateToWidth(statusPart + hintPart + gap + posPart, w);
	}
}
