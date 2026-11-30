import { describe, expect, it } from 'vitest';
import { filePreviewSource, parseDelimited, previewKind } from '../web/src/filePreview';
describe('document preview', () => {
  it('routes common formats while preserving external links', () => {
    expect(previewKind('README.md')).toBe('markdown');
    expect(previewKind('metrics.tsv')).toBe('csv');
    expect(previewKind('report.pdf')).toBe('pdf');
    expect(previewKind('book.xlsx')).toBe('office');
    expect(previewKind('deck.pptx')).toBe('presentation');
    expect(previewKind('legacy.ppt')).toBe('presentation');
    expect(previewKind('Dockerfile')).toBe('text');
    expect(previewKind('archive.zip')).toBe('unknown');
    expect(filePreviewSource('https://other.example/x', 'https://console.example')).toBeNull();
    expect(
      filePreviewSource('/api/files/download?path=report.docx&session=ses_a', 'https://console.example'),
    ).toMatchObject({ name: 'report.docx', sessionId: 'ses_a' });
  });
  it('parses quoted fields and multiline values with limits', () => {
    expect(parseDelimited('name,value\r\n"a,b","line1\nline2"\r\n"c""d",42')).toEqual({
      rows: [
        ['name', 'value'],
        ['a,b', 'line1\nline2'],
        ['c"d', '42'],
      ],
      truncated: false,
    });
    expect(parseDelimited('a,b,c\n1,2,3\n4,5,6', ',', 2, 2)).toEqual({
      rows: [
        ['a', 'b'],
        ['1', '2'],
      ],
      truncated: true,
    });
  });
});
