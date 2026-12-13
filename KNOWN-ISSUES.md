# KNOWN ISSUES — pi-doc-reviewer

## Status: PARKED (Manny, Dec 13 2026, ~18:45 PST) — evaluating omp.sh instead for now

## Smoke test report (Manny)
- UI rendered "wonky"
- CRASH when attempting to add a comment (pressing `c`)

## Captured crash evidence (~/.pi/agent/crashes.json, entry 2026-12-13T02:40:03Z = 18:40 PST)
```
kind: uncaught_exception
message: "Unknown theme color: accent"
stack: Error: Unknown theme color: accent
    at Proxy.tokenAnsi (.../pi-coding-agent/dist/bundle/chunks/chunk-OTL6MGLJ.js:128:19955)
    at Proxy.style (.../chunk-OTL6MGLJ.js:128:19593)
    at ReviewerComponent.renderHeader (.../workspaces/pi-doc-reviewer/src/reviewer-component.ts)
```

## Root cause (high confidence)
The implementation used theme token names from the **npm-installed 1.10.0 type declarations**
(`accent`, `muted`, `dim`, `success`, `error`, `warning`, `border`, `borderMuted`, `text` — see
/tmp/agent-docreviewer.BLOCKERS.md item 2), but the **runtime is pi 1.1.0** whose Theme does not
define `accent` (or possibly uses different names). `theme.style()` THROWS on unknown tokens
instead of falling back — so any styled line containing an invalid token crashes the render.
The "wonky" UI is consistent with partial renders / fallback paths before the first hard crash.

## Review gap that allowed it
Carlinhos' runtime-compat verification checked API METHOD existence (custom() signature,
Input.onSubmit/onEscape/setValue, AgentToolResult.content, theme.style presence, width utils)
but NOT the theme TOKEN VOCABULARY. Method-shaped checks passed while token names drifted.

## Fix path for the next slice (when un-parked)
1. Enumerate the runtime's valid theme tokens: inspect
   /opt/homebrew/Cellar/pi-coding-agent/1.1.0/.../dist/modes/interactive/theme/theme.d.ts
   (Theme type + colors keys) AND the docs example tokens (extensions.md uses fg:"success",
   bg:"toolSuccessBg").
2. Remap every `theme.style(...)` / token reference in src/reviewer-component.ts + src/highlighter.ts
   to runtime-valid tokens (or use `theme.colors[...]` concrete colors with appearance awareness).
3. Audit for OTHER 1.10.0-only assumptions beyond theme tokens (the BLOCKERS file lists what the
   agent verified against 1.10.0 types).
4. Add a guard: wrap style calls in a token validator (dev-time assert) so invalid tokens fail
   loudly in tests instead of crashing the TUI.
5. Re-run: npm test + load test + FULL Manny smoke test (esc routing, confirm stacking, narrow
   layouts remain unverified until then).

## What is verified despite the crash
- Factory registers cleanly (load test, print mode) — entry points/guards are sound
- Pure logic (highlighter mechanics, review state, payload) — 25/25 tests green
- Key handling matches spec (code-reviewed: up/down/j/k/pageUp/pageDown/c/d/y/escape)
- The crash is in RENDER styling only — state/logic layers are unaffected
