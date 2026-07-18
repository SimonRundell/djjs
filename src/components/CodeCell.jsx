/**
 * CodeCell.jsx
 * Editable JavaScript cell: CodeMirror editor, run button, execution
 * counter and rendered outputs. Shift+Enter runs the cell.
 * Licensed under CC BY-NC-SA 4.0.
 */

import CodeMirror from '@uiw/react-codemirror';
import { javascript } from '@codemirror/lang-javascript';
import { keymap } from '@codemirror/view';
import { Prec } from '@codemirror/state';
import OutputArea from './OutputArea';

const langExtensions = [javascript()];

/**
 * @param {Object} props
 * @param {import('../utils/notebook').AppCell} props.cell
 * @param {boolean} props.busy        True while this cell is executing.
 * @param {boolean} props.kernelReady True when the kernel can accept runs.
 * @param {(source: string) => void} props.onChange
 * @param {() => void} props.onRun
 * @param {{prompt: string, onSubmit: (value: string) => void}|null} [props.pendingInput]
 *   Set while this cell is blocked on an input() call awaiting a typed value.
 */
export default function CodeCell({ cell, busy, kernelReady, onChange, onRun, pendingInput }) {
  const extensions = [
    Prec.highest(
      keymap.of([
        {
          key: 'Shift-Enter',
          run: () => {
            onRun();
            return true;
          },
        },
      ])
    ),
    ...langExtensions,
  ];

  return (
    <div className="code-cell">
      <div className="code-cell-gutter">
        <button
          type="button"
          className="run-button"
          title="Run cell (Shift+Enter)"
          disabled={!kernelReady}
          onClick={onRun}
        >
          {busy ? '◐' : '▶'}
        </button>
        <span className="exec-count">
          {busy ? 'In [*]' : `In [${cell.execCount ?? ' '}]`}
        </span>
      </div>
      <div className="code-cell-body">
        <CodeMirror
          value={cell.source}
          extensions={extensions}
          onChange={onChange}
          basicSetup={{ lineNumbers: true, foldGutter: false }}
        />
        <OutputArea outputs={cell.outputs} pendingInput={pendingInput} />
      </div>
    </div>
  );
}
