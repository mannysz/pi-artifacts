# pi-doc-reviewer

A line-by-line document reviewer for the [pi coding agent](https://github.com/badlogic/pi-mono) TUI.

Your agent drafts a document — a decision brief, a plan, a report — and you review
it like code: move a line cursor, attach comments to specific lines, send them
back. The agent receives a structured payload and acts on it precisely, instead
of parsing your freeform "looks good except line 21…".

```
 Artifacts │ ▸ Live (2)   Archived (1)
▸ ● UNREVIEWED · .pi/artifacts/launch/decision-brief.md · 71L · 2h ago
  ✓ clean      · .pi/artifacts/launch/draft-post.md · 34L · 1d ago
 ↑↓ move · Enter open · a archive · Tab views · esc close
```

## Why

Agents are increasingly the authors of the documents you approve: launch plans,
pricing memos, migration proposals. Chat scrolling is a bad review surface for
that — no stable line references, no per-line annotations, no machine-readable
result. This extension closes the loop:

1. The agent writes the document under `.pi/artifacts/<session-topic>/`
   (a bundled skill teaches it this convention).
2. You run `/artifacts`, pick the document, and review it full-screen in the TUI.
3. Comments flow back to the agent as `{file, comments: [{line, action, text}]}` —
   either in-band (blocking `request_review` tool call) or as a user message.
4. The document is auto-archived. If the agent edits it afterward, it revives
   as `● UNREVIEWED` automatically (sha256 content tracking).

The reviewer **never writes into the reviewed file** — comments are payload,
not edits. Review state lives in a global store, so reviewing never dirties
your repos.

## Install

```bash
pi install git:github.com/mannysz/pi-doc-reviewer@v0.5.1
```

Try it once without installing:

```bash
pi -e git:github.com/mannysz/pi-doc-reviewer
```

Requires pi ≥ 1.1.0. The package ships the extension plus the
`artifact-review` skill (shows up as `/skill:artifact-review`).

## Usage

### `/artifacts` — the picker

Opens inline at the bottom of the screen (same placement as pi's native
select), scanning `.pi/artifacts/` only — never the worktree — with two views
(`Tab` switches between them):

| View | Keys |
|---|---|
| **Live (N)** — active docs, flagged `● UNREVIEWED` or `✓ clean` | `↑↓`/`jk` move · `Enter` open for review · `a` archive in place · `esc` close |
| **Archived (N)** | `↑↓`/`jk` move · `r` restore · `p` purge all (internal y/n confirm — **permanently deletes the files**) · `esc` close |

`/artifacts <path>` reviews any file directly, bypassing the convention.

### Review mode

Full-screen markdown view with syntax highlighting and a line cursor:

| Key | Action |
|---|---|
| `↑` `↓` / `j` `k` | move line cursor |
| `PageUp` `PageDown` | jump half a viewport |
| `c` | comment on current line (dialog: **enter saves · esc discards**) |
| `d` | delete the current line's comment (internal y/n confirm) |
| `y` | send comments to the agent (internal y/n confirm) |
| `esc` | discard everything (internal y/n confirm) |

Commented lines carry a 💬 gutter marker; the footer shows the count and a
preview of the current line's comment.

### `request_review` tool (agent-facing)

Agents call `request_review {path, context?}`; the review UI opens in your TUI
and blocks until you're done, returning the comments as the tool result. This
is the in-band loop — the agent waits for your verdict before continuing.

### Lifecycle

```
Live (● UNREVIEWED / ✓ clean)
   │  review send (y → confirm)
   ▼
Auto-archived ──content unchanged──▶ stays archived
   │  file edited (hash changes)
   ▼
Revives to Live as ● UNREVIEWED → review → auto-archived → …
```

Archive/restore/purge are state operations — files never move on their own.

## Review state

`~/.pi/agent/doc-reviewer/state.json` — a global store keyed by absolute path
(sha256 content hash + timestamps + optional archive flag with its hash
baseline). Delete the file to reset all flags.

## Design constraints (hard-won)

Two rules keep this extension stable in the TUI; both are regression-tested:

- **No host dialogs while an overlay is up.** A focused full-screen overlay
  retains input ownership, so `ctx.ui.confirm/input/editor` dialogs render
  *beneath* it (invisible) while stealing input — the app appears frozen. All
  confirmations here are internal y/n key-states rendered as in-component boxes.
- **Never pass theme token strings to `theme.style()`.** Foreground-only tokens
  used as backgrounds throw `Unknown theme color` at runtime for any theme. All
  styling routes through `src/theme-style.ts`, which resolves concrete colors
  from `theme.colors` and cannot throw.

## Development

```bash
npm install        # devDeps PINNED to the runtime version (1.1.0), not npm latest
npm test           # 57 pure-logic tests (node --test; node strips the TS types)
npm run typecheck  # tsc --noEmit against pi 1.1.0 types
npm run verify     # both
```

The version pin matters: pi strips types without checking them (jiti), so the
`tsc` gate against the *installed* runtime is the only thing catching type
drift between pi releases. Peer dependencies stay `*` for distribution.

Load test before shipping any change:

```bash
pi --extension . -p "Reply with exactly OK" --no-session
```

TUI behavior itself can't be exercised headlessly — verify interactively.

## License

[MIT](LICENSE)
