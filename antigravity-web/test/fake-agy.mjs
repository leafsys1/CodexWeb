#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
const root = process.env.FAKE_AGY_DIR;
if (!root) process.exit(1);
const authFile = path.join(root, 'authenticated');
const historyFile = path.join(root, 'history.json');
const lines = readline.createInterface({ input: process.stdin });
if (process.argv.includes('-p')) {
  const prompt = process.argv[process.argv.indexOf('-p') + 1] || '';
  if (prompt === '/usage') {
    console.log(JSON.stringify({
      conversation_id: '', status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          description: 'Fixture quota description',
          groups: [
            {
              name: 'Gemini Models',
              description: 'Gemini 4 Neon, Gemini 4 Carbon',
              buckets: [
                { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.92, reset_time: '2026-12-15T21:00:00Z' },
                { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.78, reset_time: '2026-12-09T12:00:00Z' },
              ],
            },
            {
              name: 'Claude and GPT models',
              description: 'Claude Opus 5.5, Claude Sonnet 5.5',
              buckets: [
                { id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 1 },
                { id: '3p-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.95 },
              ],
            },
          ],
        },
      },
    }));
    process.exit(0);
  }
  if (prompt === '/credits') {
    console.log(JSON.stringify({
      conversation_id: '', status: 'SUCCESS',
      command: { name: 'credits', data: { remaining_credits: 42 } },
    }));
    process.exit(0);
  }
}
if (process.argv.includes('--login')) {
  console.log('Open this link in a browser to log in with Google:');
  console.log('https://accounts.google.com/o/oauth2/auth?client_id=fake-test&redirect_uri=https%3A%2F%2Fexample.invalid%2Fcallback&state=dummy');
  console.log('Then paste the authorization code, or the full URL of the page you land on, and press Enter:');
  lines.once('line', line => {
    if (line === 'test-code') { fs.writeFileSync(authFile, 'fake-yes'); process.exit(0); }
    process.exit(1);
  });
} else {
  fs.writeFileSync(path.join(root, 'launch-args.json'), JSON.stringify(process.argv.slice(2)));
  let history = fs.existsSync(historyFile) ? JSON.parse(fs.readFileSync(historyFile,'utf8')) : [];
  const configs = new Map();
  const permissions = new Map();
  let counter = 100;
  const modes = ['default','accept-edits','plan'];
  const modelOptions = ['model-current-alpha','model-current-beta'];
  const commands = [
    {name:'fixture',description:'Fixture command'},
    {name:'goal',description:'Run a goal'},
    {name:'compact',description:'Compact context'},
  ];
  const options = id => configs.get(id) || [
    { id:'model', name:'Model', category:'model', type:'select', currentValue:modelOptions[0], options:modelOptions.map(value=>({value,name:value})) },
    { id:'mode', name:'Mode', category:'mode', type:'select', currentValue:'default', options:modes.map(value=>({value,name:value})) },
    { id:'thought_level', name:'Thinking level', category:'thought_level', type:'select', currentValue:'medium', options:['low','medium','high','xhigh','max'].map(value=>({value,name:value})) }
  ];
  const send = message => process.stdout.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n');
  const result = (id,payload) => send({id,result:payload});
  const error = (id,code,message) => send({id,error:{code,message}});
  const update = (sessionId,update) => send({method:'session/update',params:{sessionId,update}});
  const save = () => fs.writeFileSync(historyFile, JSON.stringify(history));
  lines.on('line', line => {
    const msg = JSON.parse(line);
    const { id, method, params = {} } = msg;
    if (!method) {
      const pending = permissions.get(id);
      if (!pending) return;
      permissions.delete(id);
      const granted = msg.result?.outcome?.optionId === 'allow-once';
      update(pending.sessionId,{sessionUpdate:'tool_call_update',toolCallId:'tool-1',status:granted?'completed':'failed'});
      update(pending.sessionId,{sessionUpdate:'agent_message_chunk',messageId:'a1',content:{type:'text',text:'Hello, '}});
      setTimeout(() => {
        update(pending.sessionId,{sessionUpdate:'agent_message_chunk',messageId:'a1',content:{type:'text',text:granted?'approved.':'denied.'}});
        const item = history.find(x=>x.sessionId===pending.sessionId);
        item.history.push({role:'user',text:pending.prompt},{role:'assistant',text:granted?'Hello, approved.':'Hello, denied.'}); save();
        result(pending.id,{stopReason:'end_turn'});
      },30);
      return;
    }
    if (method === 'initialize') return result(id,{protocolVersion:1,agentInfo:{version:'1.5.27-fixture'},
      agentCapabilities:{loadSession:true,promptCapabilities:{image:true,embeddedContext:true},sessionCapabilities:{list:{},fork:{}}}});
    if (!fs.existsSync(authFile)) return error(id,-32000,'Authentication required');
    if (method === 'session/list') return result(id,{sessions:history.filter(item => item.history.length)
      .map(({history,...item})=>({...item,cwd:pathToFileURL(item.cwd).pathname}))});
    if (method === 'session/fork') {
      const source = history.find(x => x.sessionId === params.sessionId);
      const sessionId = 'fixture-' + (history.length + 1);
      history.push({ sessionId, cwd: params.cwd || source?.cwd, title: (source?.title || 'Fixture') + ' fork', updatedAt: new Date().toISOString(), history: [...(source?.history || [])] }); save();
      const configOptions = options(sessionId); configs.set(sessionId, configOptions);
      update(sessionId, { sessionUpdate: 'available_commands_update', availableCommands: commands });
      return result(id, { sessionId, configOptions });
    }
    if (method === 'session/new') {
      const sessionId = 'fixture-'+(history.length+1);
      history.push({sessionId,cwd:params.cwd,title:'Fixture conversation',updatedAt:new Date().toISOString(),history:[]}); save();
      const configOptions = options(sessionId); configs.set(sessionId,configOptions);
      update(sessionId,{sessionUpdate:'available_commands_update',availableCommands:commands});
      return result(id,{sessionId,configOptions});
    }
    if (method === 'session/load') {
      const item = history.find(x=>x.sessionId===params.sessionId);
      if (!item) return error(id,-32602,'Unknown session');
      for (const [index,entry] of item.history.entries()) update(params.sessionId,{sessionUpdate:entry.role==='user'?'user_message_chunk':'agent_message_chunk',messageId:'h'+index,content:{type:'text',text:entry.text}});
      update(params.sessionId,{sessionUpdate:'available_commands_update',availableCommands:commands});
      return result(id,{configOptions:options(params.sessionId)});
    }
    if (method === 'session/set_config_option') {
      const list = options(params.sessionId); const opt = list.find(o=>o.id===params.configId);
      if (!opt || !opt.options.some(o=>o.value===params.value)) return error(id,-32602,'Unknown config');
      opt.currentValue=params.value; configs.set(params.sessionId,list);
      return result(id,{configOptions:list});
    }
    if (method === 'session/prompt') {
      fs.writeFileSync(path.join(root, 'prompt-blocks.json'), JSON.stringify(params.prompt));
      const sessionId=params.sessionId;
      // Simulate real agy acp 1.5.27 handoff when a concurrent steer prompt arrives during an active turn
      for (const [key, pending] of permissions) {
        if (pending.sessionId === sessionId) {
          permissions.delete(key);
          result(pending.id, { stopReason: 'end_turn' });
        }
      }
      if (params.prompt[0]?.text === '/compact') {
        update(sessionId,{sessionUpdate:'usage_update',used:32,size:1024});
        return result(id,{stopReason:'end_turn'});
      }
      const toolCall={toolCallId:'tool-1',title:'Fixture operation',kind:'read',status:'pending',rawInput:{file:'test.txt'}};
      update(sessionId,{sessionUpdate:'tool_call',...toolCall});
      const permissionId=++counter;
      const prompt = params.prompt.map(block => block.type === 'image'
        ? 'Image received: ' + block.mimeType + ' (' + Buffer.from(block.data, 'base64').length + ')'
        : block.text).join('\n');
      permissions.set(permissionId,{id,sessionId,prompt});
      update(sessionId,{sessionUpdate:'usage_update',used:128,size:1024});
      return send({method:'session/request_permission',id:permissionId,params:{sessionId,toolCall,options:[{optionId:'allow-once',name:'Allow once',kind:'allow_once'},{optionId:'reject-once',name:'Reject once',kind:'reject_once'}]}});
    }
    if (method === 'session/cancel') {
      for (const [key,pending] of permissions) {
        if (pending.sessionId===params.sessionId) { permissions.delete(key); result(pending.id,{stopReason:'cancelled'}); }
      }
      return;
    }
    error(id,-32601,'Unsupported test method');
  });
}
