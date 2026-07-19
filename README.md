# Diet Jupyter JS

A minimal, fully client-side runner for Jupyter notebooks, built for the
classroom. Students upload a `.ipynb` file, read the instructions, edit and
run JavaScript code cells, and download their modified copy. Nothing is
stored on a server; all code runs in a Web Worker using the browser's own
JavaScript engine — no external runtime to download.

This is a sibling project to [Diet Jupyter](../diet-jupyter), which runs the
same UI against a Python (Pyodide) kernel instead.

## Features

- Upload or drag-drop any nbformat 4 `.ipynb` file
- Markdown cells render as read-only instructions
- Code cells are editable (CodeMirror with JavaScript highlighting)
- Run a single cell (button or Shift+Enter) or Run All
- Top-level `var`/`let`/`const`/`function`/`class` declarations persist
  across cells, like a REPL
- `console.log`/`info`/`warn`/`error` are the only way a cell writes to
  the screen — no separate auto-echoed "last expression" output
- `await input('prompt')` pauses a cell and asks the student for a value
- Add, delete and reorder cells
- Restart kernel button recovers from infinite loops
- Download the current notebook state as a `.ipynb`
- Deploys as static files: no PHP, no database, no server-side compute

## Development

```
npm install
npm run dev
```

## Configuration

`public/.config.json`:

| Key              | Purpose                                        |
| ---------------- | ---------------------------------------------- |
| `appTitle`       | Name shown in the toolbar                      |
| `sampleNotebook` | Path (under public/) of the sample notebook    |

## Deployment

```
npm run build
```

Upload the contents of `dist/` to any static host. Everything needed to run
is bundled — no CDN or internet connection is required at runtime.

## Known limits

- Cell code is transformed with a lightweight, regex-based scanner rather
  than a real JavaScript parser (see `public/js-worker.js`). Destructuring
  declarations (`let {a, b} = obj`) don't persist to later cells, and
  statements relying on automatic semicolon insertion rather than an
  explicit `;` are only inspected as one combined chunk
- No plotting/image output equivalent to matplotlib figures
- Stopping a running cell means restarting the kernel (variables are lost)
- No server-side saving by design; students download their work each lesson
- Cell code runs with the same privileges as any other script in a Web
  Worker (it can `fetch()`, use timers, etc.) — there is no sandboxing
  beyond what the worker itself provides, so don't run untrusted notebooks

## Changelog

### 0.1.2

- Fixed a syntax error ("Unexpected token 'for'", or similar) thrown when a
  `//` comment sat directly above a top-level statement with no separating
  semicolon (e.g. a comment above a `for` loop). The cell transformer used to
  test for statement keywords without skipping leading comments, so the
  comment+statement pair was wrongly treated as a bare expression and wrapped
  in parentheses — which isn't valid for a `for`/`if`/`while`/etc. statement
- Removed the auto-echoed "last expression" result display. `console.log`
  (and `console.info`/`warn`/`error`) is now the only way a cell produces
  output on screen, matching how the rest of the app's teaching materials
  describe cell output

## License

Creative Commons BY-NC-SA 4.0 — see [LICENSE](LICENSE).
