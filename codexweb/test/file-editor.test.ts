import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, issueConsoleKey, makeHarness, signIn, type Harness } from './helpers.js';

let h: Harness, client: Client;
beforeAll(async () => { h = await makeHarness(); client = await signIn(h); });
afterAll(async () => { await h?.close(); });

describe('workspace text editor', () => {
  it('creates, reads, updates, renames and deletes UTF-8 files without overwriting', async () => {
    const file = '中文.md';
    expect((await client.get('/api/files')).json().supportsTextEdit).toBe(true);
    expect((await client.post('/api/files/create', {path:file,text:'你好\n'})).statusCode).toBe(200);
    expect((await client.post('/api/files/create', {path:file,text:'overwrite'})).statusCode).toBe(409);
    const get = () => client.get('/api/files/text?path='+encodeURIComponent(file));
    const first = (await get()).json();
    expect(first.text).toBe('你好\n');
    const save = (text:string,revision:string) => client.req('PUT','/api/files/text',{body:{path:file,text,revision}});
    expect((await save('修改内容\n',first.revision)).statusCode).toBe(200);
    const second = (await get()).json();
    expect(second.text).toBe('修改内容\n');
    expect(second.revision).not.toBe(first.revision);
    fs.writeFileSync(path.join(h.workspace,file),'AI 新内容');
    const conflict = await save('stale',second.revision);
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error.code).toBe('file_changed');
    expect(fs.readFileSync(path.join(h.workspace,file),'utf8')).toBe('AI 新内容');
    expect((await client.post('/api/files/create',{path:'existing.txt'})).statusCode).toBe(200);
    expect((await client.post('/api/files/rename',{path:file,name:'existing.txt'})).statusCode).toBe(409);
    expect((await client.post('/api/files/rename',{path:file,name:'renamed.md'})).json().path).toBe('renamed.md');
    expect(fs.readFileSync(path.join(h.workspace,'renamed.md'),'utf8')).toBe('AI 新内容');
    expect((await client.post('/api/files/delete',{path:'renamed.md'})).statusCode).toBe(200);
    expect(fs.existsSync(path.join(h.workspace,'renamed.md'))).toBe(false);
  });
  it('refuses binary and excessive-size files and keeps folder keys scoped', async () => {
    fs.writeFileSync(path.join(h.workspace,'binary'),Buffer.from([0,255]));
    fs.writeFileSync(path.join(h.workspace,'big.txt'),Buffer.alloc(1024*1024+1,65));
    expect((await client.get('/api/files/text?path=binary')).json().error.code).toBe('not_text_file');
    expect((await client.get('/api/files/text?path=big.txt')).statusCode).toBe(413);
    const {key,secret}=issueConsoleKey(h,'Scoped',{consoleAccess:'folder'});
    const scoped=await signIn(h,new Client(h.app),{key:secret,admin:false});
    expect((await scoped.post('/api/files/create',{path:'mine.md'})).statusCode).toBe(200);
    expect(fs.existsSync(path.join(h.workspace,key.folder,'mine.md'))).toBe(true);
    expect((await scoped.get('/api/files/text?path=../binary')).statusCode).toBeGreaterThanOrEqual(400);
    fs.symlinkSync(path.join(h.workspace,'binary'),path.join(h.workspace,key.folder,'outside'));
    expect((await scoped.get('/api/files/text?path=outside')).statusCode).toBeGreaterThanOrEqual(400);
    expect((await scoped.post('/api/files/rename',{path:'mine.md',name:'../escape'})).statusCode).toBeGreaterThanOrEqual(400);
  });
});

describe('workspace file search', () => {
  const search = (c: Client, directory: string, query: string) =>
    c.get('/api/files/search?' + new URLSearchParams({ path: directory, q: query }));

  it('finds nested files and folders by case-insensitive names and relative paths', async () => {
    const root = path.join(h.workspace, 'search-project');
    fs.mkdirSync(path.join(root, 'Reports', '中文'), { recursive: true });
    fs.writeFileSync(path.join(root, 'Reports', '中文', 'CHECK.md'), 'proof');
    const byName = await search(client, 'search-project', 'check');
    expect(byName.statusCode).toBe(200);
    expect(byName.json()).toMatchObject({
      path: 'search-project', truncated: false,
      entries: [{ path: 'search-project/Reports/中文/CHECK.md', name: 'CHECK.md', type: 'file', size: 5, mime: 'text/markdown' }],
    });
    const byPath = (await search(client, 'search-project', 'reports/中文')).json().entries;
    expect(byPath.map((result: { type: string; name: string }) => [result.type, result.name])).toEqual([
      ['dir', '中文'], ['file', 'CHECK.md'],
    ]);
    expect((await search(client, 'search-project', '  ')).statusCode).toBe(400);
  });

  it('keeps folder keys scoped, omits directory links and reports capped results', async () => {
    const { key, secret } = issueConsoleKey(h, 'Search scope', { consoleAccess: 'folder' });
    const scoped = await signIn(h, new Client(h.app), { key: secret, admin: false });
    expect((await scoped.get('/api/files')).statusCode).toBe(200);
    const root = path.join(h.workspace, key.folder);
    fs.mkdirSync(path.join(root, 'docs'));
    fs.symlinkSync(path.join(h.workspace, 'search-project'), path.join(root, 'outside'));
    fs.writeFileSync(path.join(h.workspace, 'scope-matches.txt'), 'other workspace');
    for (let i = 0; i < 105; i++) fs.writeFileSync(path.join(root, 'docs', `scope-match-${i}.txt`), '');
    const result = (await search(scoped, '', 'scope-match')).json();
    expect(result.entries).toHaveLength(100);
    expect(result.truncated).toBe(true);
    expect(result.entries.every((entry: { path: string }) => entry.path.startsWith('docs/'))).toBe(true);
    expect((await search(scoped, '', 'check')).json().entries).toEqual([]);
    expect((await search(scoped, 'outside', 'check')).statusCode).toBe(403);
    expect((await search(scoped, '../', 'check')).statusCode).toBe(400);
  });
});
