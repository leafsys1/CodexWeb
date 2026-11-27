export interface VisualizationReference {
  path: string;
  mode: 'inline' | 'wide';
  title: string | null;
}
export interface VisualizationPart {
  text: string;
  reference?: VisualizationReference;
}
const PREFIX = '\uE200visualize\uE202';
const SUFFIX = '\uE201';

/** Only standalone references outside Markdown code blocks are executable visualization references. */
export function splitInlineVisualizations(text: string): VisualizationPart[] {
  const parts: VisualizationPart[] = [];
  let buffer = '';
  let fence: { char: string; length: number } | null = null;
  for (const line of text.split(/(?<=\n)/)) {
    const trimmed = line.trim();
    const token = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line.trimEnd());
    if (token) {
      if (!fence) fence = { char: token[1]![0]!, length: token[1]!.length };
      else if (token[1]![0] === fence.char && token[1]!.length >= fence.length && !token[2]!.trim()) fence = null;
      buffer += line;
      continue;
    }
    if (fence || /^ {4}|^\t/.test(line)) { buffer += line; continue; }
    let reference: VisualizationReference | undefined;
    if (trimmed.startsWith(PREFIX) && trimmed.endsWith(SUFFIX)) {
      try {
        const parsed = JSON.parse(trimmed.slice(PREFIX.length, -SUFFIX.length)) as Record<string, unknown>;
        if (typeof parsed.path === 'string' && parsed.path.length <= 4096 && !/[\u0000-\u001f]/.test(parsed.path)) {
          reference = { path: parsed.path, mode: parsed.mode === 'wide' ? 'wide' : 'inline',
            title: typeof parsed.title === 'string' ? parsed.title.slice(0, 120) : null };
        }
      } catch { /* Incomplete or invalid directives remain ordinary text. */ }
    } else {
      const legacy = /^::codex-inline-vis\{file="([^"\r\n]+)"\}$/.exec(trimmed);
      if (legacy && legacy[1]!.length <= 4096 && !/[\u0000-\u001f]/.test(legacy[1]!)) reference = { path: legacy[1]!, mode: 'inline', title: null };
    }
    if (!reference) { buffer += line; continue; }
    if (buffer) { parts.push({ text: buffer }); buffer = ''; }
    parts.push({ text: '', reference });
  }
  if (buffer) parts.push({ text: buffer });
  return parts;
}
