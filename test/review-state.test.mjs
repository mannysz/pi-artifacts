import { test } from "node:test";
import assert from "node:assert/strict";
import { ReviewState, buildSummaryText } from "../src/review-state.ts";

test("set/get comment", () => {
	const s = new ReviewState();
	assert.equal(s.getComment(3), undefined);
	s.setComment(3, "fix this", 100);
	assert.equal(s.getComment(3), "fix this");
	assert.equal(s.hasComment(3), true);
	assert.equal(s.count, 1);
});

test("set replaces and marks edit on second set", () => {
	const s = new ReviewState();
	s.setComment(2, "first", 1);
	let entry = s.getEntry(2);
	assert.equal(entry.edited, false);
	assert.equal(entry.updatedAt, 1);
	s.setComment(2, "second", 2);
	entry = s.getEntry(2);
	assert.equal(entry.text, "second");
	assert.equal(entry.edited, true);
	assert.equal(entry.updatedAt, 2);
	assert.equal(s.count, 1, "replace does not add a line");
});

test("delete removes comment", () => {
	const s = new ReviewState();
	s.setComment(1, "a", 1);
	s.setComment(2, "b", 1);
	assert.equal(s.deleteComment(1), true);
	assert.equal(s.deleteComment(1), false, "second delete is a no-op");
	assert.equal(s.getComment(1), undefined);
	assert.equal(s.count, 1);
});

test("sortedPayload: sorted by line, actions add/edit, cancelled flag", () => {
	const s = new ReviewState();
	s.setComment(10, "ten", 1);
	s.setComment(2, "two", 1);
	s.setComment(5, "five", 1);
	s.setComment(5, "five v2", 2); // edit
	const p = s.sortedPayload("doc.md");
	assert.equal(p.file, "doc.md");
	assert.equal(p.cancelled, false);
	assert.deepEqual(p.comments, [
		{ line: 2, action: "add", text: "two" },
		{ line: 5, action: "edit", text: "five v2" },
		{ line: 10, action: "add", text: "ten" },
	]);
	const cancelled = s.sortedPayload("doc.md", true);
	assert.equal(cancelled.cancelled, true);
});

test("deleted comment disappears from payload entirely", () => {
	const s = new ReviewState();
	s.setComment(1, "gone", 1);
	s.setComment(2, "stays", 1);
	s.deleteComment(1);
	const p = s.sortedPayload("f.md");
	assert.deepEqual(p.comments, [{ line: 2, action: "add", text: "stays" }]);
});

test("buildSummaryText: markdown list + fenced json block with exact payload", () => {
	const s = new ReviewState();
	s.setComment(4, "check wording", 1);
	const payload = s.sortedPayload("README.md");
	const text = buildSummaryText(payload);
	assert.match(text, /# Document review: README\.md/);
	assert.match(text, /1 comment:/);
	assert.match(text, /- \*\*L4\*\* \(add\): check wording/);
	// extract the fenced json block and deep-compare with the payload
	const m = text.match(/```json\n([\s\S]*?)\n```/);
	assert.ok(m, "fenced json block present");
	assert.deepEqual(JSON.parse(m[1]), payload);
});

test("buildSummaryText: context included when provided", () => {
	const s = new ReviewState();
	s.setComment(1, "x", 1);
	const text = buildSummaryText(s.sortedPayload("a.md"), "focus on the API section");
	assert.match(text, /Context from agent: focus on the API section/);
});

test("buildSummaryText: no comments and cancelled variants", () => {
	const s = new ReviewState();
	assert.match(buildSummaryText(s.sortedPayload("a.md")), /No comments were added/);
	assert.match(buildSummaryText(s.sortedPayload("a.md", true)), /cancelled/);
	// json block still carries the payload
	const m = buildSummaryText(s.sortedPayload("a.md", true)).match(/```json\n([\s\S]*?)\n```/);
	assert.deepEqual(JSON.parse(m[1]), { file: "a.md", comments: [], cancelled: true });
});

test("buildSummaryText: plural handling", () => {
	const s = new ReviewState();
	s.setComment(1, "x", 1);
	assert.match(buildSummaryText(s.sortedPayload("a.md")), /1 comment:/);
	s.setComment(2, "y", 1);
	assert.match(buildSummaryText(s.sortedPayload("a.md")), /2 comments:/);
});