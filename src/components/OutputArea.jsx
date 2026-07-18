/**
 * OutputArea.jsx
 * Renders the outputs of a code cell: streams, images, results, errors,
 * and (if the cell is mid-input()) an inline prompt to type a value.
 * Licensed under CC BY-NC-SA 4.0.
 */

import { useState } from 'react';

/**
 * Inline form shown while a cell is suspended on an input() call.
 * @param {{ prompt: string, onSubmit: (value: string) => void }} props
 */
function InputPrompt({ prompt, onSubmit }) {
  const [value, setValue] = useState('');
  return (
    <form
      className="input-prompt"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(value);
      }}
    >
      {prompt && <span className="input-prompt-label">{prompt}</span>}
      {/* eslint-disable-next-line jsx-a11y/no-autofocus -- cell just paused; typing should work immediately */}
      <input
        type="text"
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <button type="submit">Submit</button>
    </form>
  );
}

/**
 * @param {{
 *   outputs: Array<Object>,
 *   pendingInput?: {prompt: string, onSubmit: (value: string) => void}|null,
 * }} props Outputs in app shape (see notebook.js), plus an optional pending input() prompt.
 */
export default function OutputArea({ outputs, pendingInput }) {
  if ((!outputs || outputs.length === 0) && !pendingInput) return null;
  return (
    <div className="output-area">
      {(outputs || []).map((out, i) => {
        switch (out.kind) {
          case 'stream':
            return (
              <pre key={i} className={`output-stream output-${out.name}`}>
                {out.text}
              </pre>
            );
          case 'image':
            return (
              <img
                key={i}
                className="output-image"
                src={`data:image/png;base64,${out.b64}`}
                alt="Cell plot output"
              />
            );
          case 'result':
            return (
              <pre key={i} className="output-result">
                {out.text}
              </pre>
            );
          case 'error':
            return (
              <pre key={i} className="output-error">
                {out.text}
              </pre>
            );
          default:
            return null;
        }
      })}
      {pendingInput && (
        <InputPrompt prompt={pendingInput.prompt} onSubmit={pendingInput.onSubmit} />
      )}
    </div>
  );
}
