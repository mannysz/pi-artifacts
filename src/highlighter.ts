/**
 * Pure markdown line-level highlighter. No TUI state: a StyleFn is injected
 * (theme.style in production, a passthrough in tests).
 *
 * Blocks handled: fenced code blocks (fence state tracked across lines),
 * headings (#..######), horizontal rules, blockquotes, lists (dash/star/plus/numbered),
 * tables (| rows), paragraphs. Inline tokens: bold, italic, inline code,
 * links [text](url).
 *
 * Long lines are WRAPPED with indent continuation; the cursor stays on the
 * logical line (lineMap maps every display line back to its logical index).
 * Width math uses pi-tui's visibleWidth/truncateToWidth/wrapTextWithAnsi —
 * never hand-rolled.
 */

import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

/** Injected styler: wraps `text` in the style(s) for `tokens`. */
export type StyleFn = (text: string, tokens: readonly string[]) => string;

export interface Segment {
	text: string;
	tokens: string[];
}

/** Highlight result: wrapped display lines plus a logical-line index per display line. */
export interface HighlightOutput {
	lines: string[];
	lineMap: number[];
}

const FENCE_RE = /^\s*(`{3,}|~{3,})/;
const HR_RE = /^\s{0,3}(-{3,}|\*{3,}|_{3,})\s*$/;
const HEADING_RE = /^(#{1,6})(\s+)(.*)$/;
const BLOCKQUOTE_RE = /^(\s*>+\s?)(.*)$/;
const LIST_RE = /^(\s*)([-*+]|\d+[.)])(\s+)(.*)$/;
const TABLE_RE = /^\s*\|.*\|\s*$/;

// Inline tokens, matched in priority order: code, link, bold, italic.
const INLINE_RE =
	/(`[^`]+`)|(\[[^\]]*\]\([^)]*\))|(\*\*[^*]+\*\*)|(__[^_]+__)|(\*[^*\s][^*]*\*)|(_[^_\s][^_]*_)/g;

/** Split a paragraph-ish line into styled segments (inline tokens). */
export function segmentInline(text: string): Segment[] {
	const segments: Segment[] = [];
	let last = 0;
	INLINE_RE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = INLINE_RE.exec(text)) !== null) {
		if (m.index > last) segments.push({ text: text.slice(last, m.index), tokens: [] });
		const raw = m[0];
		if (raw.startsWith("`")) segments.push({ text: raw, tokens: ["code"] });
		else if (raw.startsWith("[")) {
			const link = /\[([^\]]*)\]\(([^)]*)\)/.exec(raw);
			const linkText = link?.[1] ?? "";
			const url = link?.[2] ?? "";
			segments.push({ text: "[", tokens: ["linkUrl"] });
			segments.push({ text: linkText, tokens: ["linkText"] });
			segments.push({ text: "](", tokens: ["linkUrl"] });
			segments.push({ text: url, tokens: ["linkUrl"] });
			segments.push({ text: ")", tokens: ["linkUrl"] });
		} else if (raw.startsWith("**") || raw.startsWith("__")) {
			segments.push({ text: raw.slice(2, -2), tokens: ["bold"] });
		} else {
			segments.push({ text: raw.slice(1, -1), tokens: ["italic"] });
		}
		last = m.index + raw.length;
	}
	if (last < text.length) segments.push({ text: text.slice(last), tokens: [] });
	return segments;
}

/** Classify one logical line. `inFence` is updated across lines by the caller. */
export function classifyLine(
	line: string,
	inFence: boolean,
): { tokens: string[]; inFence: boolean } {
	const fence = FENCE_RE.exec(line);
	if (inFence) {
		// Inside a fence: a same-char closing fence of sufficient length ends it.
		if (fence && fence[1]!.length >= 3 && new RegExp(`^\\s*${fence[1]![0] === "`" ? "`" : "~"}{${fence[1]!.length},}\\s*$`).test(line)) {
			return { tokens: ["fence"], inFence: false };
		}
		return { tokens: ["fence"], inFence: true };
	}
	if (fence) return { tokens: ["fence"], inFence: true };
	if (HR_RE.test(line)) return { tokens: ["hr"], inFence: false };
	const heading = HEADING_RE.exec(line);
	if (heading) {
		const level = heading[1]!.length;
		return { tokens: [`heading${level}`, "bold"], inFence: false };
	}
	if (BLOCKQUOTE_RE.test(line)) return { tokens: ["blockquote"], inFence: false };
	if (TABLE_RE.test(line)) return { tokens: ["table"], inFence: false };
	if (LIST_RE.test(line)) return { tokens: ["list"], inFence: false };
	return { tokens: [], inFence: false };
}

function leadingSpacesWidth(line: string): number {
	const m = /^\s*/.exec(line);
	const ws = m ? m[0] : "";
	// Tabs count as 4 columns for indent continuation purposes.
	let w = 0;
	for (const ch of ws) w += ch === "\t" ? 4 : 1;
	return w;
}

function styleSegments(segments: Segment[], style: StyleFn): string {
	return segments.map((s) => (s.tokens.length === 0 ? s.text : style(s.text, s.tokens))).join("");
}

function renderLogicalLine(line: string, style: StyleFn, tokens: readonly string[]): string {
	if (tokens.includes("fence") || tokens.includes("hr") || tokens.includes("table")) {
		return style(line, tokens);
	}
	const headingToken = tokens.find((t) => t.startsWith("heading"));
	if (headingToken) {
		// Style the whole heading line (prefix + text) as one unit.
		return style(line, tokens);
	}
	if (tokens.includes("blockquote")) {
		const quote = BLOCKQUOTE_RE.exec(line)!;
		return style(quote[1]!, ["blockquote"]) + styleSegments(segmentInline(quote[2]!), style);
	}
	if (tokens.includes("list")) {
		const list = LIST_RE.exec(line)!;
		return list[1]! + style(list[2]! + list[3]!, ["list"]) + styleSegments(segmentInline(list[4]!), style);
	}
	return styleSegments(segmentInline(line), style);
}

/** Wrap a styled logical line, indenting continuation lines. */
function wrapStyled(styled: string, rawLine: string, width: number): string[] {
	if (visibleWidth(styled) <= width) return [styled];
	const indent = Math.min(leadingSpacesWidth(rawLine), Math.max(0, Math.floor(width / 4)));
	if (indent >= width) return [truncateToWidth(styled, width)];
	const chunks = wrapTextWithAnsi(styled, width - indent);
	return chunks.map((chunk, i) => (i === 0 ? chunk : " ".repeat(indent) + chunk));
}

/** Small deterministic string hash (djb2) for the content part of the cache key. */
export function contentHash(lines: readonly string[]): string {
	let h = 5381;
	const s = lines.join("\n");
	for (let i = 0; i < s.length; i++) {
		h = ((h << 5) + h + s.charCodeAt(i)) | 0;
	}
	return h.toString(36);
}

/**
 * Markdown highlighter with a render cache keyed by (contentHash, width).
 * Call invalidate() on theme changes or explicit content replacement.
 */
export class MarkdownHighlighter {
	private cache = new Map<string, HighlightOutput>();

	/** Highlight `lines`, wrapping to `width`. Spec signature; see result() for the line map. */
	highlightLines(lines: readonly string[], width: number, style: StyleFn): string[] {
		return this.result(lines, width, style).lines;
	}

	/** Like highlightLines but also returns lineMap[displayIndex] = logicalLineIndex. */
	result(lines: readonly string[], width: number, style: StyleFn): HighlightOutput {
		const key = `${contentHash(lines)}|${width}`;
		const cached = this.cache.get(key);
		if (cached) return cached;

		const outLines: string[] = [];
		const lineMap: number[] = [];
		let inFence = false;
		const w = Math.max(1, width);
		for (let i = 0; i < lines.length; i++) {
			const line = lines[i]!;
			// Classify with the fence state from previous lines, then update it.
			const classified = classifyLine(line, inFence);
			inFence = classified.inFence;
			const styled = line === "" ? "" : renderLogicalLine(line, style, classified.tokens);
			const wrapped = styled === "" ? [""] : wrapStyled(styled, line, w);
			for (const wl of wrapped) {
				outLines.push(visibleWidth(wl) > w ? truncateToWidth(wl, w) : wl);
				lineMap.push(i);
			}
		}
		const output: HighlightOutput = { lines: outLines, lineMap };
		this.cache.set(key, output);
		return output;
	}

	/** Clear the render cache. Required on theme change and content replacement. */
	invalidate(): void {
		this.cache.clear();
	}
}