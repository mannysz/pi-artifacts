# pi-doc-reviewer

A line-by-line document reviewer for the pi TUI. Open a markdown artifact, move
a line cursor, attach comments through dialog boxes, and send them back to the
agent as a structured payload.

## Load it

Already symlinked globally:
```
~/.pi/agent/extensions/pi-doc-reviewer → workspaces/pi-doc-reviewer
```
(`/reload` in an active session, or any new session. Remove: delete the symlink.)

## Usage

### `/artifacts` command
- `/artifacts` — opens the **picker inline at the bottom of the screen** (same
  editor-slot placement as pi's native select; not a floating overlay) over
  `.pi/artifacts/` only (never the worktree), with two views (`Tab` switches):
  - **Live (N)** — active docs with flags: `● UNREVIEWED` (never reviewed or
    changed since last review) / `✓ clean` (reviewed at current hash).
    Keys: `↑↓`/`jk` move · `Enter` open for review · `a` archive the
    highlighted doc in place · `esc` close.
  - **Archived (N)** — keys: `↑↓`/`jk` move · `r` restore · `p` purge all
    (internal y/n confirm — **permanently deletes the files**) · `esc` close.
    No host dialogs anywhere: confirmations are in-overlay (freeze lesson).
- `/artifacts <path>` — reviews that file directly (escape hatch).
- **Lifecycle (v0.5.0)**: review sends AUTO-ARCHIVE the document; an archived
  document revives to Live only when its content hash changes (agent edited
  it). Archive/restore/purge are state operations — files never move alone.
- On send, the payload returns as a user message (readable summary + fenced
  JSON).
- Empty `.pi/artifacts/` → guidance message pointing at the skill convention.

### Bundled skill: `artifact-review`
Teaches agents the convention (auto-discovered, no manifest needed):
place review documents in `.pi/artifacts/<session-topic>/`, then call
`request_review {path, context}` (in-band, blocks until done) or tell the user
to run `/artifacts`. Skills show up as `/skill:artifact-review` in the TUI.

### `request_review` tool (agent-facing)
The agent calls `request_review {path, context?}`; the review UI opens and your
comments come back as the tool result.

## Keys (review mode)

| Key | Action |
|---|---|
| `↑` `↓` / `j` `k` | move line cursor |
| `PageUp` `PageDown` | jump half a viewport |
| `c` | comment dialog on current line (prefilled if commented) — **enter: save · esc: discard** |
| `d` | delete current line's comment (internal y/n confirm) |
| `y` | send comments to the agent (internal y/n confirm) |
| `Esc` in browse mode | discard everything and exit (internal y/n confirm) |

Commented lines keep a `💬` gutter marker (width-padded via `visibleWidth()` so
columns align on any terminal); the footer shows the comment count
and a preview of the current line's comment.

## Layout & architecture rules

- **Full-width markdown view** — no side panel, no divider. The comment dialog
  renders as a bordered box centered over the file view, INSIDE the overlay.
- **Full-screen overlay**: `custom()` with `{overlay: true, overlayOptions:
  {width: "100%", maxHeight: "100%", anchor: "top-left", margin: 0}}` (the
  editor-slot hosting was the narrow-layout bug).
- **NO host dialogs while the overlay is up** (hard rule): a focused full-screen
  overlay retains input ownership, so `ctx.ui.confirm/input/editor` dialogs
  render BENEATH it (invisible) while stealing input → the harness appeared
  frozen (smoke-test bug #2). All confirmations are internal y/n key-states —
  the doom-overlay pattern. The component never calls ctx.ui dialogs.
- All styling goes through `src/theme-style.ts` (`safeStyle`/`buildStyleFn`) —
  concrete colors via `theme.colors`; token STRINGS to `theme.style()` can throw
  at runtime (the original crash). Regression-tested.

## Review state
`~/.pi/agent/doc-reviewer/state.json` — global store keyed by absolute path
(content sha256 + timestamps + optional `archivedAt`; archiving stamps the
current hash, and a differing hash revives the entry to Live). Reviewing never
writes into reviewed repos. Reset flags: delete the file.

## Development
```bash
npm install        # devDeps PINNED to the runtime version (1.1.0)
npm test           # 57 pure-logic tests (node --test, TS stripped by node)
npm run typecheck  # tsc --noEmit against pi 1.1.0 types
npm run verify     # both
```
**Version pinning**: devDependencies pinned to `1.1.0` (the installed runtime),
NOT npm `latest`. jiti strips types without checking, so the `tsc` gate is the
only thing catching version drift. Peer deps stay `*` for distribution.

## Gates before any change ships
1. `npm run typecheck` green
2. `npm test` green (extend tests; never weaken assertions)
3. Load test: `pi --extension . -p "Reply with exactly OK" --no-session` → OK
4. TUI behavior is human-verified (headless cannot exercise the TUI)
