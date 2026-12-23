import { describe, expect, it } from 'vitest';
import { messageFileLink, UNAVAILABLE_FILE, workspaceCitation, workspaceFileLink } from '../web/src/workspaceFileLink.js';
import { filePreviewSource } from '../web/src/filePreview.js';

const workspace = { root: '/workspaces/团队', base: 'GLM 调优', sessionId: 'ses_child' };
const report = 'GLM 调优/报告包/双机基线（0.32.0rc1）.docx';

function resolved(ref: string, image = false) {
  return new URL(workspaceFileLink(ref, workspace, image)!, 'https://console.example');
}

describe('workspace links in conversation Markdown', () => {
  it('supports non-Codex chats without sending foreign session IDs to the console', () => {
    const ctx = { root:workspace.root, base:workspace.base, conversation:true };
    const href = messageFileLink('../../codex-home/skills/demo/SKILL.md#介绍', ctx)!;
    const src = filePreviewSource(href, 'https://console.example')!;
    expect(src.path).toBe('GLM 调优/output/skills/demo/SKILL.md');
    expect(src.sessionId).toBeUndefined();
    expect(decodeURIComponent(src.fragment!)).toBe('#介绍');
  });

  it('keeps unresolved local paths out of browser routing and the file API', () => {
    for (const ref of ['../../outside.md', '/home/me/report.zip', 'sandbox:/mnt/data/test.zip',
      'file:///tmp/run.sh', '%2e%2e/%2e%2e/config.json', '../../codex-home/auth.json', '/workspaces/团队-other/notes.md']) {
      const href = messageFileLink(ref, workspace)!;
      expect(href.startsWith(UNAVAILABLE_FILE), ref).toBe(true);
      expect(filePreviewSource(href,'https://console.example')).toMatchObject({unavailable:true,path:ref});
    }
    expect(messageFileLink('doc.md',{root:null,base:null})).toMatch(/^#cw-unavailable-file=/);
    for (const ref of ['#heading','/s/ses_x','/api/files/download?path=report.zip','https://example.org/a.pdf',
      '//example.org/a.md','mailto:test@example.org','javascript:alert(1)']) expect(messageFileLink(ref, workspace),ref).toBeNull();
  });

  it('resolves Skill docs only to session-local exports and preserves headings', () => {
    const suffix = 'example/references/framework-and-kernel.md';
    for (const prefix of ['../../codex-home/skills/', '/workspaces/codex-home/skills/']) {
      const link = resolved(prefix + suffix + '#哪些工作可以改变');
      expect(link.pathname).toBe('/api/files/view');
      expect(link.searchParams.get('session')).toBe(workspace.sessionId);
      expect(link.searchParams.get('path')).toBe('GLM 调优/output/skills/' + suffix);
      expect(decodeURIComponent(link.hash)).toBe('#哪些工作可以改变');
    }
    expect(resolved('../../codex-home/skills/example/SKILL.md:12').hash).toBe('#L12');
    expect(resolved('../codex-home/skills/example/SKILL.md').searchParams.get('path')).toBe('codex-home/skills/example/SKILL.md');
    expect(resolved('output/算子与框架Skill变更.zip').pathname).toBe('/api/files/download');
  });

  it('keeps non-document files and traversal outside the Skill export mapping', () => {
    const ref = '../../codex-home/skills/example/SKILL.md';
    for (const invalid of ['../' + ref, '../../codex-home/auth.json', '../../codex-home/skills/example/secret.json',
      '../../codex-home/skills/example/%2e%2e/other.md', '../../codex-home/skills/.hidden/key.md']) {
      expect(workspaceFileLink(invalid, workspace)).toBeNull();
    }
    expect(workspaceFileLink(ref, workspace, true)).toBeNull();
    expect(workspaceFileLink(ref, { ...workspace, sessionId: undefined })).toBeNull();
    expect(workspaceFileLink(ref, { ...workspace, base: null })).toBeNull();
  });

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

describe('Codex-specific source citations', () => {
  it('preserves the original path resolution for AGY and other consumers', () => {
    const ref = 'projects/fixture/src/main.ts';
    expect(workspaceCitation(ref + ':12-15', workspace)).toBeNull();
    expect(resolved(ref + '#L12').searchParams.get('path')).toBe('GLM 调优/' + ref);
    const codex = { ...workspace, codexCitations: true };
    const linked = new URL(workspaceCitation(ref + ':12-15', codex)!, 'https://console.example');
    expect(linked.searchParams.get('path')).toBe(ref);
    expect(linked.hash).toBe('#L12-L15');
    expect(workspaceCitation('https://example.org/main.ts:12', codex)).toBeNull();
  });
});
