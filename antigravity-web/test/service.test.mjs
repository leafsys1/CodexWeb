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
  assert.deepEqual(stoppedGoal.goal,{objective,status:'stopped'});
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
  assert.equal(loaded.commands.some(command=>command.name==='goal'),true);
  assert.deepEqual(loaded.goal,{objective,status:'complete'});
  await json(prefix+'/prompt',{prompt:'/compact'},202);
  const compacted=await until(async()=>{const state=await json(prefix);return !state.busy&&state;});
  assert.deepEqual(compacted.usage,{used:32,size:1024});
  assert.deepEqual((await json('/api/sessions',{cwd:sub,title:'   '},201)).web,{});
  assert.deepEqual(await json(prefix+'/delete',{}),{deleted:created.sessionId});
  assert.deepEqual(await json(prefix+'/open',{},404),{error:{code:'session_not_found'}});
  await stop();
  await start();
  assert.ok(!(await json('/api/sessions')).sessions.some(s=>s.sessionId===created.sessionId));
  assert.deepEqual(await json(prefix+'/delete',{}),{deleted:created.sessionId});
  assert.ok(JSON.parse(await readFile(path.join(tmp,'history.json'),'utf8')).find(s=>s.sessionId===created.sessionId).history.length);
  await json('/api/login/start',{});
  await json(prefix,undefined,404);
  await json('/api/login/cancel',{});
});
