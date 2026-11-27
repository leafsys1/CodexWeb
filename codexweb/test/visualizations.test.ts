import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { splitInlineVisualizations } from '../shared/inlineVisualization.js';
import { Client, issueConsoleKey, makeHarness, signIn, type Harness } from './helpers.js';

const marker = (file:string) => '\uE200visualize\uE202'+JSON.stringify({path:file,mode:'wide'})+'\uE201';
describe('inline visualization references', () => {
  it('recognizes standalone reference markers and ignores code-block examples', () => {
    const ref = marker('/workspace/a.html');
    const parsed = splitInlineVisualizations('Before\n\n'+ref+'\n\nAfter');
    expect(parsed.filter(p=>p.reference).map(p=>p.reference?.path)).toEqual(['/workspace/a.html']);
    expect(splitInlineVisualizations('```text\n'+ref+'\n```\n').every(p=>!p.reference)).toBe(true);
    expect(splitInlineVisualizations('    '+ref+'\n').every(p=>!p.reference)).toBe(true);
  });
});
describe('visualization frame access', () => {
  let h:Harness;
  let client:Client;
  beforeAll(async()=>{
    h=await makeHarness();
    client=await signIn(h,new Client(h.app),{key:issueConsoleKey(h,'Visual owner',{consoleAccess:'folder'}).secret,admin:false});
  });
  afterAll(async()=>h?.close());
  it('loads only a referenced session-owned HTML file and isolates the frame',async()=>{
    const session=(await client.post('/api/sessions',{title:'Viz workspace'})).json().session;
    const file=path.join(session.cwd,'chart.html');
    await fs.writeFile(file,'<div>SAFE_FIXTURE</div><script>document.body.dataset.ready="yes"</script>');
    const outside=path.join(h.workspace,'outside.html');await fs.writeFile(outside,'outside');
    const symlink=path.join(session.cwd,'escape.html');await fs.symlink(outside,symlink);
    const add=(itemId:string,text:string)=>h.runtime.sessions.addTranscript(session.id,{kind:'agentMessage',requestId:null,turnId:'fixture',itemId,data:{item:{type:'agentMessage',id:itemId,text}}});
    add('valid',marker(file));
    add('outside',marker(outside));
    add('symlink',marker(symlink));
    add('code','```text\n'+marker(file)+'\n```');
    const url=(item:string)=>'/api/sessions/'+session.id+'/visualization?'+new URLSearchParams({item,index:'0'});
    const good=await client.get(url('valid'));
    expect(good.statusCode).toBe(200);
    expect(good.body).toContain('SAFE_FIXTURE');
    expect(good.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(good.headers['content-security-policy']).toContain('sandbox allow-scripts');
    expect(good.headers['content-security-policy']).toContain("connect-src 'none'");
    for(const item of ['outside','symlink','code','missing'])expect((await client.get(url(item))).statusCode).toBe(404);
    expect((await new Client(h.app).get(url('valid'))).statusCode).toBe(401);
    const outsider=await signIn(h,new Client(h.app),{key:issueConsoleKey(h,'Other',{consoleAccess:'folder'}).secret,admin:false});
    expect((await outsider.get(url('valid'))).statusCode).toBe(404);
    const thread='01a21731-8bfe-7430-a37c-dd7bd8088f5e';
    h.runtime.sessions.setThread(session.id,thread);
    const date=new Date(parseInt(thread.replace(/-/g,'').slice(0,12),16)).toISOString().slice(0,10).split('-');
    const nativeDir=path.join(h.runtime.bridge.codexHome,'visualizations',...date,thread);
    await fs.mkdir(nativeDir,{recursive:true});
    const native=path.join(nativeDir,'native.html');await fs.writeFile(native,'<p>NATIVE_FIXTURE</p>');
    add('native',marker(native));
    expect((await client.get(url('native'))).body).toContain('NATIVE_FIXTURE');
  });
  it('serves complete HTML and fragments only through an explicitly sandboxed preview route',async()=>{
    const session=(await client.post('/api/sessions',{title:'HTML preview workspace'})).json().session;
    const rel=`${session.workspacePath}/page.html`;
    const full='<!doctype html><html><body><button id="toggle">Toggle</button><script>document.body.dataset.ready="yes"</script></body></html>';
    await fs.writeFile(path.join(session.cwd,'page.html'),full);
    const query=new URLSearchParams({path:rel,session:session.id});
    const url='/api/files/html-preview?'+query;
    const preview=await client.get(url);
    expect(preview.statusCode,preview.body).toBe(200);
    expect(preview.body).toBe(full);
    expect(preview.headers['content-type']).toContain('text/html');
    expect(preview.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(preview.headers['content-security-policy']).toContain('sandbox allow-scripts');
    expect(preview.headers['content-security-policy']).toContain("connect-src 'none'");
    const plain=await client.get('/api/files/view?'+query);
    expect(plain.headers['content-type']).toContain('text/plain');
    expect((await new Client(h.app).get(url)).statusCode).toBe(401);
    const other=await signIn(h,new Client(h.app),{key:issueConsoleKey(h,'HTML other',{consoleAccess:'folder'}).secret,admin:false});
    expect((await other.get(url)).statusCode).toBe(404);
    await fs.writeFile(path.join(session.cwd,'page.html'),'<div>FRAGMENT</div>');
    expect((await client.get(url)).body).toContain('cc-visual-size');
    expect((await client.get('/api/files/html-preview?path='+encodeURIComponent('../outside.html'))).statusCode).toBeGreaterThanOrEqual(400);
  });

});
