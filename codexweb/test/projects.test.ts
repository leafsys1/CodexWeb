import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ConsoleProject, ProjectSettings, SessionInfo } from '../shared/api.js';
import { Client, issueConsoleKey, makeHarness, signIn, type Harness } from './helpers.js';

let h: Harness;
let client: Client;
beforeEach(async () => { h = await makeHarness(); client = await signIn(h); });
afterEach(async () => { await h?.close(); });

async function project(folder: string, who = client): Promise<ConsoleProject> {
  const res = await who.post('/api/projects', { name: folder.split('/').at(-1), path: folder });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().project;
}
async function upload(id: string, folder: string, entries: Record<string, string>, who = client) {
  const form = new FormData();
  form.append('manifest', JSON.stringify({ name: folder, files: Object.keys(entries) }));
  for (const [key, value] of Object.entries(entries)) form.append('file', new Blob([value]), key.split('/').at(-1)!);
  const raw = new Request('http://localhost', { method: 'POST', body: form });
  return who.req('POST', '/api/projects/' + id + '/skills', {
    raw: Buffer.from(await raw.arrayBuffer()),
    contentType: raw.headers.get('content-type')!,
  });
}

describe('project folders', () => {
  it('browses only real subdirectories and keeps new and existing selection distinct', async () => {
    const made = await client.post('/api/projects', { name: 'Test', path: 'projects/测试', mode: 'new' });
    expect(made.statusCode).toBe(200);
    await fs.mkdir(path.join(h.workspace, '.hidden'));
    await fs.writeFile(path.join(h.workspace, 'README.md'), 'Not a directory');
    await fs.symlink(path.join(h.workspace, 'projects'), path.join(h.workspace, 'alias'));
    const root = (await client.get('/api/projects/directories')).json();
    expect(root).toMatchObject({ root: h.workspace, path: '', directories: [{ name: 'projects', path: 'projects' }] });
    const nested = (await client.get('/api/projects/directories?path=projects')).json();
    expect(nested.directories).toEqual([{ name: '测试', path: 'projects/测试' }]);
    expect((await client.get('/api/projects/directories?path=alias')).statusCode).toBe(403);
    expect((await client.get('/api/projects/directories?path=..%2Fother')).statusCode).toBe(400);
    expect((await client.post('/api/projects', { name: 'Test', path: 'projects/测试', mode: 'new' })).statusCode).toBe(409);
    const linked = await client.post('/api/projects', { name: 'Same', path: 'projects/测试', mode: 'existing' });
    expect(linked.json().project.id).toEqual(made.json().project.id);
    expect((await client.post('/api/projects', { name: 'Missing', path: 'missing', mode: 'existing' })).statusCode).toBe(404);
    await expect(fs.stat(path.join(h.workspace, 'missing'))).rejects.toMatchObject({ code: 'ENOENT' });
    const key = issueConsoleKey(h, 'Narrow browse', { consoleAccess: 'folder' });
    const narrow = await signIn(h, new Client(h.app), { key: key.secret });
    const scoped = (await narrow.get('/api/projects/directories')).json();
    expect(scoped.root).not.toEqual(h.workspace);
    expect(scoped.directories).toEqual([]);
  });

  it('reuses an existing directory and scopes new sessions and search by exact path ancestry', async () => {
    const group = await project('projects/报告');
    expect((await project('projects/报告')).id).toBe(group.id);
    expect(await fs.realpath(path.join(h.workspace, group.path))).toBe(path.join(h.workspace, group.path));
    const selected = (await client.post('/api/sessions', { title: 'Project chat', projectId: group.id })).json().session as SessionInfo;
    const nested = (await client.post('/api/sessions', { title: 'Nested chat', folder: group.path + '/research' })).json().session as SessionInfo;
    const sibling = (await client.post('/api/sessions', { title: 'Outside chat', folder: group.path + '-other' })).json().session as SessionInfo;
    expect(selected.cwd).toBe(path.join(h.workspace, group.path));
    const result = (await client.get('/api/sessions?projectId=' + group.id)).json();
    expect(result.sessions.map((v: SessionInfo) => v.id).sort()).toEqual([selected.id, nested.id].sort());
    for (const session of [selected, nested, sibling])
      h.runtime.sessions.addTranscript(session.id, { requestId: null, turnId: null, itemId: null, kind: 'agentMessage', data: { item: { text: 'scope-marker' } } });
    const search = (await client.get('/api/sessions/search?q=scope-marker&projectId=' + group.id)).json();
    expect(search.matches.map((v: { sessionId: string }) => v.sessionId).sort()).toEqual([selected.id, nested.id].sort());
    expect((await client.get('/api/projects')).json().projects).toHaveLength(1);
  });

  it('preserves separate project rules and prevents stale overwrites', async () => {
    const a = await project('alpha');
    const b = await project('beta');
    const endpoint = (p: ConsoleProject) => '/api/projects/' + p.id;
    const rules = (await client.get(endpoint(a) + '/settings')).json() as ProjectSettings;
    const first = await client.req('PUT', endpoint(a) + '/agents', { body: { text: '# Alpha only\n', revision: rules.revision } });
    expect(first.statusCode, first.body).toBe(200);
    expect(await fs.readFile(path.join(h.workspace, 'alpha', 'AGENTS.md'), 'utf8')).toBe('# Alpha only\n');
    const stale = await client.req('PUT', endpoint(a) + '/agents', { body: { text: 'old edit', revision: rules.revision } });
    expect(stale.statusCode).toBe(409);
    expect((await client.get(endpoint(b) + '/settings')).json().agents).toBe('');
    expect(await fs.readFile(path.join(h.workspace, 'alpha', 'AGENTS.md'), 'utf8')).toBe('# Alpha only\n');
  });

  it('publishes a whole skill bundle, rejects duplicate names and paths outside the folder', async () => {
    const alpha = await project('alpha');
    const beta = await project('beta');
    const doc = '---\nname: my-skill\ndescription: Project-specific sample.\n---\n';
    const pass = await upload(alpha.id, 'my-skill', { 'SKILL.md': doc, 'references/check.txt': 'sample' });
    expect(pass.statusCode, pass.body).toBe(200);
    expect(await fs.readFile(path.join(h.workspace, 'alpha/.agents/skills/my-skill/references/check.txt'), 'utf8')).toBe('sample');
    expect((await client.get('/api/projects/' + alpha.id + '/settings')).json().skills).toEqual(['my-skill']);
    expect((await client.get('/api/projects/' + beta.id + '/settings')).json().skills).toEqual([]);
    expect((await upload(alpha.id, 'my-skill', { 'SKILL.md': 'different' })).statusCode).toBe(409);
    expect(await fs.readFile(path.join(h.workspace, 'alpha/.agents/skills/my-skill/SKILL.md'), 'utf8')).toBe(doc);
    expect((await upload(alpha.id, 'other', { 'SKILL.md': doc, '../outside': 'blocked' })).statusCode).toBe(400);
    expect((await upload(alpha.id, 'partial', { 'README.md': 'missing skill file' })).statusCode).toBe(400);
    expect(await fs.readdir(path.join(h.workspace, 'alpha/.agents/skills'))).toEqual(['my-skill']);
  });

  it('scopes project registration, settings and session creation to the signed-in workspace', async () => {
    const main = await project('main-project');
    const restrictedKey = issueConsoleKey(h, 'Restricted fixture', { consoleAccess: 'folder' });
    const restricted = await signIn(h, new Client(h.app), { key: restrictedKey.secret });
    expect((await restricted.get('/api/projects')).json().projects).toEqual([]);
    expect((await restricted.get('/api/projects/' + main.id + '/settings')).statusCode).toBe(404);
    expect((await restricted.post('/api/sessions', { projectId: main.id })).statusCode).toBe(404);
    expect((await restricted.post('/api/projects', { name: 'Traverse', path: '../somewhere' })).statusCode).toBe(400);
    await fs.symlink(path.join(h.workspace, 'main-project'), path.join(h.workspace, 'linked'));
    expect((await client.post('/api/projects', { name: 'Alias', path: 'linked' })).statusCode).toBe(403);
    const own = await project('main-project', restricted);
    expect(own.id).not.toBe(main.id);
    expect((await client.get('/api/projects')).json().projects).toEqual([main]);
  });
});
