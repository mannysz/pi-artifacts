import { test } from "node:test";
import assert from "node:assert/strict";
import {
	MarkdownHighlighter,
	classifyLine,
	segmentInline,
	contentHash,
} from "../src/highlighter.ts";

/** StyleFn that wraps tokens in <token>text</token> markers so tests can assert them. */
const markerStyle = (text, tokens) => `<${tokens.join("+")}>${text}</${tokens.join("+")}>`;
const passthrough = (text) => text;

test("headings: level tokens + bold, size hint by level", () => {
	const hl = new MarkdownHighlighter();
	const lines = hl.highlightLines(["# One", "## Two", "###### Six"], 200, markerStyle);
	assert.match(lines[0], /<heading1\+bold>#+\s?/);
	assert.match(lines[1], /<heading2\+bold>/);
	assert.match(lines[2], /<heading6\+bold>/);
	assert.ok(!/<heading7/.test(lines.join("\n")));
});

test("classifyLine reports heading level tokens", () => {
	assert.deepEqual(classifyLine("### hi", false).tokens, ["heading3", "bold"]);
	assert.deepEqual(classifyLine("not a heading#5", false).tokens, []);
});

test("fenced code blocks: fence state tracked across lines", () => {
	const lines = ["intro", "```ts", "const x = 1", "```", "out"];
	const out = [];
	let inFence = false;
	for (const l of lines) {
		const c = classifyLine(l, inFence);
		inFence = c.inFence;
		out.push(c.tokens);
	}
	assert.deepEqual(out[0], []); // intro
	assert.deepEqual(out[1], ["fence"]); // opening fence
	assert.deepEqual(out[2], ["fence"], "code inside fence styled as fence/code");
	assert.deepEqual(out[3], ["fence"], "closing fence still a fence token");
	assert.deepEqual(out[4], [], "after closing fence, back to normal");
	assert.equal(inFence, false);
});

test("fence state survives highlightLines across the file", () => {
	const hl = new MarkdownHighlighter();
	const lines = hl.highlightLines(["```", "# not a heading", "```", "# real"], 200, markerStyle);
	assert.match(lines[0], /<fence>/);
	assert.ok(!lines[1].includes("heading1"), "inside fence: heading regex must not apply");
	assert.match(lines[1], /<fence>/);
	assert.match(lines[3], /<heading1/);
});

test("tilde fences also work", () => {
	const out = [];
	let inFence = false;
	for (const l of ["~~~", "code", "~~~", "text"]) {
		const c = classifyLine(l, inFence);
		inFence = c.inFence;
		out.push(c.tokens);
	}
	assert.deepEqual(out, [["fence"], ["fence"], ["fence"], []]);
});

test("lists: marker tokenized, content inline-styled", () => {
	const lines = new MarkdownHighlighter().highlightLines(["- item **bold**", "1. one"], 200, markerStyle);
	assert.match(lines[0], /<list>-\s?<\/list>/);
	assert.match(lines[0], /<bold>bold<\/bold>/);
	assert.match(lines[1], /<list>1\.\s*<\/list>/);
});

test("links: text styled, url muted", () => {
	const segs = segmentInline("see [pi docs](https://example.com/x) ok");
	const linkText = segs.find((s) => s.tokens.includes("linkText"));
	const linkUrl = segs.filter((s) => s.tokens.includes("linkUrl")).map((s) => s.text).join("");
	assert.equal(linkText.text, "pi docs");
	assert.equal(linkUrl, "[](https://example.com/x)");
	const lines = new MarkdownHighlighter().highlightLines(["[a](b)"], 200, markerStyle);
	assert.match(lines[0], /<linkText>a<\/linkText>/);
	assert.match(lines[0], /<linkUrl>/);
});

test("blockquotes and horizontal rules", () => {
	const hl = new MarkdownHighlighter();
	const lines = hl.highlightLines(["> quoted **text**", "---", "***"], 200, markerStyle);
	assert.match(lines[0], /<blockquote>/);
	assert.match(lines[0], /<bold>text<\/bold>/);
	assert.match(lines[1], /<hr>---<\/hr>/);
	assert.match(lines[2], /<hr>/);
});

test("tables: pipe rows muted/table token", () => {
	const lines = new MarkdownHighlighter().highlightLines(["| a | b |", "|---|---|"], 200, markerStyle);
	assert.match(lines[0], /<table>/);
	// separator row is also a table-ish row; must at least not crash and fit width
	assert.equal(lines[1].length > 0, true);
});

test("inline bold, italic, code", () => {
	const segs = segmentInline("a **b** _c_ `d` e");
	const byToken = (t) => segs.filter((s) => s.tokens.includes(t)).map((s) => s.text);
	assert.deepEqual(byToken("bold"), ["b"]);
	assert.deepEqual(byToken("italic"), ["c"]);
	assert.deepEqual(byToken("code"), ["`d`"]);
});

test("long lines wrap with indent continuation; lineMap keeps logical index", () => {
	const hl = new MarkdownHighlighter();
	const long = "    " + "word ".repeat(40); // 4-space indent, very long
	const { lines, lineMap } = hl.result([long, "short"], 40, passthrough);
	assert.ok(lines.length > 2, "long line wrapped to multiple display lines");
	assert.equal(lineMap.length, lines.length);
	assert.equal(lineMap[0], 0);
	assert.ok(lineMap.slice(0, -1).every((i) => i === 0), "all wrapped lines map to logical line 0");
	assert.equal(lineMap[lineMap.length - 1], 1, "last display line is logical line 1");
	// continuation lines are indented (>= 4 spaces)
	for (let i = 1; i < lines.length - 1; i++) {
		assert.match(lines[i], /^ {4}/, `continuation line ${i} has indent continuation`);
	}
});

test("every display line fits the width (truncation safety)", () => {
	const hl = new MarkdownHighlighter();
	const wide = "x".repeat(500);
	const { lines } = hl.result([wide], 30, passthrough);
	for (const l of lines) assert.ok(l.length <= 30);
});

test("passthrough style returns raw text", () => {
	const hl = new MarkdownHighlighter();
	const lines = hl.highlightLines(["# hi **there**"], 40, passthrough);
	assert.equal(lines[0], "# hi **there**");
});

test("cache: same (content, width) returns identical object; invalidate clears it", () => {
	const hl = new MarkdownHighlighter();
	const lines = ["# a", "b"];
	const first = hl.result(lines, 40, passthrough);
	const second = hl.result(lines, 40, passthrough);
	assert.equal(first, second, "cache hit returns the same object");
	const otherWidth = hl.result(lines, 60, passthrough);
	assert.notEqual(first, otherWidth, "different width is a different cache entry");
	hl.invalidate();
	const after = hl.result(lines, 40, passthrough);
	assert.notEqual(first, after, "invalidate() forces recompute");
	assert.deepEqual(after.lines, first.lines);
});

test("contentHash is deterministic and content-sensitive", () => {
	assert.equal(contentHash(["a", "b"]), contentHash(["a", "b"]));
	assert.notEqual(contentHash(["a", "b"]), contentHash(["a", "c"]));
});

test("empty file highlights to a single empty display line", () => {
	const hl = new MarkdownHighlighter();
	const { lines, lineMap } = hl.result([""], 40, passthrough);
	assert.deepEqual(lines, [""]);
	assert.deepEqual(lineMap, [0]);
});