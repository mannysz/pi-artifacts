/**
 * Theme-safe styling helpers.
 *
 * Runtime lesson (pi 1.1.0, ~/.pi/agent/crashes.json 2026-12-13):
 * theme.style() with a STRING token goes through tokenAnsi() and THROWS
 * "Unknown theme color: <token>" when the token is missing from the theme
 * instance's ansi map. That can happen even for ThemeColor-union tokens
 * (system themes generated from terminal colors may omit map entries), and
 * foreground tokens used in `bg` (e.g. "accent") ALWAYS throw because bgAnsi
 * only carries ThemeBg tokens. style() with a concrete Color object goes
 * through foregroundAnsi()/backgroundAnsi() directly: no map lookup, cannot
 * throw. theme.colors returns concrete colors for ALL tokens (terminal-default
 * and appearance guesses included).
 *
 * RULE: never pass token strings to style()/fg()/bg(). Always resolve through
 * theme.colors[token] first (safeStyle does this, with fallbacks).
 */

/** Foreground tokens this extension uses (single source of truth for tests). */
export const USED_FG_TOKENS = [
	"accent", "muted", "dim", "border", "borderMuted", "success", "text",
] as const;
export type UsedFgToken = (typeof USED_FG_TOKENS)[number];

/** Tokens that render dimmed; concrete colors lose style()'s auto-dim, so re-add it. */
const DIM_TOKENS = new Set(["dim"]);

/** Structural view of Theme used here (mockable in tests without importing the host package at runtime). */
export interface ThemeLike {
	colors: Record<string, unknown>;
	style(text: string, options: Record<string, unknown>): string;
}

/** Cast the host Theme (or a test mock) to ThemeLike. */
export function asThemeLike(theme: unknown): ThemeLike {
	return theme as unknown as ThemeLike;
}

/** Concrete color for a token, falling back to "text", then undefined. Never throws. */
export function fgColor(theme: ThemeLike, token: string): unknown {
	const colors = theme?.colors;
	if (!colors || typeof colors !== "object") return undefined;
	const direct = (colors as Record<string, unknown>)[token];
	if (direct !== undefined && direct !== null) return direct;
	const fallback = (colors as Record<string, unknown>)["text"];
	return fallback ?? undefined;
}

export interface StyleOptions {
	fg?: string;
	bg?: string;
	bold?: boolean;
	dim?: boolean;
	italic?: boolean;
	underline?: boolean;
}

/**
 * style() that cannot throw on missing/invalid theme tokens: string tokens are
 * resolved to concrete colors via theme.colors (fg AND bg slots), with fallbacks.
 */
export function safeStyle(theme: ThemeLike, text: string, opts: StyleOptions = {}): string {
	const resolved: Record<string, unknown> = {};
	if (opts.bold) resolved.bold = true;
	if (opts.italic) resolved.italic = true;
	if (opts.underline) resolved.underline = true;
	if (opts.dim) resolved.dim = true;
	if (opts.fg !== undefined) {
		const color = fgColor(theme, opts.fg);
		if (color !== undefined) resolved.fg = color;
		if (DIM_TOKENS.has(opts.fg) && resolved.dim === undefined) resolved.dim = true;
	}
	if (opts.bg !== undefined) {
		const color = fgColor(theme, opts.bg);
		if (color !== undefined) resolved.bg = color;
	}
	return theme.style(text, resolved);
}

/**
 * Injected StyleFn for MarkdownHighlighter: maps highlighter token names to
 * theme-safe styling. All colors resolve through theme.colors (never strings).
 */
export function buildStyleFn(theme: ThemeLike) {
	return (text: string, tokens: readonly string[]): string => {
		let out = text;
		for (const token of tokens) {
			switch (token) {
				case "heading1":
				case "heading2":
					// Terminals cannot change font size; h1/h2 get bold+accent as the size cue.
					out = safeStyle(theme, out, { fg: "accent", bold: true });
					break;
				case "heading3":
				case "heading4":
				case "heading5":
				case "heading6":
					out = safeStyle(theme, out, { fg: "accent", dim: true });
					break;
				case "bold":
					out = theme.style(out, { bold: true });
					break;
				case "italic":
					out = theme.style(out, { italic: true });
					break;
				case "code":
				case "fence":
					out = safeStyle(theme, out, { fg: "success" });
					break;
				case "list":
					out = safeStyle(theme, out, { fg: "accent" });
					break;
				case "linkText":
					out = safeStyle(theme, out, { fg: "accent", underline: true });
					break;
				case "linkUrl":
					out = safeStyle(theme, out, { fg: "muted" });
					break;
				case "blockquote":
					out = safeStyle(theme, out, { fg: "muted", italic: true });
					break;
				case "hr":
					out = safeStyle(theme, out, { fg: "borderMuted" });
					break;
				case "table":
					out = safeStyle(theme, out, { fg: "muted" });
					break;
			}
		}
		return out;
	};
}
