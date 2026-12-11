import katex from 'katex';

export interface MathSegment {
  tex: string;
  display: boolean;
}

export interface ExtractedMath {
  text: string;
  segments: MathSegment[];
  tokenPrefix: string;
}

const MATH_HINT = /\$|\\\(|\\\[/;

function isEscaped(src: string, idx: number): boolean {
  let backslashes = 0;
  for (let i = idx - 1; i >= 0 && src[i] === '\\'; i -= 1) backslashes += 1;
  return (backslashes & 1) === 1;
}

function findUnescaped(src: string, needle: string, from: number): number {
  let pos = from;
  while (pos < src.length) {
    const idx = src.indexOf(needle, pos);
    if (idx < 0) return -1;
    if (!isEscaped(src, idx)) return idx;
    pos = idx + 1;
  }
  return -1;
}

function findInlineDollarClose(src: string, from: number): number {
  let pos = from;
  while (pos < src.length) {
    const ch = src[pos]!;
    if (ch === '\n') return -1;
    if (ch === '\\') {
      pos += 2;
      continue;
    }
    if (ch === '$') {
      // Do not treat `$$` as an inline closer, and disallow whitespace immediately before closing `$`
      // or an ASCII digit immediately after (protects currency like `$5 and $10`).
      const prev = src[pos - 1] ?? '';
      const next = src[pos + 1] ?? '';
      if (next !== '$' && prev !== ' ' && prev !== '\t' && !(next >= '0' && next <= '9')) {
        return pos;
      }
      if (next === '$') return -1;
    }
    pos += 1;
  }
  return -1;
}

/**
 * Extracts LaTeX math (`$$...$$`, `$...$`, `\[...\]`, `\(...\)`) into alphanumeric
 * placeholder tokens BEFORE `marked.parse`, skipping fenced and inline code spans.
 * That prevents Markdown from eating `_` subscripts or `\\` line breaks inside math.
 */
export function extractMath(src: string, nonce = '0'): ExtractedMath {
  if (!MATH_HINT.test(src)) return { text: src, segments: [], tokenPrefix: '' };

  const tokenPrefix = `CWMATH${nonce}X`;
  const segments: MathSegment[] = [];
  const out: string[] = [];
  const len = src.length;
  let i = 0;
  let atLineStart = true;

  const pushMath = (tex: string, display: boolean) => {
    const idx = segments.length;
    segments.push({ tex: tex.trim(), display });
    out.push(`${tokenPrefix}${idx}Z`);
  };

  while (i < len) {
    // 1. Fenced code blocks at start of line (up to 3 leading spaces, ``` or ~~~).
    if (atLineStart) {
      let sp = i;
      while (sp < len && sp - i < 3 && src[sp] === ' ') sp += 1;
      const fc = src[sp];
      if (fc === '`' || fc === '~') {
        let fenceEnd = sp;
        while (fenceEnd < len && src[fenceEnd] === fc) fenceEnd += 1;
        const fenceLen = fenceEnd - sp;
        if (fenceLen >= 3) {
          const firstNl = src.indexOf('\n', fenceEnd);
          if (firstNl < 0) {
            out.push(src.slice(i));
            break;
          }
          // Find closing fence line
          let lineStart = firstNl + 1;
          let closeEnd = len;
          while (lineStart < len) {
            const nextNl = src.indexOf('\n', lineStart);
            const lineEnd = nextNl < 0 ? len : nextNl;
            const line = src.slice(lineStart, lineEnd);
            let k = 0;
            while (k < line.length && k < 3 && line[k] === ' ') k += 1;
            let f = k;
            while (f < line.length && line[f] === fc) f += 1;
            if (f - k >= fenceLen && line.slice(f).trim() === '') {
              closeEnd = nextNl < 0 ? len : nextNl + 1;
              break;
            }
            if (nextNl < 0) break;
            lineStart = nextNl + 1;
          }
          out.push(src.slice(i, closeEnd));
          i = closeEnd;
          atLineStart = true;
          continue;
        }
      }
    }

    const ch = src[i]!;

    // 2. Inline code spans (exact backtick count match).
    if (ch === '`') {
      let tickEnd = i;
      while (tickEnd < len && src[tickEnd] === '`') tickEnd += 1;
      const ticks = src.slice(i, tickEnd);
      const close = src.indexOf(ticks, tickEnd);
      if (close >= 0) {
        out.push(src.slice(i, close + ticks.length));
        i = close + ticks.length;
        atLineStart = false;
        continue;
      }
      out.push(ticks);
      i = tickEnd;
      atLineStart = false;
      continue;
    }

    // 3. Backslash escapes & LaTeX `\[...\]` / `\(...\)` delimiters.
    if (ch === '\\' && i + 1 < len) {
      const next = src[i + 1]!;
      if (next === '[') {
        const close = findUnescaped(src, '\\]', i + 2);
        if (close > i + 2) {
          const tex = src.slice(i + 2, close);
          if (tex.trim()) {
            pushMath(tex, true);
            i = close + 2;
            atLineStart = false;
            continue;
          }
        }
      } else if (next === '(') {
        const close = findUnescaped(src, '\\)', i + 2);
        if (close > i + 2) {
          const tex = src.slice(i + 2, close);
          if (tex.trim() && !tex.includes('\n\n')) {
            pushMath(tex, false);
            i = close + 2;
            atLineStart = false;
            continue;
          }
        }
      }
      // Preserve escaped characters like `\$` verbatim.
      out.push(ch, next);
      i += 2;
      atLineStart = next === '\n';
      continue;
    }

    // 4. Display math `$$...$$` and inline math `$...$`.
    if (ch === '$') {
      if (src[i + 1] === '$') {
        const close = findUnescaped(src, '$$', i + 2);
        if (close > i + 2) {
          const tex = src.slice(i + 2, close);
          if (tex.trim()) {
            pushMath(tex, true);
            i = close + 2;
            atLineStart = false;
            continue;
          }
        }
        out.push('$$');
        i += 2;
        atLineStart = false;
        continue;
      }
      const next = src[i + 1] ?? '';
      if (next && next !== ' ' && next !== '\t' && next !== '\n') {
        const close = findInlineDollarClose(src, i + 1);
        if (close > i + 1) {
          const tex = src.slice(i + 1, close);
          if (tex.trim()) {
            pushMath(tex, false);
            i = close + 1;
            atLineStart = false;
            continue;
          }
        }
      }
    }

    out.push(ch);
    atLineStart = ch === '\n';
    i += 1;
  }

  return { text: out.join(''), segments, tokenPrefix };
}

/**
 * Renders a LaTeX expression to CSP-safe native MathML (zero inline `style` attributes),
 * compatible with `Content-Security-Policy: style-src 'self'`.
 */
export function renderLatexToMathML(tex: string, display: boolean): string {
  try {
    const raw = katex.renderToString(tex, {
      displayMode: display,
      output: 'mathml',
      throwOnError: false,
      strict: false,
      trust: false,
    });
    // Strip KaTeX `<annotation>` / `<annotation-xml>` elements before DOMPurify so
    // `KEEP_CONTENT: true` never leaks raw TeX source next to the rendered MathML.
    return raw.replace(/<annotation(?:-xml)?\b[\s\S]*?<\/annotation(?:-xml)?>/gi, '');
  } catch {
    return '';
  }
}
