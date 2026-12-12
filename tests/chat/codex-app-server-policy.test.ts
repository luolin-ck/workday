import {describe, expect, it} from 'vitest';
import {filterTools, validateResponseEvent} from '../../src/main/chat/codex-app-server-policy';

const allowed = {type:'function',name:'workday_tool',parameters:{type:'object'}};

describe('the boundary between the model source and local Codex tools', () => {
  it('sends only the WorkDay function even if Codex offered native commands', () => {
    const tools = [{type:'function',name:'exec_command'},allowed,{type:'web_search'},{type:'namespace',name:'plugins'}];
    expect(filterTools(tools,true)).toEqual([allowed]);
    expect(filterTools(tools,false)).toEqual([]);
  });

  it('rejects native actions even when the provider returns one without being asked', () => {
    for (const item of [
      {type:'function_call',name:'exec_command',arguments:'{}'},
      {type:'function_call',name:'workday_tool',namespace:'unsafe'},
      {type:'custom_tool_call',name:'apply_patch'}, {type:'computer_call'},
      {type:'local_shell_call'}, {type:'mcp_call'}, {type:'web_search_call'},
    ]) {
      expect(()=>validateResponseEvent({type:'response.output_item.done',item},true)).toThrow();
      expect(()=>validateResponseEvent({type:'response.completed',response:{output:[item]}},true)).toThrow();
    }
    expect(()=>validateResponseEvent({type:'response.function_call_arguments.done',name:'exec_command',arguments:'{}'},true)).toThrow();
    expect(()=>validateResponseEvent({type:'response.function_call_arguments.delta',delta:'{}'},false)).toThrow();
    const call = {type:'function_call',name:'workday_tool',call_id:'c1',arguments:'{}'};
    expect(()=>validateResponseEvent({type:'response.output_item.added',item:call},false)).toThrow();
    expect(()=>validateResponseEvent({type:'response.output_item.added',item:call},true)).not.toThrow();
  });
});
