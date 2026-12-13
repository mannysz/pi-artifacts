---
name: artifact-review
description: Use when presenting documents (plans, summaries, reports, drafts) for the user to review line by line. Place review documents under .pi/artifacts/<session-topic>/ so the user's /artifacts picker lists them, then call request_review or tell the user to run /artifacts.
---

# Artifact Review

The user reviews documents in a full-screen TUI (pi-doc-reviewer extension):
line cursor (`↑↓`/`jk`), per-line comments (`c` → dialog: enter saves, esc discards),
`d` deletes a comment, `y` sends everything back as a structured payload.

## Providing a document for review

1. Create a folder for the review batch: `.pi/artifacts/<session-topic>/`
   — e.g. `.pi/artifacts/2026-12-13-report-engine/` or the current session id/topic.
2. Write the document(s) as markdown inside it. One focused document per file;
   the reviewer displays the file as-is, so keep it self-contained.
3. Offer the review:
   - **Preferred (in-band):** call the `request_review` tool with `{path, context}`.
     It blocks until the user finishes; the result contains their comments as
     `{file, comments:[{line, action, text}]}` — apply them or discuss.
   - **Or hand off:** tell the user "run `/artifacts` to review" — they pick your
     document from the list. Unreviewed files are flagged `● UNREVIEWED`;
     files whose content changed since their last review are flagged again
     automatically (sha256 state store), so edits re-surface for review.

## Conventions

- NEVER write review documents outside `.pi/artifacts/` — that is the only
  directory `/artifacts` scans (it never wanders the worktree).
- Keep filenames descriptive; the picker shows path · line count · mtime · flag.
- After addressing the user's comments, update the document and offer review
  again — the changed hash re-flags it as `● UNREVIEWED`.
- Lifecycle: review sends AUTO-ARCHIVE documents (they leave the user's active
  list); an archived document revives automatically when its content changes.
  The user can also archive (`a`), restore (`r`), and purge-all (`p`, permanent
  file deletion behind an internal confirmation) from the /artifacts picker's
  Live/Archived views (`Tab` switches). If a document you placed stops
  appearing, it was archived (manually or after review) — do NOT recreate it;
  editing it in place revives it, or ask the user.
- For a quick look at a single file without the picker convention, the user can
  always run `/artifacts <path>` directly.
