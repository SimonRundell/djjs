/**
 * js-worker.js
 * Web worker that hosts the JavaScript execution engine for Diet Jupyter JS.
 * Unlike the Pyodide-based Python engine, no runtime needs loading: the
 * worker's own JS engine *is* the kernel, so 'ready' fires immediately.
 *
 * Message protocol (worker <- main):
 *   { type: 'init' }                          - no-op, kept for parity with the Python worker
 *   { type: 'run',  id, code }                - execute one cell
 *   { type: 'input-response', reqId, value }  - reply to an input-request
 *
 * Message protocol (worker -> main):
 *   { type: 'ready' }                                   - engine ready
 *   { type: 'stream', id, name, text }                  - console output chunk
 *   { type: 'input-request', id, reqId, prompt }        - cell called input()
 *   { type: 'done', id, result, images, error }         - cell finished
 *
 * Licensed under CC BY-NC-SA 4.0.
 */

let currentRunId = null;
const pendingInputResolvers = new Map(); // reqId -> resolve

/**
 * Ask the main thread for a value, mirroring Python's input().
 * Exposed to cell code as the global function input().
 * @param {string} prompt Prompt text passed to input().
 * @returns {Promise<string>} resolves with the typed value.
 */
function requestInput(prompt) {
  return new Promise((resolve) => {
    const reqId = crypto.randomUUID();
    pendingInputResolvers.set(reqId, resolve);
    self.postMessage({ type: 'input-request', id: currentRunId, reqId, prompt: prompt || '' });
  });
}

const STATEMENT_KEYWORDS =
  /^(if|else|for|while|do|switch|try|catch|finally|function|class|var|let|const|return|throw|import|export|debugger|break|continue|async\s+function)\b/;

/**
 * Split top-level comma-separated declarators, respecting nested
 * brackets/braces/parens and skipping over string contents.
 * @param {string} text e.g. "a = 1, b = f(2, 3)"
 * @returns {string[]} trimmed declarator texts.
 */
function splitTopLevelCommas(text) {
  const parts = [];
  let depth = 0;
  let start = 0;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      const q = ch;
      let j = i + 1;
      while (j < n && text[j] !== q) {
        if (text[j] === '\\') j++;
        j++;
      }
      i = j + 1;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') { depth++; i++; continue; }
    if (ch === ')' || ch === ']' || ch === '}') { depth--; i++; continue; }
    if (ch === ',' && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
      i++;
      continue;
    }
    i++;
  }
  parts.push(text.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean);
}

/**
 * Rewrite a top-level `var|let|const` declaration so its bindings persist
 * on globalThis across cell runs (a fresh `let`/`const` scope would
 * otherwise be discarded when the cell finishes). Declarators using
 * destructuring patterns are left untouched, since they can't be rewritten
 * with a simple regex and won't survive to the next cell.
 * @param {string} rest Text following the `var`/`let`/`const` keyword.
 * @returns {string|null} rewritten statement text, or null to leave as-is.
 */
function rewriteDeclaration(rest) {
  const declarators = splitTopLevelCommas(rest.replace(/;\s*$/, ''));
  if (declarators.length === 0) return null;
  const stmts = [];
  for (const decl of declarators) {
    if (decl.startsWith('{') || decl.startsWith('[')) return null;
    const m = decl.match(/^([A-Za-z_$][\w$]*)\s*(=\s*([\s\S]*))?$/);
    if (!m) return null;
    const name = m[1];
    stmts.push(m[3] !== undefined ? `globalThis.${name} = (${m[3]})` : `globalThis.${name} = undefined`);
  }
  return stmts.join('; ');
}

/**
 * Find the end index of a template literal starting at `code[start]` (a
 * backtick), correctly skipping over nested `${ ... }` expressions
 * (including further nested template literals).
 * @param {string} code Full source text.
 * @param {number} start Index of the opening backtick.
 * @returns {number} index just past the closing backtick.
 */
function scanTemplate(code, start) {
  const n = code.length;
  let j = start + 1;
  while (j < n) {
    const c = code[j];
    if (c === '\\') { j += 2; continue; }
    if (c === '`') return j + 1;
    if (c === '$' && code[j + 1] === '{') {
      j += 2;
      let d = 1;
      while (j < n && d > 0) {
        const cc = code[j];
        if (cc === '{') { d++; j++; }
        else if (cc === '}') { d--; j++; }
        else if (cc === '"' || cc === "'") {
          const q = cc;
          let k = j + 1;
          while (k < n && code[k] !== q) {
            if (code[k] === '\\') k++;
            k++;
          }
          j = k + 1;
        } else if (cc === '`') {
          j = scanTemplate(code, j);
        } else {
          j++;
        }
      }
      continue;
    }
    j++;
  }
  return n;
}

/**
 * Find top-level (depth-0) statement boundaries, skipping over strings,
 * template literals and comments. Boundaries occur at depth-0 semicolons,
 * and also right after a depth-0 `}` that closes a block (function body,
 * if/for/while/try/class body) — otherwise a cell like
 * `function f(){...}\n\nf();` would be seen as a single chunk starting
 * with `function`, hiding the call's result. A closing brace is NOT
 * treated as a boundary when it's immediately followed by `else`,
 * `catch`, `finally` or `while`, so if/else, try/catch/finally and
 * do/while stay intact.
 * @param {string} code Cell source.
 * @returns {Array<{pos: number, type: 'semi'|'brace'}>} boundary list, in order.
 */
function findTopLevelBoundaries(code) {
  const n = code.length;
  const boundaries = [];
  let i = 0;
  let depth = 0;
  const stack = [];

  function isBlockContinuation(pos) {
    let j = pos;
    for (;;) {
      while (j < n && /\s/.test(code[j])) j++;
      if (code[j] === '/' && code[j + 1] === '/') {
        const end = code.indexOf('\n', j);
        j = end === -1 ? n : end;
      } else if (code[j] === '/' && code[j + 1] === '*') {
        const end = code.indexOf('*/', j + 2);
        j = end === -1 ? n : end + 2;
      } else break;
    }
    return /^(else|catch|finally|while)\b/.test(code.slice(j, j + 7));
  }

  while (i < n) {
    const ch = code[i];
    if (ch === '/' && code[i + 1] === '/') {
      const end = code.indexOf('\n', i);
      i = end === -1 ? n : end;
      continue;
    }
    if (ch === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const q = ch;
      let j = i + 1;
      while (j < n && code[j] !== q) {
        if (code[j] === '\\') j++;
        j++;
      }
      i = Math.min(j + 1, n);
      continue;
    }
    if (ch === '`') {
      i = scanTemplate(code, i);
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') { stack.push(ch); depth++; i++; continue; }
    if (ch === ')' || ch === ']' || ch === '}') {
      const opened = stack.pop();
      depth--;
      i++;
      if (depth === 0 && opened === '{' && !isBlockContinuation(i)) {
        boundaries.push({ pos: i, type: 'brace' });
      }
      continue;
    }
    if (ch === ';' && depth === 0) { boundaries.push({ pos: i, type: 'semi' }); i++; continue; }
    i++;
  }
  return boundaries;
}

/**
 * Transform cell source so that:
 *  - top-level `var`/`let`/`const` bindings persist across cells (assigned
 *    onto globalThis instead of a scope that's discarded when the cell ends)
 *  - top-level `function`/`class` declarations are also exposed on globalThis
 *  - if the final top-level statement is a bare expression, its value is
 *    captured for display (mirroring a REPL's auto-echoed result)
 * This is a lightweight, regex/scan-based rewrite (not a real parser) and
 * has known gaps: destructuring declarations don't persist, and statements
 * that rely on automatic semicolon insertion (other than after a block)
 * rather than an explicit `;` are only inspected as one combined chunk.
 * @param {string} code Cell source.
 * @returns {{ transformed: string, hasResult: boolean }}
 */
function transformCell(code) {
  const boundaries = findTopLevelBoundaries(code);
  const segments = [];
  let cursor = 0;
  for (const b of boundaries) {
    if (b.type === 'semi') {
      segments.push({ start: cursor, end: b.pos, semi: true });
      cursor = b.pos + 1;
    } else {
      segments.push({ start: cursor, end: b.pos, semi: false });
      cursor = b.pos;
    }
  }
  segments.push({ start: cursor, end: code.length, semi: false });

  let lastNonEmpty = -1;
  for (let i = segments.length - 1; i >= 0; i--) {
    if (code.slice(segments[i].start, segments[i].end).trim()) { lastNonEmpty = i; break; }
  }

  let out = '';
  let hasResult = false;
  for (let i = 0; i < segments.length; i++) {
    const { start, end, semi } = segments[i];
    const raw = code.slice(start, end);
    const trimmed = raw.trim();
    let piece = raw;

    if (trimmed) {
      const declMatch = trimmed.match(/^(var|let|const)\s+([\s\S]+)$/);
      const fnMatch = trimmed.match(/^(?:async\s+)?function\*?\s+([A-Za-z_$][\w$]*)/);
      const classMatch = trimmed.match(/^class\s+([A-Za-z_$][\w$]*)/);

      if (declMatch) {
        const rewritten = rewriteDeclaration(declMatch[2]);
        if (rewritten !== null) piece = raw.replace(trimmed, rewritten);
      } else if (fnMatch) {
        piece = raw + `\nglobalThis.${fnMatch[1]} = ${fnMatch[1]};`;
      } else if (classMatch) {
        piece = raw + `\nglobalThis.${classMatch[1]} = ${classMatch[1]};`;
      } else if (i === lastNonEmpty && !STATEMENT_KEYWORDS.test(trimmed) && !trimmed.startsWith('{')) {
        piece = raw.replace(trimmed, `globalThis.__dj_last = (${trimmed})`);
        hasResult = true;
      }
    }

    out += piece + (semi ? ';' : '');
  }

  return { transformed: out, hasResult };
}

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

/** One-time setup: expose input() as a global backed by the main thread. */
globalThis.input = requestInput;

self.postMessage({ type: 'ready' });

/**
 * Execute one cell of JavaScript and report console output and result.
 * @param {string} id   Cell id, echoed back so the UI can route output.
 * @param {string} code JavaScript source to run.
 */
async function run(id, code) {
  currentRunId = id;
  const send = (name, text) => self.postMessage({ type: 'stream', id, name, text });

  const realConsole = { log: console.log, info: console.info, warn: console.warn, error: console.error };
  const stringify = (args) =>
    args.map((a) => (typeof a === 'string' ? a : safeInspect(a))).join(' ');
  console.log = (...args) => send('stdout', stringify(args));
  console.info = (...args) => send('stdout', stringify(args));
  console.warn = (...args) => send('stderr', stringify(args));
  console.error = (...args) => send('stderr', stringify(args));

  let result = null;
  let error = null;
  const images = [];

  delete globalThis.__dj_last;
  try {
    const { transformed, hasResult } = transformCell(code);
    const runner = new AsyncFunction(transformed);
    await runner();
    if (hasResult && Object.prototype.hasOwnProperty.call(globalThis, '__dj_last')) {
      const value = globalThis.__dj_last;
      if (value !== undefined) result = typeof value === 'string' ? value : safeInspect(value);
    }
  } catch (err) {
    error = err && err.stack ? String(err.stack) : String(err && err.message || err);
  } finally {
    console.log = realConsole.log;
    console.info = realConsole.info;
    console.warn = realConsole.warn;
    console.error = realConsole.error;
  }

  self.postMessage({ type: 'done', id, result, images, error });
}

/** Best-effort stringification for console/result values that aren't plain strings. */
function safeInspect(value) {
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (typeof value === 'function') return value.toString();
  if (typeof value === 'bigint') return `${value}n`;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

self.onmessage = (event) => {
  const msg = event.data;
  if (msg.type === 'init') {
    // No runtime to load; ready was already announced.
  } else if (msg.type === 'run') {
    run(msg.id, msg.code);
  } else if (msg.type === 'input-response') {
    const resolve = pendingInputResolvers.get(msg.reqId);
    if (resolve) {
      pendingInputResolvers.delete(msg.reqId);
      resolve(msg.value);
    }
  }
};
