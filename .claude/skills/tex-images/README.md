# tex-images

Draws LaTeX math in Claude Code's replies as images, and asks the model to write formulas as LaTeX.

- Display math: `$$` or `\[` blocks on lines of their own.
- Inline math: `$...$` or `\(...\)` in paragraphs and list items, as one-row images. Formulas too tall for a row, and math in headings, tables and quotes, become Unicode text.

Needs `node` and a kitty-graphics terminal (Ghostty, kitty); inside tmux, `allow-passthrough` and `focus-events` on. `TEX_FG` sets the formula color (default `#ffffff`).

`renderer/dist/` is built from `renderer/src.mjs`: `cd renderer && npm ci && npm run build`.
