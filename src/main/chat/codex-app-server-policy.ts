import {requireThat} from '../validation';

export const WORKDAY_TOOL = 'workday_tool';
export const TOOL_DENIED = '模型源请求了本次 WorkDay 对话没有授权的工具';
type WireObject = Record<string, any>;
const object = (value:unknown):value is WireObject => typeof value === 'object' && value !== null && !Array.isArray(value);

export function filterTools(tools:unknown[], enabled:boolean) {
  return enabled ? tools.filter(tool=>object(tool) && tool.type==='function' && tool.name===WORKDAY_TOOL && !tool.namespace) : [];
}

function allowItem(item:unknown, enabled:boolean) {
  requireThat(object(item), 'Responses 返回了无效的输出项', 'REMOTE');
  if(item.type==='message'){
    requireThat(item.role==='assistant' && Array.isArray(item.content) && item.content.every(part=>object(part) && ['output_text','refusal'].includes(part.type)), TOOL_DENIED,'PERMISSION');
    return;
  }
  if(item.type==='reasoning' || item.type==='compaction') return;
  requireThat(enabled && item.type==='function_call' && item.name===WORKDAY_TOOL && !item.namespace, TOOL_DENIED,'PERMISSION');
}

/** An untrusted provider may emit an executable item that was never advertised. */
export function validateResponseEvent(event:unknown, enabled:boolean): asserts event is WireObject {
  requireThat(object(event) && typeof event.type==='string', 'Responses 事件格式无效','REMOTE');
  if(event.type==='response.output_item.added' || event.type==='response.output_item.done') allowItem(event.item,enabled);
  if(object(event.response) && event.response.output !== undefined){
    requireThat(Array.isArray(event.response.output),'Responses 输出列表无效','REMOTE');
    for(const item of event.response.output)allowItem(item,enabled);
  }
  if(event.type.startsWith('response.function_call_arguments.')){
    requireThat(enabled && (!event.name || event.name===WORKDAY_TOOL) && !event.namespace, TOOL_DENIED,'PERMISSION');
    return;
  }
  requireThat(/^(?:error|response\.(?:created|queued|in_progress|completed|incomplete|failed|output_item\.(?:added|done)|content_part\.(?:added|done)|output_text\.(?:delta|done|annotation\.added)|refusal\.(?:delta|done)|reasoning_(?:summary_(?:part|text)|text)\.(?:added|delta|done)))$/.test(event.type), TOOL_DENIED,'PERMISSION');
}
