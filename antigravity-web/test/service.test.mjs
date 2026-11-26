import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { JsonLines, configOptions } from '../acp.mjs';
import { extractGoogleAuthorizationUrl } from '../login.mjs';
import { makeServer } from '../server.mjs';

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
test('gateway, OAuth, live ACP configs, explicit permission, SSE, native history, account reset', async t => {
  const tmp = await mkdtemp(path.join(tmpdir(),'agy-web-fixture-'));
  const work = path.join(tmp,'workspace'), sub = path.join(work,'project'), gatewayFile=path.join(tmp,'gateway.key');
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
  assert.equal((await request('/api/login/start',{}, {origin:'https://different.test'})).status,403);
  assert.equal((await request('/api/login/start',{}, {noOrigin:true})).status,403);
  assert.equal((await request('/')).status,200);
  assert.equal((await request('/api/health')).status,200);
  assert.equal((await json('/api/status')).authenticated,false);
  assert.deepEqual((await json('/api/workspaces')).directories,[{name:'project',path:sub}]);
  await json('/api/workspaces?path='+encodeURIComponent(path.join(work,'outside')),undefined,403);
  assert.equal((await json('/api/login/start',{})).state,'starting');
  const pending=await until(async()=>{const result=await json('/api/login');return result.state==='awaiting_code'&&result;});
  assert.match(pending.authorizationUrl,/^https:\/\/accounts\.google\.com\//);
  assert.equal((await json('/api/login/code',{code:'test-code'})).state,'verifying');
  const complete=await until(async()=>{const result=await json('/api/login');return result.state==='complete'&&result;});
  assert.equal(complete.authorizationUrl,null);
  assert.equal((await json('/api/status')).authenticated,true);
  await json('/api/sessions',{cwd:tmp},403);
  const created=await json('/api/sessions',{cwd:sub},201);
  assert.equal(created.configOptions.find(x=>x.id==='model').currentValue,'model-current-alpha');
  const prefix='/api/sessions/'+encodeURIComponent(created.sessionId);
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
  const permission=blocked.permissions[0];
  assert.equal(permission.tool.input.file,'test.txt');
  await json(prefix+'/permission',{requestId:permission.id,optionId:'automatic-approval'},400);
  await json(prefix+'/permission',{requestId:permission.id,optionId:'allow-once'});
  const finished=await until(async()=>{const result=await json(prefix);return !result.busy&&result;});
  assert.equal(finished.messages.find(x=>x.role==='assistant').text,'Hello, approved.');
  assert.equal(finished.stopReason,'end_turn');
  const streamed=await Promise.race([reader.read(),delay(2000).then(()=>{throw new Error('SSE timeout')})]);
  assert.match(Buffer.from(streamed.value).toString(),/event: state/);
  controller.abort();
  await reader.cancel().catch(()=>{});
  await stop();
  await start();
  assert.equal((await json('/api/status')).authenticated,true);
  assert.equal((await json('/api/sessions')).sessions[0].sessionId,created.sessionId);
  const loaded=await json(prefix+'/open',{});
  assert.equal(loaded.loading,false);
  assert.equal(loaded.messages.at(-1).text,'Hello, approved.');
  await json('/api/login/start',{});
  await json(prefix,undefined,404);
  await json('/api/login/cancel',{});
});
