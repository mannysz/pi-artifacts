# pi-doc-reviewer

A line-by-line document reviewer for the pi TUI. Open any markdown file, move a
line cursor, attach comments, and send them back to the agent as a structured payload.

## Load it

Flag-only (no config changes):
```bash
pi --extension /Users/manny/repo/carlinhos/workspaces/pi-doc-reviewer
```
Permanent (every interactive session):
```bash
ln -s /Users/manny/repo/carlinhos/workspaces/pi-doc-reviewer ~/.pi/agent/extensions/pi-doc-reviewer
# remove: rm ~/.pi/agent/extensions/pi-doc-reviewer
```

## Usage

### `/artifacts` command
- `/artifacts` — scans the session cwd for markdown artifacts (excluding
  node_modules/.git/.memory/dist/build/etc.), lists them with review-state flags,
  and opens a picker:
  - `● UNREVIEWED` — never reviewed, or content changed since the last review
  - `✓ clean` — reviewed at the current content hash
- `/artifacts <path>` — reviews that file directly.
- On send (`y` + confirm), the payload returns as a user message (readable summary
  + fenced JSON), and the file is marked reviewed at its current hash.

### `request_review` tool (agent-facing)
The agent calls `request_review {path, context?}`; the review UI opens, and your
comments come back as the tool result: readable summary + `{file, comments:[{line, action, text}]}`.

## Keys (review mode)

| Key | Action |
|---|---|
| `↑` `↓` / `j` `k` | move line cursor |
| `PageUp` `PageDown` | jump half a viewport |
| `c` | comment on current line (box opens; prefilled if already commented) |
| `Enter` or `Esc` in box | save comment; `Esc` on empty new comment cancels; `Esc` on cleared existing comment deletes it |
| `d` | delete current line's comment (confirm dialog) |
| `y` | done — send comments to the agent (confirm dialog) |
| `Esc` in browse mode | discard everything and exit (confirm dialog) |

## Layout
Full-screen overlay (`ctx.ui.custom` with `overlay: true`, 100% × 100%, top-left,
margin 0). Comment panel: right column at ≥100 cols, bottom panel below. Long lines
wrap with indent continuation; long files window with an `L x/y` position indicator.

## Review state
`~/.pi/agent/doc-reviewer/state.json` — global store keyed by absolute path
(`{hash, lastReviewedAt, lastSentAt}`; sha256 of content). Reviewing never writes
into the reviewed repo. Reset flags: delete the file.

## Theme safety (hard rule)
Never pass theme token STRINGS to `theme.style()/fg()/bg()`. The pi 1.1.0 runtime
throws `Unknown theme color` when a token is missing from the theme instance's ansi
maps (and foreground tokens are never valid in `bg`). All styling goes through
`src/theme-style.ts` (`safeStyle`/`buildStyleFn`), which resolves concrete colors
via `theme.colors` with fallbacks. Regression-tested in `test/theme-style.test.mjs`
against a mock that reproduces the exact crash.

## Development
```bash
npm install        # devDeps PINNED to the runtime version (1.1.0) — see below
npm test           # 40 pure-logic tests (node --test, TS stripped by node)
npm run typecheck  # tsc --noEmit against pi 1.1.0 types
npm run verify     # both
```
**Version pinning**: devDependencies are pinned to `1.1.0` (the installed runtime),
NOT npm `latest`. Type drift between versions is real (e.g. `Component.render`
return type changed); jiti strips types without checking, so the `tsc` gate is the
only thing that catches these. Peer dependencies stay `*` for distribution.

## Gates before any change ships
1. `npm run typecheck` green
2. `npm test` green (extend tests; never weaken assertions)
3. Load test: `pi --extension <repo> -p "Reply with exactly OK" --no-session` → OK
4. TUI behavior is human-verified (headless cannot exercise the TUI)
