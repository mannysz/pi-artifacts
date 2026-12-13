# Known Issues & Design Notes

## Status: v0.5.1 — no known functional issues

All features verified in real use: picker (Live/Archived views, archive/restore/
purge), full-screen review (cursor, comments, dialogs), auto-archive lifecycle
with hash-based revival, and both payload paths (`/artifacts` user message and
`request_review` tool result).

Headless testing cannot exercise the TUI itself. The shipped gates are
`npm run verify` (typecheck + 57 logic tests) and the load test
(`pi --extension . -p ... --no-session`); TUI behavior is verified
interactively.

## Design constraints (do not regress these)

These constraints were each learned from a real failure. They are encoded in
code comments and regression tests — keep them when modifying the UI.

### 1. Host dialogs deadlock under an open overlay

**Failure**: pressing esc in the reviewer froze the entire TUI.
**Cause**: `ctx.ui.confirm()` was called while the full-screen overlay had input
ownership. Per pi's TUI model, a focused overlay retains input ownership across
ordinary renders, so the host dialog rendered *beneath* the overlay (invisible)
while consuming input.
**Rule**: while an overlay is up, the component must never call
`ctx.ui.confirm/input/editor`. All confirmations are internal y/n key-state
machines rendered as in-component boxes (the doom-overlay pattern). Comment
editing uses an embedded `Input` child — a tested overlay pattern.

### 2. Theme token strings can throw at render time

**Failure**: crash `Unknown theme color: accent` on startup for any theme.
**Cause**: a foreground-only token (`accent`) was passed as a `bg` value; the
background palette (`bgAnsi`) carries background tokens only. Theme token
availability differs between fg/bg maps, and not every theme defines every
token.
**Rule**: all styling routes through `src/theme-style.ts` (`safeStyle` /
`buildStyleFn`), which resolves concrete colors from `theme.colors` with
fallbacks — it cannot throw. A regression mock reproduces the exact fg/bg
token asymmetry.

### 3. ANSI-aware width math, always

**Failure**: a divider column drifted per line.
**Cause**: `padEnd()` pads by string length, but styled lines carry ANSI escape
sequences, so visible width was always short.
**Rule**: measure with `visibleWidth()`/`truncateToWidth()` (pi-tui), never
`String.length`. This also matters for emoji: the 💬 gutter marker is padded
via `visibleWidth()` so commented and current-line markers align to the same
3 columns on any terminal.

### 4. Scan scope is `.pi/artifacts/` only

**Failure (early design)**: the picker listed every document in the worktree.
**Rule**: `scanArtifacts` walks only the `.pi/artifacts/` root (skipping dot
dirs); a missing root shows a guided empty state. The bundled skill teaches
agents to place review documents there and never elsewhere.

### 5. Pin devDependencies to the installed pi runtime

**Failure mode**: type drift between pi releases (e.g. `readonly string[]`
changes) passes silently because pi strips types without checking (jiti), then
breaks at runtime.
**Rule**: devDependencies pinned to the installed runtime version; the `tsc`
gate is the only drift detector. Peer dependencies stay `*` per pi packaging
docs so consumers get host-provided packages.

## Original failure reports (kept for the record)

- Crash on startup: `Unknown theme color: accent` in `renderHeader` (constraint 2).
- esc freeze: host confirm beneath the full-screen overlay (constraint 1).
- Worktree-wide scan listing unrelated documents (constraint 4).
- Divider drift from ANSI-unaware padding (constraint 3).
- Center-overlay picker placement was hard to read in practice; the picker now
  mounts inline in the editor slot — the same mount path as pi's native select.
