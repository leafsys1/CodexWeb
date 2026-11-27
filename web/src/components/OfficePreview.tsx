import { useEffect, useState } from 'react';
import { unzipSync } from 'fflate';
import { useI18n } from '../i18n';
import { Spinner } from './ui';

type Block = { kind: 'paragraph' | 'heading'; text: string } | { kind: 'table'; rows: string[][] };
type Sheet = { name: string; rows: string[][] };
type Slide = { number: number; paragraphs: string[] };
type OfficeData =
  | { kind: 'word'; blocks: Block[] }
  | { kind: 'sheet'; sheets: Sheet[] }
  | { kind: 'slides'; slides: Slide[] };
const elements = (el: Document | Element, name: string) => Array.from(el.getElementsByTagNameNS('*', name));
const children = (el: Element, name: string) => Array.from(el.children).filter((x) => x.localName === name);
const txt = (el: Element) =>
  elements(el, 't')
    .map((e) => e.textContent ?? '')
    .join('');
const attr = (el: Element, name: string) => Array.from(el.attributes).find((a) => a.localName === name)?.value ?? '';
function xml(bytes: Uint8Array) {
  const s = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (/<!DOCTYPE/i.test(s)) throw Error('Unsupported XML declaration');
  const d = new DOMParser().parseFromString(s, 'application/xml');
  if (d.getElementsByTagName('parsererror').length) throw Error('Invalid XML');
  return d;
}
function parseOffice(bytes: Uint8Array, name: string): OfficeData {
  let expanded = 0,
    entries = 0;
  const archive = unzipSync(bytes, {
    filter: (f) => {
      if (++entries > 2000) throw Error('Archive limit');
      const wanted =
        /^(word\/document\.xml|xl\/(workbook\.xml|sharedStrings\.xml|_rels\/workbook\.xml\.rels|worksheets\/sheet\d+\.xml)|ppt\/slides\/slide\d+\.xml)$/.test(
          f.name,
        );
      if (!wanted) return false;
      if (f.originalSize > 4 * 1024 * 1024 || f.size > bytes.length || (expanded += f.originalSize) > 16 * 1024 * 1024)
        throw Error('Preview size limit');
      return true;
    },
  });
  const read = (path: string) => (archive[path] ? xml(archive[path]!) : null);
  if (/\.docx$/i.test(name)) {
    const d = read('word/document.xml');
    const body = d && elements(d, 'body')[0];
    if (!body) throw Error('Missing document');
    const blocks: Block[] = [];
    for (const e of Array.from(body.children).slice(0, 1500)) {
      if (e.localName === 'p') {
        const style = elements(e, 'pStyle')[0];
        const text = txt(e);
        if (text)
          blocks.push({
            kind: style && /^(heading|title|标题)/i.test(attr(style, 'val')) ? 'heading' : 'paragraph',
            text,
          });
      } else if (e.localName === 'tbl') {
        blocks.push({
          kind: 'table',
          rows: children(e, 'tr')
            .slice(0, 300)
            .map((r) =>
              children(r, 'tc')
                .slice(0, 100)
                .map((c) => children(c, 'p').map(txt).join('\n')),
            ),
        });
      }
    }
    return { kind: 'word', blocks };
  }
  if (/\.xlsx$/i.test(name)) {
    const workbook = read('xl/workbook.xml'),
      rels = read('xl/_rels/workbook.xml.rels'),
      shared = read('xl/sharedStrings.xml');
    const strings = shared ? elements(shared, 'si').slice(0, 100000).map(txt) : [];
    const relation = new Map(rels ? elements(rels, 'Relationship').map((r) => [attr(r, 'Id'), attr(r, 'Target')]) : []);
    const refs = workbook
      ? elements(workbook, 'sheet').map((s, i) => {
          const target = relation.get(attr(s, 'id'));
          const p = target?.startsWith('/xl/')
            ? target.slice(1)
            : target
              ? `xl/${target}`
              : `xl/worksheets/sheet${i + 1}.xml`;
          return { name: attr(s, 'name') || `Sheet ${i + 1}`, path: p };
        })
      : [];
    const sheets: Sheet[] = [];
    for (const ref of refs.slice(0, 30)) {
      if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(ref.path)) continue;
      const doc = read(ref.path);
      if (!doc) continue;
      const rows: string[][] = [];
      for (const r of elements(doc, 'row').slice(0, 1000)) {
        const row: string[] = [];
        for (const cell of children(r, 'c')) {
          const letters = /^([A-Z]+)\d+$/.exec(attr(cell, 'r'))?.[1];
          let column = 0;
          for (const c of letters ?? '') column = column * 26 + c.charCodeAt(0) - 64;
          if (!column || column > 100) continue;
          const kind = attr(cell, 't'),
            v = elements(cell, 'v')[0]?.textContent ?? '';
          const text =
            kind === 's'
              ? (strings[Number(v)] ?? '')
              : kind === 'inlineStr'
                ? txt(cell)
                : kind === 'b'
                  ? v === '1'
                    ? 'TRUE'
                    : 'FALSE'
                  : v;
          row[column - 1] = text;
        }
        rows.push(Array.from({ length: row.length }, (_, i) => row[i] ?? ''));
      }
      sheets.push({ name: ref.name, rows });
    }
    if (!sheets.length) throw Error('No worksheet');
    return { kind: 'sheet', sheets };
  }
  const slides = Object.keys(archive)
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
    .sort((a, b) => Number(a.match(/(\d+)\.xml/)?.[1]) - Number(b.match(/(\d+)\.xml/)?.[1]))
    .slice(0, 100)
    .map((p, i) => ({ number: i + 1, paragraphs: elements(read(p)!, 'p').map(txt).filter(Boolean).slice(0, 300) }));
  if (!slides.length) throw Error('No slides');
  return { kind: 'slides', slides };
}
function Grid({ rows }: { rows: string[][] }) {
  return (
    <div className="file-preview-table-wrap">
      <table className="file-preview-table">
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              <th scope="row">{i + 1}</th>
              {row.map((v, j) => (
                <td key={j}>{v}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export default function OfficePreview({ bytes, name }: { bytes: Uint8Array; name: string }) {
  const { t } = useI18n();
  const [data, setData] = useState<OfficeData | null>(null);
  const [err, setErr] = useState(false);
  const [tab, setTab] = useState(0);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      try {
        const d = parseOffice(bytes, name);
        if (active) setData(d);
      } catch {
        if (active) setErr(true);
      }
    }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [bytes, name]);
  if (err) return <p className="muted">{t('preview.failed')}</p>;
  if (!data) return <Spinner />;
  return (
    <>
      <p className="preview-format-note muted">{t('preview.officeNote')}</p>
      {data.kind === 'word' ? (
        <div className="office-document markdown">
          {data.blocks.map((b, i) =>
            b.kind === 'heading' ? (
              <h3 key={i}>{b.text}</h3>
            ) : b.kind === 'paragraph' ? (
              <p key={i}>{b.text}</p>
            ) : b.kind === 'table' ? (
              <Grid key={i} rows={b.rows} />
            ) : null,
          )}
        </div>
      ) : data.kind === 'sheet' ? (
        <>
          <div className="preview-sheet-tabs">
            {data.sheets.map((s, i) => (
              <button type="button" key={i} className="btn small" aria-pressed={tab === i} onClick={() => setTab(i)}>
                {s.name}
              </button>
            ))}
          </div>
          <Grid rows={data.sheets[tab]?.rows ?? []} />
        </>
      ) : (
        <div className="office-slides">
          {data.slides.map((s) => (
            <section key={s.number} className="office-slide">
              <h3>{t('preview.slide', { number: s.number })}</h3>
              {s.paragraphs.map((v, i) => (
                <p key={i}>{v}</p>
              ))}
            </section>
          ))}
        </div>
      )}
    </>
  );
}
