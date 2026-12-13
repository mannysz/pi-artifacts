/**
 * Theme-safety regression tests.
 *
 * The mock theme REPLICATES pi 1.1.0 runtime semantics (theme.js + crashes.json 2026-12-13):
 * - style() with a STRING token resolves against per-slot maps: fgAnsi (foreground tokens,
 *   INCLUDING "accent") and bgAnsi (background tokens ONLY — "accent" is NOT a ThemeBg
 *   token). A missing map entry throws "Unknown theme color: <token>".
 * - Concrete Color objects go through foregroundAnsi/backgroundAnsi directly: never throw.
 * - theme.colors provides concrete colors for all tokens (the safe path).
 * missingFg simulates a generated/system theme whose fgAnsi map omits entries.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { buildStyleFn, safeStyle, fgColor, asThemeLike, USED_FG_TOKENS } from "../src/theme-style.ts";

const ALL_FG_TOKENS = ["accent", "muted", "dim", "border", "borderMuted", "success", "text"];
const ALL_BG_TOKENS = ["selectedBg", "searchMatchBg", "userMessageBg", "customMessageBg", "toolPendingBg", "toolSuccessBg", "toolErrorBg"];

function makeMockTheme(missingFg = []) {
	const fgTokens = new Set(ALL_FG_TOKENS.filter((t) => !missingFg.includes(t)));
	const bgTokens = new Set(ALL_BG_TOKENS);
	const colors = {};
	for (const t of ALL_FG_TOKENS) {
		if (!missingFg.includes(t)) colors[t] = { r: 1, g: 2, b: 3, _token: t };
	}
	for (const t of ALL_BG_TOKENS) colors[t] = { r: 9, g: 9, b: 9, _token: t };
	return {
		colors,
		style(text, options) {
			if (typeof options.fg === "string" && !fgTokens.has(options.fg)) throw new Error(`Unknown theme color: ${options.fg}`);
			if (typeof options.bg === "string" && !bgTokens.has(options.bg)) throw new Error(`Unknown theme color: ${options.bg}`);
			const attrs = Object.entries(options).filter(([k]) => k !== "fg" && k !== "bg").map(([k]) => k).join(",");
			return attrs ? `«${text}|${attrs}»` : `«${text}»`;
		},
	};
}

const HIGHLIGHTER_TOKENS = [
	"heading1", "heading2", "heading3", "heading4", "heading5", "heading6",
	"bold", "italic", "code", "fence", "list", "linkText", "linkUrl",
	"blockquote", "hr", "table",
];

test("buildStyleFn never throws on ANY token, even with fgAnsi map entries missing", () => {
	// Simulates the crash condition: generated theme missing several fgAnsi map entries.
	const theme = makeMockTheme(["borderMuted", "dim", "success"]);
	const styleFn = buildStyleFn(theme);
	for (const token of HIGHLIGHTER_TOKENS) {
		assert.doesNotThrow(() => styleFn("some text", [token]), `token ${token} threw`);
		assert.ok(styleFn("some text", [token]).length > 0, `token ${token} produced no output`);
	}
	// Multi-token + unknown tokens are also safe.
	assert.doesNotThrow(() => styleFn("x", ["heading2", "bold", "totally-unknown"]));
});

test("THE EXACT CRASH: bg:'accent' throws at runtime — safeStyle's concrete-color path cannot", () => {
	const theme = makeMockTheme();
	// The old renderHeader did: t.style(" COMMENT ", { fg: "text", bg: "accent", bold: true }).
	// "accent" IS in fgAnsi, but bgAnsi carries only ThemeBg tokens → the runtime threw
	// "Unknown theme color: accent" (crashes.json 2026-12-13T02:40:03Z, renderHeader).
	assert.throws(
		() => theme.style(" COMMENT ", { fg: "text", bg: "accent", bold: true }),
		/Unknown theme color: accent/,
		"mock must reproduce the runtime failure",
	);
	// safeStyle resolves fg AND bg through theme.colors → concrete Colors → no map lookup.
	const out = safeStyle(theme, " COMMENT ", { fg: "text", bg: "accent", bold: true });
	assert.match(out, /COMMENT/);
	assert.match(out, /bold/);
});

test("safeStyle falls back to 'text' color when a token is missing, and drops fg when nothing resolves", () => {
	const theme = makeMockTheme(["borderMuted"]);
	const out = safeStyle(theme, "hr-line", { fg: "borderMuted" });
	assert.match(out, /hr-line/); // fell back to text color, still styled
	const emptyTheme = { colors: {}, style: (t) => t };
	const fallback = safeStyle(emptyTheme, "x", { fg: "accent" });
	assert.equal(fallback, "x"); // no colors at all → no styling, no throw
});

test("dim tokens get the dim attribute re-applied (concrete colors lose style() auto-dim)", () => {
	const theme = makeMockTheme();
	const out = safeStyle(theme, "footer", { fg: "dim" });
	assert.match(out, /dim/);
	const muted = safeStyle(theme, "pos", { fg: "muted" });
	assert.doesNotMatch(muted, /dim/); // muted is NOT force-dimmed
});

test("fgColor resolves concrete colors with fallback chain", () => {
	const theme = makeMockTheme(["muted"]);
	assert.equal(fgColor(theme, "accent")._token, "accent");
	assert.equal(fgColor(theme, "muted")._token, "text"); // missing → falls back to text
	assert.equal(fgColor({ colors: {} }, "accent"), undefined); // nothing at all → undefined
});

test("every USED_FG_TOKEN resolves on a complete theme", () => {
	const theme = makeMockTheme();
	for (const token of USED_FG_TOKENS) {
		assert.ok(fgColor(theme, token), `token ${token} unresolved`);
	}
});

test("asThemeLike passes real-shaped theme objects through", () => {
	const mock = makeMockTheme();
	const tl = asThemeLike(mock);
	assert.equal(typeof tl.style, "function");
	assert.equal(typeof tl.colors, "object");
});
