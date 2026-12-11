import { describe, expect, it } from 'vitest';
import { fileLineRange, workspaceCitation, workspaceFileLink } from '../web/src/workspaceFileLink.js';

const workspace = { root: '/workspaces/团队', base: 'GLM 调优', sessionId: 'ses_child' };
const report = 'GLM 调优/报告包/双机基线（0.32.0rc1）.docx';

function resolved(ref: string, image = false) {
  return new URL(workspaceFileLink(ref, workspace, image)!, 'https://console.example');
}

describe('workspace links in conversation Markdown', () => {
  it('downloads absolute and relative deliverables with their full names and the originating session', () => {
    for (const ref of [encodeURI(workspace.root + '/' + report), './报告包/双机基线（0.32.0rc1）.docx']) {
      const link = resolved(ref);
      expect(link.pathname).toBe('/api/files/download');
      expect(link.searchParams.get('path')).toBe(report);
      expect(link.searchParams.get('session')).toBe(workspace.sessionId);
    }
    const archive = resolved(workspace.root + '/GLM%20调优/文件%23一+二%25.zip');
    expect(archive.pathname).toBe('/api/files/download');
    expect(archive.searchParams.get('path')).toBe('GLM 调优/文件#一+二%.zip');
  });

  it('keeps view fragments separate from file names and resolves images and local URI aliases', () => {
    for (const ref of ['../shared/report.pdf#page=2', 'sandbox:/workspaces/团队/shared/report.pdf#page=2', 'file:///workspaces/团队/shared/report.pdf#page=2']) {
      const link = resolved(ref);
      expect(link.pathname).toBe('/api/files/view');
      expect(link.searchParams.get('path')).toBe('shared/report.pdf');
      expect(link.hash).toBe('#page=2');
    }
    expect(resolved('screenshots/drawing', true).pathname).toBe('/api/files/view');
    expect(resolved('100%%20complete.txt').searchParams.get('path')).toBe('GLM 调优/100% complete.txt');
  });

  it('opens local HTML as a sandboxed document preview', () => {
    const link = resolved('./output/chart.html#section');
    expect(link.pathname).toBe('/api/files/html-preview');
    expect(link.searchParams.get('path')).toBe('GLM 调优/output/chart.html');
    expect(link.hash).toBe('#section');
  });

  it('resolves printed source lines without adding the session folder to project-root paths', () => {
    const link = new URL(workspaceCitation('projects/算子调优/AGENTS.md:3', workspace)!, 'https://console.example');
    expect(link.searchParams.get('path')).toBe('projects/算子调优/AGENTS.md');
    expect(link.searchParams.get('session')).toBe('ses_child');
    expect(link.hash).toBe('#L3');
    expect(resolved('报告包/说明 文档.md:3-5').hash).toBe('#L3-L5');
    expect(resolved('报告包/说明 文档.md:7:2').hash).toBe('#L7');
    expect(fileLineRange('#L3-L5')).toEqual({ start: 3, end: 5 });
    expect(fileLineRange('#heading-L9')).toBeNull();
    expect(workspaceCitation('https://example.org/AGENTS.md:3', workspace)).toBeNull();
    expect(workspaceCitation('../../AGENTS.md:3', workspace)).toBeNull();
    expect(workspaceCitation('12:34', workspace)).toBeNull();
  });

  it('leaves external links, console URLs, empty references and out-of-scope paths alone', () => {
    for (const ref of [
      'https://example.org/report.pdf', '//example.org/report.pdf', 'mailto:user@example.org',
      '/api/files/view?path=original', '/s/ses_other', '#section', '', 'file://another-host/path',
      '/workspaces/团队-other/data.zip', '../../out.zip', '/workspaces/团队/%2e%2e/out.zip', '%E0%A4',
    ]) expect(workspaceFileLink(ref, workspace), ref).toBeNull();
    expect(workspaceFileLink('notes.md', { ...workspace, base: null })).toBeNull();
  });

  it('recognizes drive-qualified links when the signed-in workspace uses Windows paths', () => {
    const windows = { ...workspace, root: 'D:\\Workspaces\\Team' };
    for (const ref of ['d:%5CWorkspaces%5CTeam%5CReport.zip', 'file:///D:/Workspaces/Team/Report.zip']) {
      const url = new URL(workspaceFileLink(ref, windows)!, 'https://console.example');
      expect(url.searchParams.get('path')).toBe('Report.zip');
    }
  });
});
