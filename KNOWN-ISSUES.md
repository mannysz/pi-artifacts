# KNOWN ISSUES — pi-doc-reviewer

## Status: v0.3.0 — Manny's 3 smoke-test bugs FIXED, awaiting re-smoke-test

## RESOLVED IN v0.3.0 (Manny's smoke test, Dec 13 ~21:00)

### Bug 1: comment-panel divider `│` at variable positions
Root cause: ANSI-width bug — `padEnd(fileAreaWidth)` pads by STRING LENGTH, but
styled lines carry ANSI escapes, so visible width was always short and the divider
drifted per line. Fix: side panel and divider REMOVED entirely (Manny's redesign):
full-width markdown view; comments captured via an in-overlay dialog box; `●`
gutter markers + footer count/preview for visibility.

### Bug 2: pressing esc froze the entire harness
Root cause: host-dialog deadlock. `ctx.ui.confirm()` opened while the full-screen
overlay had input ownership (tui.md: "Focused overlays retain input ownership
across ordinary renders") → the dialog rendered BENEATH the overlay (invisible)
while consuming input → pi appeared frozen. Fix: component is now fully
self-contained (doom-overlay pattern) — ALL confirmations (delete/send/discard)
are internal y/n key-state machines rendered as in-overlay boxes; the component
never opens host dialogs. Comment editing uses the embedded Input child (a
tested overlay pattern — /overlay-streaming in overlay-qa-tests.ts).

### Bug 3: listed ALL documents in the worktree
Fix: scan root is now `.pi/artifacts/` ONLY (default `root` option in
scanArtifacts; missing root → guided empty-state message). Bundled skill
`skills/artifact-review/SKILL.md` (auto-discovered per packages.md — no manifest
needed) teaches agents the convention: place review docs in
`.pi/artifacts/<session-topic>/`, then request_review or hand off to /artifacts.
Changed hashes re-flag files as ● UNREVIEWED automatically.

### Comment-flow change (per Manny's redesign)
`c` opens a dialog box: **enter = save, esc = discard** (supersedes the original
"esc saves" spec — the new message explicitly asked for confirm-or-discard
options). Discarding mutates nothing (state only changes on save).

## RESOLVED EARLIER (v0.2.0 — see git history)
- Crash "Unknown theme color: accent": renderHeader used a FOREGROUND token in
  `bg` (bgAnsi carries ThemeBg tokens only) → threw for any theme. Fixed via
  theme-safe styling (concrete colors from theme.colors) + faithful regression mock.
- Narrow layout: editor-slot hosting → full-screen overlay options.
- Deps pinned to runtime 1.1.0 + tsc gate (caught `readonly string[]` drift).

## STILL UNVERIFIED (headless cannot test TUI — Manny's re-smoke-test)
- In-overlay comment dialog: rendering, Input focus/IME, enter/esc behavior
- Internal y/n confirm boxes (delete/send/discard) — the freeze repro path:
  press esc in browse mode → confirm box must appear OVER the file view
- Full-screen edges: right edge to screen edge, no bottom clipping
- `/artifacts` picker listing .pi/artifacts docs with flags
- Skill discovery: `/skill:artifact-review` visible; agent convention works
- Comment visibility: gutter ● markers + footer preview adequate?

## Original reports (kept for history)
- Dec 13 ~18:30: "UI was wonky, crashed when trying to add a comment" →
  crashes.json 2026-12-13T02:40:03Z "Unknown theme color: accent" (renderHeader)
- Dec 13 ~21:00: the 3 bugs above (divider position, esc freeze, worktree-wide scan)
