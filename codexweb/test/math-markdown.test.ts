import { describe, expect, it } from 'vitest';
import { extractMath, renderLatexToMathML } from '../web/src/mathMarkdown.js';

describe('mathMarkdown', () => {
  it('extracts inline and display LaTeX without letting Markdown eat underscores', () => {
    const src = [
      '想象模型手里拿着一块固定大小的白板（状态矩阵 $\\mathbf{S}_t$，尺寸是 $d_k \\times d_v$，比如 `128 × 128`），',
      '拿到它的钥匙 $\\mathbf{k}_t$ 和内容 $\\mathbf{v}_t$，我们要把 $(\\mathbf{k}_t, \\mathbf{v}_t)$ 记到白板上：',
      '',
      '$$\\mathbf{S}_t = \\mathbf{S}_{t-1} + \\mathbf{k}_t \\mathbf{v}_t^\\top$$',
      '',
      '$$\\mathbf{S}_t = \\alpha_t \\mathbf{S}_{t-1} + \\mathbf{k}_t \\mathbf{v}_t^\\top \\quad (\\alpha_t \\in (0, 1))$$',
    ].join('\n');

    const res = extractMath(src, 'TEST');
    expect(res.segments).toHaveLength(7);
    expect(res.segments[0]).toEqual({ tex: '\\mathbf{S}_t', display: false });
    expect(res.segments[1]).toEqual({ tex: 'd_k \\times d_v', display: false });
    expect(res.segments[2]).toEqual({ tex: '\\mathbf{k}_t', display: false });
    expect(res.segments[3]).toEqual({ tex: '\\mathbf{v}_t', display: false });
    expect(res.segments[4]).toEqual({ tex: '(\\mathbf{k}_t, \\mathbf{v}_t)', display: false });
    expect(res.segments[5]).toEqual({ tex: '\\mathbf{S}_t = \\mathbf{S}_{t-1} + \\mathbf{k}_t \\mathbf{v}_t^\\top', display: true });
    expect(res.segments[6]).toEqual({
      tex: '\\mathbf{S}_t = \\alpha_t \\mathbf{S}_{t-1} + \\mathbf{k}_t \\mathbf{v}_t^\\top \\quad (\\alpha_t \\in (0, 1))',
      display: true,
    });
    // Placeholders contain no Markdown metacharacters like `_` or `*`.
    expect(res.text).toContain('CWMATHTESTX5Z');
    expect(res.text).not.toContain('\\mathbf{S}_t');
  });

  it('supports \\(...\\) and \\[...\\] delimiters', () => {
    const src = 'Inline \\(\\alpha + \\beta\\) and block:\n\\[\n\\frac{a}{b}\n\\]';
    const res = extractMath(src, 'N');
    expect(res.segments).toEqual([
      { tex: '\\alpha + \\beta', display: false },
      { tex: '\\frac{a}{b}', display: true },
    ]);
  });

  it('ignores fenced code blocks, inline code spans, escaped dollars, and currency', () => {
    const src = [
      'Price is $5 and $10, or $ 100, or \\$20 to \\$30.',
      'Shell inline: `$HOME/$USER` and ``$PATH + $1``.',
      '```bash',
      'echo $HOME $$ $\\mathbf{S}_t$',
      '```',
      'Real math: $O(N^2)$.',
    ].join('\n');
    const res = extractMath(src, 'C');
    expect(res.segments).toEqual([{ tex: 'O(N^2)', display: false }]);
    expect(res.text).toContain('echo $HOME $$ $\\mathbf{S}_t$');
    expect(res.text).toContain('`$HOME/$USER`');
  });

  it('renders CSP-safe native MathML with zero inline style attributes', () => {
    const formulas: Array<[string, boolean]> = [
      ['\\mathbf{S}_t', false],
      ['d_k \\times d_v', false],
      ['\\mathbf{S}_t = \\alpha_t \\mathbf{S}_{t-1} + \\mathbf{k}_t \\mathbf{v}_t^\\top \\quad (\\alpha_t \\in (0, 1))', true],
      ['\\frac{\\sum_{i=1}^n x_i}{\\sqrt{n}} = \\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}', true],
    ];
    for (const [tex, display] of formulas) {
      const html = renderLatexToMathML(tex, display);
      expect(html).toContain('<math');
      expect(html).not.toMatch(/\bstyle\s*=/);
      expect(html).not.toContain('<annotation');
      expect(html).not.toContain('\\mathbf');
    }
  });
});
