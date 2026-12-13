# pi-doc-reviewer

A line-by-line document reviewer for the [pi](https://pi.dev) TUI — vim-like, but the cursor
moves **line by line only** (an arrow pointing at the current line). Write comments on lines,
edit or delete them, then send the whole review back to the agent.

## Usage

### Slash command

```
/review <path>
```

Opens the reviewer UI. When you press `y` and confirm, a readable markdown summary of your
comments plus a fenced `json` payload block is sent back to the agent as a user message.

### Agent tool

The extension also registers a `request_review` tool, so the agent can open a review itself:

- `path` (required): file to review
- `context` (optional): instructions shown to the reviewer in the summary

The tool blocks until the review finishes and returns the comments as its result
(`content` = human-readable summary; `details` = the payload object).

Outside interactive TUI mode (print/RPC/JSON), `/review` notifies an error and
`request_review` returns an `isError` result (`review UI unavailable in this mode`).

## Keys

### Browse mode

| Key | Action |
|---|---|
| `↑` / `k` | Move cursor up one line |
| `↓` / `j` | Move cursor down one line |
| `PageUp` / `PageDown` | Jump half a viewport |
| `c` | Comment on the current line (opens the input in the panel) |
| `d` | Delete the current line's comment (asks for confirmation) |
| `y` | Done — asks "Send N comment(s) back to the agent?" |
| `esc` | Asks "Discard all review changes and exit?" |

### Comment mode

| Key | Action |
|---|---|
| `Enter` | Save the comment (empty input behaves like `esc`) |
| `esc` | Save non-empty text; with empty text on an existing comment, deletes it; with empty text on a new comment, cancels without saving |
| (anything else) | Typed into the input; browse keys are inert |

Gutter: `▸` = current line, `●` = commented line (accent color). The footer shows the
position as `L 12/340`. The comment panel is a right-side column at width ≥ 100 and a
bottom panel when narrower; the current line's comment is highlighted there.

## Payload format

Both flows produce the same payload:

```json
{
  "file": "/abs/path/to/doc.md",
  "comments": [
    { "line": 3, "action": "add", "text": "typo here" },
    { "line": 9, "action": "edit", "text": "reword this" }
  ],
  "cancelled": false
}
```

- `line` is 1-based.
- `action` is `"add"` (comment first written on that line during this review) or `"edit"`
  (comment on that line was replaced during this review). There are no `"delete"` actions:
  comments attach to lines of the file under review, not to prior state — a removed comment
  simply disappears from the payload.
- Discarding produces `{ file, comments: [], cancelled: true }`.

## Markdown highlighting

Line-level highlighting via regex with a fence-state machine across lines: headings (`#`–`######`,
bold + accent as the size cue — terminals can't change font size), bold, italic, inline code,
fenced code blocks, lists, links (text accented/underlined, URL muted), blockquotes, horizontal
rules, and table rows (muted). Long lines wrap with indent continuation; the cursor stays on the
logical line. Width math uses pi-tui's `visibleWidth` / `truncateToWidth` / `wrapTextWithAnsi`.

## Design notes

- `src/review-state.ts` and `src/highlighter.ts` are pure (no TUI); the highlighter takes an
  injected `StyleFn` and caches renders per `(contentHash, width)` with explicit `invalidate()`.
- `src/reviewer-component.ts` implements pi-tui's `Component` contract and forwards `focused`
  to the embedded `Input` child (IME rule from tui.md). No timers, processes, or sockets —
  the factory only registers a command and a tool.
- File loading reads UTF-8 at review start; missing/unreadable files notify an error and open
  no component. Empty files are reviewable (cursor on line 1).

## How to load

```bash
# one-off
pi --extension /path/to/pi-doc-reviewer

# or install permanently
cp -r /path/to/pi-doc-reviewer ~/.pi/agent/extensions/pi-doc-reviewer
```

Pi loads the directory's `index.ts` through jiti — no build step. The host-provided packages
are declared in `peerDependencies` (`*` ranges) per pi's extension package rules.

## Tests

```bash
npm test   # node --test test/ — 25 tests, pure modules only
```