# KNOWN ISSUES — pi-doc-reviewer

## Status: FIX SLICE SHIPPED (Dec 13, by Carlinhos directly) — awaiting Manny's TUI re-smoke-test

## RESOLVED (this slice)

### 1. Crash on comment ("Unknown theme color: accent") — ROOT CAUSE CORRECTED
The original diagnosis (theme token vocabulary drift) was INCOMPLETE. The true root
cause, from the un-minified runtime `theme.js`:
- `style()` resolves STRING tokens through per-slot ansi maps: `fgAnsi` (foreground
  tokens, INCLUDING "accent") and `bgAnsi` (background tokens ONLY).
- The crash site `renderHeader` used `{ fg: "text", bg: "accent" }` — "accent" is a
  FOREGROUND token; `bgAnsi` never contains it → `tokenAnsi(bgAnsi, "accent")` threw
  for ANY theme, ANY terminal. The type system could have caught it (`ThemeStyle.bg`
  is `ThemeBg | Color`), but jiti strips types without checking and the repo had no
  `tsc` gate.
- Fix: ALL styling now routes through `src/theme-style.ts` (`safeStyle`/`buildStyleFn`),
  which resolves concrete colors via `theme.colors` (the getter guarantees concrete
  values for all tokens, with terminal-default/appearance fallbacks) — the concrete
  Color path in `style()` goes through `foregroundAnsi`/`backgroundAnsi` directly and
  cannot throw. Regression tests reproduce the exact crash against a faithful mock
  (`test/theme-style.test.mjs`, including the fg/bg map asymmetry).
- Structural prevention: devDeps PINNED to runtime 1.1.0 + `npm run typecheck`
  (tsc --noEmit) added as a gate. It immediately caught a second drift bug
  (`render(): readonly string[]` vs 1.1.0's mutable `string[]`).

### 2. Layout not full-screen (right edge short of the screen)
Root cause: non-overlay `ctx.ui.custom()` is hosted in the EDITOR SLOT (narrow area).
Fix: `custom()` now receives `{ overlay: true, overlayOptions: { width: "100%",
maxHeight: "100%", anchor: "top-left", margin: 0 } }` (all fields verified in the
runtime `tui.d.ts`). The component's row budget dropped the editor-slot margin
(`terminalHeight() - 4` → `terminalHeight()`); panel breakpoint now keys off the
overlay width.

### 3. `/review` renamed → `/artifacts` with list mode
No-arg invocation scans cwd markdown artifacts, flags them (`● UNREVIEWED` /
`✓ clean` via sha256 vs `~/.pi/agent/doc-reviewer/state.json`), and opens
`ctx.ui.select()`. `/artifacts <path>` reviews directly. Successful sends record
the reviewed hash (command + tool flows). State store is global — reviewing never
dirties repos. New pure module `src/artifact-index.ts` + 8 tests.

## STILL UNVERIFIED (headless cannot test TUI — Manny's smoke test)
- Full-screen rendering: right edge to the screen edge, no bottom clipping
  (row budget = terminalHeight(); if the overlay clips the last row, adjust)
- `esc` routing: does esc reach the component before pi's interrupt handling?
- Confirm-dialog stacking over the fullscreen overlay (y/d/esc dialogs)
- Comment flow end-to-end without crash (the original repro: press `c`, type, esc)
- Narrow-terminal layout (<100 cols → bottom panel) and short viewports
- `ctx.ui.select()` picker rendering for the artifact list
- IME cursor position in comment mode

## Original smoke-test report (kept for history)
Manny, Dec 13 ~18:30 PST: "UI was wonky, and when I tried to add a comment, it crashed."
Crash evidence: ~/.pi/agent/crashes.json entry 2026-12-13T02:40:03Z,
uncaught_exception "Unknown theme color: accent" at ReviewerComponent.renderHeader.
