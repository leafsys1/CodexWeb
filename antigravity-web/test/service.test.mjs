import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { JsonLines, configOptions } from '../acp.mjs';
import { extractGoogleAuthorizationUrl } from '../login.mjs';
import { makeServer } from '../server.mjs';
import { nativeWorkspacePath } from '../sessions.mjs';

test('NDJSON retains split UTF-8, handles partial and multiple messages', () => {
  const framing = new JsonLines(), seen = [];
  const stream = Buffer.from('{"text":"你好"}\n{"value":2}\n');
  for (const byte of stream) framing.push(Buffer.from([byte]), msg => seen.push(msg));
  assert.deepEqual(seen, [{text:'你好'},{value:2}]);
});
test('legacy and modern model config use only agent-offered values', () => {
  const modern = [{id:'model',type:'select',currentValue:'dynamic',options:[{value:'dynamic'}]}];
  assert.deepEqual(configOptions({configOptions:modern}), modern);
  assert.equal(configOptions({models:{currentModelId:'runtime',availableModels:[{modelId:'runtime',name:'Runtime'}]}})[0].options[0].value,'runtime');
});
test('only full official Google OAuth URLs are accepted', () => {
  const url = 'https://accounts.google.com/o/oauth2/auth?client_id=test&redirect_uri=urn%3Aietf%3Awg%3Aoauth%3A2.0%3Aoob';
  assert.equal(extractGoogleAuthorizationUrl('\x1b[0m'+url+'\r\n'), url);
  assert.equal(extractGoogleAuthorizationUrl('https://accounts.google.com.invalid/o/oauth2/auth?client_id=test&redirect_uri=none'), null);
  assert.equal(extractGoogleAuthorizationUrl('https://accounts.google.com/o/oauth2/auth?client_id=test'), null);
});
test('native workspace paths decode URL names while preserving scope and literal percent names', async t => {
  const tmp = await mkdtemp(path.join(tmpdir(), 'agy-native-cwd-'));
  t.after(() => rm(tmp, { recursive:true, force:true }));
  const root = path.join(tmp, 'workspace');
  const project = path.join(root, 'Agent 测试');
  const literal = path.join(root, 'Agent%20%E6%B5%8B%E8%AF%95');
  const outside = path.join(tmp, 'Other project');
  await Promise.all([project, literal, outside].map(dir => mkdir(dir, { recursive:true })));
  const encoded = pathToFileURL(project).pathname;
  assert.equal(await nativeWorkspacePath(root, encoded, project), project);
  assert.equal(await nativeWorkspacePath(root, pathToFileURL(project).href), project);
  assert.equal(await nativeWorkspacePath(root, literal), literal);
  assert.equal(await nativeWorkspacePath(root, pathToFileURL(literal).pathname), literal);
  await assert.rejects(nativeWorkspacePath(root, pathToFileURL(outside).pathname));
  await assert.rejects(nativeWorkspacePath(root, root+'/%2e%2e/Other%20project'));
  await assert.rejects(nativeWorkspacePath(root, root+'/Agent%2Ffile'));
});
test('gateway, OAuth, live ACP configs, explicit permission, SSE, native history, account reset', async t => {
  const tmp = await mkdtemp(path.join(tmpdir(),'agy-web-fixture-'));
  const work = path.join(tmp,'workspace'), sub = path.join(work,'Agent 测试'), gatewayFile=path.join(tmp,'gateway.key');
  const secret = randomBytes(32).toString('hex'), origin='https://example.test';
  await mkdir(sub,{recursive:true});
  await symlink(tmp,path.join(work,'outside'));
  await writeFile(gatewayFile,secret,{mode:0o600});
  const previous = process.env.FAKE_AGY_DIR;
  process.env.FAKE_AGY_DIR=tmp;
  const bin = fileURLToPath(new URL('./fake-agy.mjs',import.meta.url));
  let server;
  let base;
  async function start() {
    server = await makeServer({bin,root:work,gatewayFile,expectedOrigin:origin});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    base='http://127.0.0.1:'+server.address().port;
  }
  async function stop() {
    if (!server?.listening) return;
    const closed=once(server,'close');
    server.shutdown(); await closed;
  }
  t.after(async () => {
    await stop();
    if(previous===undefined)delete process.env.FAKE_AGY_DIR;
    else process.env.FAKE_AGY_DIR=previous;
    await rm(tmp,{recursive:true,force:true});
  });
  function request(route, body, options = {}) {
    const headers = options.noGateway ? {} : {'x-codexweb-agy-gateway':secret};
    if(body!==undefined){ headers['Content-Type']='application/json'; if(!options.noOrigin)headers.Origin=options.origin||origin; }
    return fetch(base+route,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body),signal:options.signal});
  }
  async function json(route, body, expected = 200, options) {
    const res = await request(route,body,options);
    const result=await res.json();
    assert.equal(res.status,expected,JSON.stringify(result));
    return result;
  }
  async function until(check) {
    const deadline=Date.now()+5000;
    while(Date.now()<deadline){ const result=await check(); if(result)return result; await delay(30); }
    throw new Error('Timed out waiting for test state');
  }
  await start();
  for (const route of ['/','/app.js','/api/health','/api/status']) assert.equal((await request(route,undefined,{noGateway:true})).status,401);
  await json('/api/security-preset', {preset:'turbo'}, 401, {noGateway:true});
  await json('/api/security-preset', {preset:'turbo'}, 403, {origin:'https://different.test'});
  await json('/api/security-preset', {preset:'unsupported'}, 400);
  assert.deepEqual(await json('/api/security-preset'), {preset:'default'});
  assert.equal((await request('/api/login/start',{}, {origin:'https://different.test'})).status,403);
  assert.equal((await request('/api/login/start',{}, {noOrigin:true})).status,403);
  assert.equal((await request('/')).status,200);
  assert.equal((await request('/api/health')).status,200);
  assert.equal((await json('/api/status')).authenticated,false);
  assert.deepEqual((await json('/api/workspaces')).directories,[{name:'Agent 测试',path:sub}]);
  await json('/api/workspaces?path='+encodeURIComponent(path.join(work,'outside')),undefined,403);
  assert.equal((await json('/api/login/start',{})).state,'starting');
  const pending=await until(async()=>{const result=await json('/api/login');return result.state==='awaiting_code'&&result;});
  assert.match(pending.authorizationUrl,/^https:\/\/accounts\.google\.com\//);
  assert.equal((await json('/api/login/code',{code:'test-code'})).state,'verifying');
  const complete=await until(async()=>{const result=await json('/api/login');return result.state==='complete'&&result;});
  assert.equal(complete.authorizationUrl,null);
  assert.equal((await json('/api/status')).authenticated,true);
  assert.equal((await json('/api/status')).images,true);
  const launchArgs = async () => JSON.parse(await readFile(path.join(tmp,'launch-args.json'),'utf8'));
  const checkPreset = async ({sandbox, fileAccess, review, turbo}) => {
    const [flag, raw, subcommand, sandboxFlag, ...rest] = await launchArgs();
    assert.equal(flag, '--settings');
    assert.deepEqual(JSON.parse(raw), {enableTerminalSandbox:sandbox, allowNonWorkspaceAccess:fileAccess, toolPermission:review, agentMode:''});
    assert.equal(subcommand, 'acp');
    assert.equal(sandboxFlag, sandbox ? '--sandbox' : '--sandbox=false');
    assert.deepEqual(rest, turbo ? ['--dangerously-skip-permissions'] : []);
  };
  await checkPreset({sandbox:true,fileAccess:false,review:'request-review',turbo:false});
  await json('/api/sessions',{cwd:tmp},403);
  await json('/api/sessions',{cwd:sub,title:42},400);
  await json('/api/sessions',{cwd:sub,title:'x'.repeat(201)},400);
  assert.deepEqual((await json('/api/sessions')).sessions,[]);
  const created=await json('/api/sessions',{cwd:sub,title:'  Named at creation  '},201);
  assert.equal(created.configOptions.find(x=>x.id==='model').currentValue,'model-current-alpha');
  assert.deepEqual(created.commands.map(command=>command.name),['fixture','goal','compact']);
  const prefix='/api/sessions/'+encodeURIComponent(created.sessionId);
  assert.deepEqual(created.web,{title:'Named at creation'});
  const initialRow=(await json('/api/sessions')).sessions[0];
  assert.equal(initialRow.sessionId,created.sessionId);
  assert.equal(initialRow.web.title,'Named at creation');
  await json('/api/security-preset',{preset:'full-machine'});
  assert.equal((await json(prefix)).loaded,false);
  const reopened=await json(prefix+'/open',{});
  assert.equal(reopened.sessionId,created.sessionId);
  assert.deepEqual(reopened.web,{title:'Named at creation'});
  await json('/api/security-preset',{preset:'default'});
  assert.equal((await json(prefix+'/open',{})).cwd,sub);
  assert.deepEqual(await json('/api/sessions/unknown/open',{},404),{error:{code:'session_not_found'}});
  await json(prefix+'/config',{configId:'model',value:'invented-model'},400);
  const config=await json(prefix+'/config',{configId:'model',value:'model-current-beta'});
  assert.equal(config.configOptions.find(x=>x.id==='model').currentValue,'model-current-beta');

  const controller=new AbortController();
  const response=await request(prefix+'/stream',undefined,{signal:controller.signal});
  assert.equal(response.status,200);
  assert.match(response.headers.get('content-type'),/text\/event-stream/);
  const reader=response.body.getReader();
  const first=await reader.read();
  assert.match(Buffer.from(first.value).toString(),/event: state/);
  const submitted=await json(prefix+'/prompt',{prompt:'Read a test file'},202);
  assert.equal(submitted.busy,true);
  const sentAt = submitted.messages.at(-1).timestamp;
  assert.ok(Number.isFinite(sentAt));
  const blocked=await until(async()=>{const result=await json(prefix);return result.permissions.length&&result;});
  await json(prefix+'/prompt',{prompt:'Duplicate'},409);
  await json('/api/login/start',{},409);
  await json('/api/security-preset',{preset:'turbo'},409);
  await json(prefix+'/delete',{},409);
  assert.deepEqual(await json('/api/security-preset'), {preset:'default'});
  const permission=blocked.permissions[0];
  assert.equal(permission.tool.input.file,'test.txt');
  await json(prefix+'/permission',{requestId:permission.id,optionId:'automatic-approval'},400);
  await json(prefix+'/permission',{requestId:permission.id,optionId:'allow-once'});
  const finished=await until(async()=>{const result=await json(prefix);return !result.busy&&result;});
  assert.equal(finished.messages.find(x=>x.role==='assistant').text,'Hello, approved.');
  const completedAt = finished.messages.find(x=>x.role==='assistant').timestamp;
  assert.ok(completedAt >= sentAt);
  assert.equal(finished.stopReason,'end_turn');
  assert.equal((await json('/api/sessions')).sessions.find(s=>s.sessionId===created.sessionId).cwd,sub);
  const streamed=await Promise.race([reader.read(),delay(2000).then(()=>{throw new Error('SSE timeout')})]);
  assert.match(Buffer.from(streamed.value).toString(),/event: state/);
  assert.deepEqual(finished.usage,{used:128,size:1024});
  assert.equal(finished.commands[0].name,'fixture');
  assert.deepEqual(finished.web,{title:'Named at creation'});

  const objective = 'Verify the workspace tests';
  const goalPrompt = '/goal ' + objective;
  const startedGoal = await json(prefix+'/prompt',{prompt:goalPrompt},202);
  assert.deepEqual(startedGoal.goal,{objective,status:'active'});
  await until(async()=> (await json(prefix)).permissions.length);
  assert.deepEqual((await json(prefix+'/open',{})).goal,{objective,status:'active'});
  await json(prefix+'/cancel',{});
  const stoppedGoal = await until(async()=>{const state=await json(prefix);return !state.busy&&state;});
  assert.deepEqual(stoppedGoal.goal,{objective,status:'paused'});
  await json(prefix+'/prompt',{prompt:goalPrompt},202);
  const finishingGoal = await until(async()=>{const state=await json(prefix);return state.permissions[0];});
  await json(prefix+'/permission',{requestId:finishingGoal.id,optionId:'allow-once'});
  const completedGoal = await until(async()=>{const state=await json(prefix);return !state.busy&&state;});
  assert.deepEqual(completedGoal.goal,{objective,status:'complete'});

  // Queue edits take effect only when the native turn has stopped; cancellation pauses the queue.
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXtcAAAAASUVORK5CYII=';
  await json(prefix+'/prompt',{prompt:'Incorrect attachment',images:[{mimeType:'image/jpeg',data:png}]},400);
  await json(prefix+'/prompt',{prompt:'Turn to cancel'},202);
  await until(async()=> (await json(prefix)).permissions.length);
  const queued = await json(prefix+'/prompt',{prompt:'queued',images:[{mimeType:'image/png',data:png}],enqueue:true},202);
  assert.equal(queued.queue[0].imageCount,1);
  const task = queued.queue[0].id;
  await json(prefix+'/queue',{action:'edit',id:task,text:'Edited queued turn'});
  await json(prefix+'/cancel',{});
  const cancelled = await until(async()=>{const state=await json(prefix);return !state.busy&&state;});
  assert.equal(cancelled.stopReason,'cancelled');
  assert.equal(cancelled.queuePaused,true);
  assert.equal(cancelled.queue[0].text,'Edited queued turn');
  await json(prefix+'/queue',{action:'resume'});
  const resumed = await until(async()=>{const state=await json(prefix);return state.permissions.length&&state;});
  assert.deepEqual(resumed.queue,[]);
  const imageId = resumed.messages.findLast(message => message.role === 'user').images[0].id;
  const image = await request(prefix+'/image/'+imageId);
  assert.equal(image.headers.get('content-type'),'image/png');
  assert.equal(Buffer.from(await image.arrayBuffer()).toString('base64'),png);
  assert.equal((await request(prefix+'/image/'+imageId,undefined,{noGateway:true})).status,401);
  await json(prefix+'/permission',{requestId:resumed.permissions[0].id,optionId:'allow-once'});
  await until(async()=>!(await json(prefix)).busy);
  const history = JSON.parse(await readFile(path.join(tmp,'history.json'),'utf8'));
  assert.match(history[0].history.at(-2).text,/Edited queued turn\nImage received: image\/png/);
  assert.deepEqual((await json(prefix+'/metadata',{title:'Renamed in Web',pinned:true,archived:true})).web,
    {title:'Renamed in Web',pinned:true,archived:true});
  controller.abort();
  await reader.cancel().catch(()=>{});
  assert.deepEqual(await json('/api/security-preset',{preset:'full-machine'}), {preset:'full-machine'});
  assert.equal((await json(prefix)).loaded,false);
  await json(prefix+'/open',{});
  await checkPreset({sandbox:false,fileAccess:true,review:'request-review',turbo:false});
  assert.deepEqual(await json('/api/security-preset',{preset:'turbo'}), {preset:'turbo'});
  await json(prefix+'/open',{});
  await checkPreset({sandbox:false,fileAccess:true,review:'always-proceed',turbo:true});
  await stop();
  await start();
  assert.deepEqual(await json('/api/security-preset'), {preset:'turbo'});
  assert.equal((await json('/api/status')).authenticated,true);
  await checkPreset({sandbox:false,fileAccess:true,review:'always-proceed',turbo:true});
  await json('/api/security-preset',{preset:'default'});
  const persisted = (await json('/api/sessions')).sessions[0];
  assert.equal(persisted.sessionId,created.sessionId);
  assert.deepEqual(persisted.web,{title:'Renamed in Web',pinned:true,archived:true});
  const loaded=await json(prefix+'/open',{});
  assert.equal(loaded.loading,false);
  assert.deepEqual(loaded.web,persisted.web);
  assert.equal(loaded.messages.at(-1).text,'Hello, approved.');
  assert.equal(loaded.messages.find(x=>x.role==='user').timestamp,sentAt);
  assert.equal(loaded.messages.find(x=>x.role==='assistant').timestamp,completedAt);
  assert.equal(loaded.commands.some(command=>command.name==='goal'),true);
  assert.deepEqual(loaded.goal,{objective,status:'complete'});
  await json(prefix+'/prompt',{prompt:'/compact'},202);
  const compacted=await until(async()=>{const state=await json(prefix);return !state.busy&&state;});
  assert.deepEqual(compacted.usage,{used:32,size:1024});
  assert.deepEqual((await json('/api/sessions',{cwd:sub,title:'   '},201)).web,{});
  const handoff={sourceId:'ses_codex_fixture',title:'Codex work',
    messages:[{role:'user',text:'original question'},{role:'assistant',text:'original answer'}]};
  await json('/api/sessions',{cwd:sub,handoff:{...handoff,messages:[{role:'tool',text:'unexpected'}]}},400);
  const imported=await json('/api/sessions',{cwd:sub,title:handoff.title,handoff},201);
  const importedPath='/api/sessions/'+imported.sessionId;
  assert.deepEqual(imported.messages,[]);
  assert.equal(imported.handoff.pending,true);
  assert.deepEqual(await json(importedPath+'/handoff'),{messages:handoff.messages});
  async function continueHandoff(prompt) {
    await json(importedPath+'/prompt',{prompt},202);
    const awaiting=await until(async()=> (await json(importedPath)).permissions[0]);
    await json(importedPath+'/permission',{requestId:awaiting.id,optionId:'allow-once'});
    return until(async()=> {const snapshot=await json(importedPath);return !snapshot.busy&&snapshot;});
  }
  const continued=await continueHandoff('Continue this work');
  const promptBlocks=JSON.parse(await readFile(path.join(tmp,'prompt-blocks.json'),'utf8'));
  assert.deepEqual(promptBlocks[0],{type:'text',text:'Continue this work'});
  assert.equal(promptBlocks[1].type,'resource');
  assert.ok(promptBlocks[1].resource.text.includes(JSON.stringify(handoff.messages)));
  assert.equal(continued.handoff.pending,false);
  await continueHandoff('Follow up');
  assert.deepEqual(JSON.parse(await readFile(path.join(tmp,'prompt-blocks.json'),'utf8')),[{type:'text',text:'Follow up'}]);
  assert.deepEqual(await json(prefix+'/delete',{}),{deleted:created.sessionId});
  assert.deepEqual(await json(prefix+'/open',{},404),{error:{code:'session_not_found'}});
  await stop();
  await start();
  assert.equal((await json(importedPath+'/open',{})).handoff.pending,false);
  assert.deepEqual(await json(importedPath+'/handoff'),{messages:handoff.messages});
  assert.ok(!(await json('/api/sessions')).sessions.some(s=>s.sessionId===created.sessionId));
  assert.deepEqual(await json(prefix+'/delete',{}),{deleted:created.sessionId});
  assert.ok(JSON.parse(await readFile(path.join(tmp,'history.json'),'utf8')).find(s=>s.sessionId===created.sessionId).history.length);
  await json('/api/login/start',{});
  await json(prefix,undefined,404);
  await json('/api/login/cancel',{});
});

test('side chats, goal draft, collections, attention labels, subagents, skills and admin config', async t => {
  const tmp = await mkdtemp(path.join(tmpdir(), 'agy-web-parity-'));
  const work = path.join(tmp, 'workspace');
  const sub = path.join(work, 'proj');
  const brainDir = path.join(tmp, 'brain');
  const configDir = path.join(tmp, 'gemini-config');
  const builtinDir = path.join(tmp, 'builtin-skills');
  const gatewayFile = path.join(tmp, 'gateway.key');
  const secret = randomBytes(32).toString('hex');
  const origin = 'https://example.test';
  await mkdir(path.join(sub, '.agents', 'skills', 'demo-skill'), { recursive: true });
  await writeFile(path.join(sub, '.agents', 'skills', 'demo-skill', 'SKILL.md'), '---\nname: demo-skill\ndescription: Project demo skill\n---\nBody\n');
  await mkdir(path.join(configDir, 'skills', 'global-skill'), { recursive: true });
  await writeFile(path.join(configDir, 'skills', 'global-skill', 'SKILL.md'), '---\nname: global-skill\ndescription: Global skill\n---\n');
  await mkdir(builtinDir, { recursive: true });
  await mkdir(brainDir, { recursive: true });
  await writeFile(gatewayFile, secret, { mode: 0o600 });

  const prevEnv = {
    FAKE_AGY_DIR: process.env.FAKE_AGY_DIR,
    AGY_BRAIN_DIR: process.env.AGY_BRAIN_DIR,
    AGY_GEMINI_CONFIG_DIR: process.env.AGY_GEMINI_CONFIG_DIR,
    AGY_BUILTIN_SKILLS_DIR: process.env.AGY_BUILTIN_SKILLS_DIR,
  };
  process.env.FAKE_AGY_DIR = tmp;
  process.env.AGY_BRAIN_DIR = brainDir;
  process.env.AGY_GEMINI_CONFIG_DIR = configDir;
  process.env.AGY_BUILTIN_SKILLS_DIR = builtinDir;

  const bin = fileURLToPath(new URL('./fake-agy.mjs', import.meta.url));
  const server = await makeServer({ bin, root: work, gatewayFile, expectedOrigin: origin });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  t.after(async () => {
    const closed = once(server, 'close');
    server.shutdown();
    await closed;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(tmp, { recursive: true, force: true });
  });

  async function json(route, body, expected = 200) {
    const headers = { 'x-codexweb-agy-gateway': secret };
    if (body !== undefined) { headers['Content-Type'] = 'application/json'; headers.Origin = origin; }
    const res = await fetch(base + route, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await res.json();
    assert.equal(res.status, expected, JSON.stringify(data));
    return data;
  }
  async function until(check) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) { const r = await check(); if (r) return r; await delay(30); }
    throw new Error('Timed out');
  }

  // Authenticate fake AGY
  await json('/api/login/start', {});
  await until(async () => (await json('/api/login')).state === 'awaiting_code');
  await json('/api/login/code', { code: 'test-code' });
  await until(async () => (await json('/api/login')).state === 'complete');

  // Create main session, set Goal draft, verify auto-prepend on first turn
  const main = await json('/api/sessions', { cwd: sub, title: 'Main work' }, 201);
  const mainPrefix = '/api/sessions/' + encodeURIComponent(main.sessionId);
  const drafted = await json(mainPrefix + '/goal', { objective: 'Finish parity' });
  assert.deepEqual(drafted.goal, { objective: 'Finish parity', status: 'draft' });
  assert.equal(drafted.busy, false);

  await json(mainPrefix + '/prompt', { prompt: 'Start step 1' }, 202);
  const blocks = JSON.parse(await readFile(path.join(tmp, 'prompt-blocks.json'), 'utf8'));
  assert.equal(blocks[0].text, '/goal Finish parity\n\nStart step 1');
  const perm = await until(async () => (await json(mainPrefix)).permissions[0]);
  await json(mainPrefix + '/permission', { requestId: perm.id, optionId: 'allow-once' });
  const doneMain = await until(async () => { const s = await json(mainPrefix); return !s.busy && s; });
  assert.equal(doneMain.goal.status, 'complete');

  // Side chat linked to parent, hidden from main /api/sessions list
  const side = await json(mainPrefix + '/side-chats', { title: 'Quick ask' }, 201);
  assert.equal(side.web.sideChatParentId, main.sessionId);
  const mainList = (await json('/api/sessions')).sessions;
  assert.ok(mainList.some(s => s.sessionId === main.sessionId));
  assert.ok(!mainList.some(s => s.sessionId === side.sessionId));
  const sideList = (await json(mainPrefix + '/side-chats')).sessions;
  assert.equal(sideList.length, 1);
  assert.equal(sideList[0].sessionId, side.sessionId);

  // Attention label + batch archive + collections
  const labeled = await json(mainPrefix + '/metadata', { attentionLabel: { emoji: '🔥', text: 'Priority' } });
  assert.deepEqual(labeled.web.attentionLabel, { emoji: '🔥', text: 'Priority' });
  await json('/api/sessions/batch-metadata', { ids: [main.sessionId], archived: true });
  assert.equal((await json(mainPrefix)).web.archived, true);
  await json('/api/sessions/batch-metadata', { ids: [main.sessionId], archived: false });

  const col1 = await json('/api/collections', { action: 'move', name: 'Sprint 1', sessionIds: [main.sessionId] });
  assert.equal(col1.collections.length, 1);
  assert.deepEqual(col1.collections[0].sessionIds, [main.sessionId]);
  const col2 = await json('/api/collections', { action: 'rename', id: col1.folderId, name: 'Sprint A' });
  assert.equal(col2.collections[0].name, 'Sprint A');
  const col3 = await json('/api/collections', { action: 'dissolve', id: col1.folderId });
  assert.equal(col3.collections.length, 0);

  // Subagents reader from brain transcripts
  const subId = 'subagent-0001-abcd';
  await mkdir(path.join(brainDir, main.sessionId, '.system_generated', 'logs'), { recursive: true });
  await mkdir(path.join(brainDir, subId, '.system_generated', 'logs'), { recursive: true });
  await writeFile(
    path.join(brainDir, main.sessionId, '.system_generated', 'logs', 'transcript.jsonl'),
    JSON.stringify({ step_index: 1, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-09T01:00:00Z', content: '{"tool":"invoke_subagent","Role":"Code Researcher","TypeName":"research","conversationId":"' + subId + '"}' }) + '\n',
  );
  await writeFile(
    path.join(brainDir, subId, '.system_generated', 'logs', 'transcript.jsonl'),
    [
      JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-09T01:00:01Z', content: 'Inspect module' }),
      JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-09T01:00:05Z', content: 'Module looks clean.' }),
    ].join('\n') + '\n',
  );
  const subs = await json(mainPrefix + '/subagents');
  assert.equal(subs.subagents.length, 1);
  assert.equal(subs.subagents[0].id, subId);
  assert.equal(subs.subagents[0].status, 'completed');
  const detail = await json(mainPrefix + '/subagents/' + subId);
  assert.equal(detail.entries.length, 2);
  assert.equal(detail.entries[1].text, 'Module looks clean.');

  // Skills & Admin MCP / Plugins config
  const skillsRes = await json('/api/skills?cwd=' + encodeURIComponent(sub));
  assert.deepEqual(skillsRes.skills.map(s => s.name), ['demo-skill', 'global-skill']);

  await json('/api/admin/mcp', { action: 'upsert', name: 'agentmesh', type: 'http', url: 'https://example.test/mcp', headers: { 'X-Client': 'AGY' } });
  const cfg1 = await json('/api/admin/config');
  assert.equal(cfg1.mcpServers.length, 1);
  assert.equal(cfg1.mcpServers[0].name, 'agentmesh');
  assert.deepEqual(cfg1.mcpServers[0].headerKeys, ['X-Client']);
  await json('/api/admin/mcp', { action: 'toggle', name: 'agentmesh', enabled: false });
  assert.equal((await json('/api/admin/config')).mcpServers[0].enabled, false);
  await json('/api/admin/mcp', { action: 'remove', name: 'agentmesh' });
  assert.equal((await json('/api/admin/config')).mcpServers.length, 0);

  await json('/api/admin/plugins', { name: 'swarm', enabled: true });
  assert.equal((await json('/api/admin/config')).plugins[0].enabled, true);

  // Account identity & quota/credits API (never exposes raw tokens)
  const fakeTokenFile = path.join(tmp, 'oauth-token.json');
  await writeFile(fakeTokenFile, JSON.stringify({ token: 'secret-never-expose', auth_method: 'oauth-personal', id_token_email: 'user@example.test' }), { mode: 0o600 });
  const prevTokenEnv = process.env.AGY_OAUTH_TOKEN_FILE;
  process.env.AGY_OAUTH_TOKEN_FILE = fakeTokenFile;
  try {
    const acct = await json('/api/account?refresh=1');
    assert.equal(acct.account.email, 'user@example.test');
    assert.equal(acct.account.authMethod, 'oauth-personal');
    assert.equal(JSON.stringify(acct).includes('secret-never-expose'), false);
    assert.equal(acct.credits.remaining, 42);
    assert.equal(acct.usage.groups.length, 2);
    assert.equal(acct.usage.groups[0].buckets[1].remainingPercent, 78);
  } finally {
    if (prevTokenEnv === undefined) delete process.env.AGY_OAUTH_TOKEN_FILE;
    else process.env.AGY_OAUTH_TOKEN_FILE = prevTokenEnv;
  }

  // Native steer while busy + Goal pause/resume/update + session/fork
  await json(mainPrefix + '/goal', { action: 'set', objective: 'Long objective', startNow: true });
  await until(async () => (await json(mainPrefix)).permissions.length);
  const steered = await json(mainPrefix + '/prompt', { prompt: 'Steer now', steer: true }, 202);
  assert.equal(steered.busy, true);
  assert.equal(steered.goal.status, 'active');
  const paused = await json(mainPrefix + '/goal', { action: 'pause' });
  assert.equal(paused.goal.status, 'paused');
  await until(async () => !(await json(mainPrefix)).busy);
  const resumed = await json(mainPrefix + '/goal', { action: 'resume', objective: 'Updated objective' });
  assert.equal(resumed.goal.status, 'active');
  assert.equal(resumed.goal.objective, 'Updated objective');
  const p2 = await until(async () => (await json(mainPrefix)).permissions[0]);
  await json(mainPrefix + '/permission', { requestId: p2.id, optionId: 'allow-once' });
  await until(async () => !(await json(mainPrefix)).busy);

  // Goal pause while callback is queued must NOT pause queue; queued callback runs immediately.
  await json(mainPrefix + '/goal', { action: 'resume', objective: 'Coordinator goal' });
  await until(async () => (await json(mainPrefix)).permissions.length);
  await json(mainPrefix + '/prompt', { prompt: 'Callback arrived during goal pause', enqueue: true }, 202);
  await json(mainPrefix + '/goal', { action: 'pause' });
  const cbPerm = await until(async () => {
    const s = await json(mainPrefix);
    return s.queuePaused === false && s.permissions.length && s.messages.some(m => m.role === 'user' && m.text === 'Callback arrived during goal pause') && s.permissions[0];
  });
  await json(mainPrefix + '/permission', { requestId: cbPerm.id, optionId: 'allow-once' });
  await until(async () => !(await json(mainPrefix)).busy);

  // Manual cancel still pauses existing queue, but a brand-new queued message arriving while idle wakes it.
  await json(mainPrefix + '/prompt', { prompt: 'Manual cancel turn' }, 202);
  await until(async () => (await json(mainPrefix)).permissions.length);
  await json(mainPrefix + '/prompt', { prompt: 'Old queued turn', enqueue: true }, 202);
  await json(mainPrefix + '/cancel', {});
  const pausedAfterCancel = await until(async () => { const s = await json(mainPrefix); return !s.busy && s; });
  assert.equal(pausedAfterCancel.queuePaused, true);
  assert.equal(pausedAfterCancel.queue.length, 1);
  await json(mainPrefix + '/prompt', { prompt: 'New wake callback while idle', enqueue: true }, 202);
  const wakePerm1 = await until(async () => (await json(mainPrefix)).permissions[0]);
  await json(mainPrefix + '/permission', { requestId: wakePerm1.id, optionId: 'allow-once' });
  const wakePerm2 = await until(async () => {
    const s = await json(mainPrefix);
    return s.messages.some(m => m.role === 'user' && m.text === 'New wake callback while idle') && s.permissions[0];
  });
  await json(mainPrefix + '/permission', { requestId: wakePerm2.id, optionId: 'allow-once' });
  await until(async () => !(await json(mainPrefix)).busy);

  const forked = await json(mainPrefix + '/fork', {}, 201);
  assert.notEqual(forked.sessionId, main.sessionId);
  assert.equal(forked.supportsFork, true);

  // Edit & rerun from an earlier user message: branches with prior history only and starts revised prompt
  const mainSnapForEdit = await json(mainPrefix);
  const userMsgs = mainSnapForEdit.messages.filter(m => m.role === 'user');
  assert.ok(userMsgs.length >= 2);
  const secondUser = userMsgs[1];
  const rerun = await json(mainPrefix + '/edit-rerun', { messageId: secondUser.id, prompt: 'Revised second prompt' }, 201);
  assert.notEqual(rerun.sessionId, main.sessionId);
  assert.equal(rerun.busy, true);
  assert.equal(rerun.handoff?.sourceId, main.sessionId);
  assert.equal(rerun.handoff?.sourceKind, 'agy');
  assert.ok((rerun.handoff?.count ?? 0) >= 1);
  const rerunPrefix = '/api/sessions/' + encodeURIComponent(rerun.sessionId);
  const rerunPerm = await until(async () => (await json(rerunPrefix)).permissions[0]);
  await json(rerunPrefix + '/permission', { requestId: rerunPerm.id, optionId: 'allow-once' });
  const doneRerun = await until(async () => { const s = await json(rerunPrefix); return !s.busy && s; });
  assert.ok(doneRerun.messages.some(m => m.role === 'user' && m.text === 'Revised second prompt'));
  const rerunHistory = await json(rerunPrefix + '/handoff');
  assert.ok(rerunHistory.messages.length >= 1);
  assert.ok(!rerunHistory.messages.some(m => m.text === secondUser.text));

  // Edit & rerun in 'replace' mode: drops messages from that point onward, keeps title/pin/collection, retires old session
  await json(rerunPrefix + '/metadata', { title: 'Keep My Title', pinned: true });
  const colBefore = await json('/api/collections', { action: 'move', name: 'Replace Test', sessionIds: [rerun.sessionId] });
  const rerunSnapForReplace = await json(rerunPrefix);
  const rerunUser = rerunSnapForReplace.messages.find(m => m.role === 'user');
  const replaced = await json(rerunPrefix + '/edit-rerun', {
    messageId: rerunUser.id,
    prompt: 'Replaced in-place prompt',
    mode: 'replace',
  }, 201);
  assert.equal(replaced.replacedSessionId, rerun.sessionId);
  assert.equal(replaced.web?.title, 'Keep My Title');
  assert.equal(replaced.web?.pinned, true);
  assert.equal(replaced.busy, true);
  // Old session is retired and replaced in collections
  await json(rerunPrefix, undefined, 404);
  const colsAfter = (await json('/api/collections')).collections;
  const folderAfter = colsAfter.find(c => c.id === colBefore.folderId);
  assert.ok(folderAfter?.sessionIds.includes(replaced.sessionId));
  assert.ok(!folderAfter?.sessionIds.includes(rerun.sessionId));
  const repPrefix = '/api/sessions/' + encodeURIComponent(replaced.sessionId);
  const repPerm = await until(async () => (await json(repPrefix)).permissions[0]);
  await json(repPrefix + '/permission', { requestId: repPerm.id, optionId: 'allow-once' });
  await until(async () => !(await json(repPrefix)).busy);
  await json('/api/collections', { action: 'dissolve', id: colBefore.folderId });

  // Conditional open (?since / body.since) + SSE event:sync zero-bloat reconnect
  const fullSnap = await json(mainPrefix + '/open', {});
  const unchanged = await json(mainPrefix + '/open', { since: fullSnap.revision });
  assert.equal(unchanged.unchanged, true);
  assert.equal(unchanged.revision, fullSnap.revision);

  const sseAbort = new AbortController();
  const sseRes = await fetch(base + mainPrefix + '/stream?since=' + fullSnap.revision, {
    headers: { 'x-codexweb-agy-gateway': secret },
    signal: sseAbort.signal,
  });
  assert.equal(sseRes.status, 200);
  const reader = sseRes.body.getReader();
  const { value: firstChunk } = await reader.read();
  const firstFrame = new TextDecoder().decode(firstChunk);
  sseAbort.abort();
  assert.ok(firstFrame.startsWith('event: sync\n'), 'expected lightweight event: sync, got: ' + firstFrame);

  // Cached /api/sessions list + instant /api/status when ACP is already initialized
  const t0 = performance.now();
  const fastStatus = await json('/api/status');
  const fastList = await json('/api/sessions');
  const dt = performance.now() - t0;
  assert.equal(fastStatus.authenticated, true);
  assert.ok(fastList.sessions.length >= 1);
  assert.ok(dt < 500, `expected cached status+list < 500ms, got ${dt.toFixed(1)}ms`);
});
