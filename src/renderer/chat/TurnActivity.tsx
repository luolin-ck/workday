import { memo, useState, type ReactNode } from 'react';
import type { WorkArtifact, WorkSession } from '../../shared/cowork';
import { COMFY_MODEL } from '../../shared/comfy';
import { messageModel } from '../../shared/chat-history';
import type { Message, MessageActivity, ToolCall } from '../../shared/types';
import { Icon, type IconName } from '../shared/icons';
import { MessageBody } from './ChatMessageContent';

const actions: Record<string, [IconName, string]> = {
  workday_skill_read: ['folder', '读取技能文件'],
  workday_skill_run: ['terminal', '运行脚本'],
  workday_time: ['alarm-clock', '查询本地时间'],
  workday_ask_user: ['info', '询问用户'],
  workday_read_link: ['globe', '读取网页文字'],
  workday_tasks_list: ['calendar-clock', '查询待办'],
  workday_schedule_create: ['calendar-clock', '创建定时任务'],
  workday_dingtalk_read: ['folder', '读取钉钉文档'],
  workday_knowledge: ['library-big', '查询知识库'],
  workday_plan_update: ['check', '更新计划'],
  workday_artifact_write: ['folder', '保存文件'],
  workday_artifact_read: ['folder', '读取文件'],
  workday_artifact_validate: ['check', '校验文件'],
  workday_media_generate: ['image', '生成图片'],
  workday_component_read: ['puzzle', '读取组件资料'],
  workday_component_propose: ['puzzle', '准备组件草案'],
  workday_harness_read: ['brain', '读取工作流程'],
  workday_harness_write: ['brain', '更新工作流程']
};

function fields(value: string | undefined): Record<string, unknown> {
  try {
    const data = JSON.parse(value ?? '');
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch { /* Older tools may return plain text. */ }
  return {};
}

function toolAction(tool: ToolCall): [IconName, string] {
  if (tool.name === 'workday_browser') {
    const labels: Record<string, string> = {
      observe: '查看网页', screenshot: '截取页面', navigate: '打开网页', click: '点击页面控件',
      type: '在页面输入', press: '发送按键', scroll: '滚动页面', back: '返回上一页', forward: '前往下一页', reload: '刷新页面'
    };
    const action = fields(tool.arguments).action;
    return ['globe', typeof action === 'string' && Object.hasOwn(labels, action) ? labels[action] : '操作浏览器'];
  }
  if (tool.kind === 'project' || ['workday_project_read','workday_project','workday-project'].includes(tool.name)) {
    const op = fields(tool.arguments).operation;
    const action = op === 'propose' ? '准备文件修改草案' : op === 'list' ? '查看项目目录' : op === 'search' ? '搜索项目文件' : '读取项目文件';
    return ['folder', action];
  }
  return actions[tool.name] ?? ['puzzle', '调用 ' + (tool.capabilityName || tool.name)];
}

export function ActivityDots() {
  return <span className="chat-bottom-dots" aria-hidden="true"><span /><span /><span /></span>;
}

function isMediaTool(tool: ToolCall) {
  return tool.kind === 'media' || tool.name === 'workday_media_generate';
}

const ToolActivity = memo(function ToolActivity({ tool, running, waitingApproval }: { tool: ToolCall; running: boolean; waitingApproval:boolean }) {
  const [open, setOpen] = useState(false);
  const [icon, action] = toolAction(tool);
  const result = tool.status === 'success' && (tool.kind === 'project' || tool.name === 'workday_schedule_create') ? fields(tool.result) : {};
  const status = result.error ? 'failed' : tool.status === 'running' && !running ? 'unknown' : tool.status;
  let label = status === 'running' ? '正在' + action : status === 'success' ? '已' + action :
    status === 'failed' ? action + '失败' : status === 'unknown' ? action + ' · 结果待核实' : action + ' · 已提交';
  if(tool.name==='workday_read_link'&&status==='waiting_user')label='等待网页登录';
  if(tool.name==='workday_read_link'&&status==='skipped')label='已跳过网页读取';
  if (!tool.name) label = '工具记录';
  if(tool.name==='workday_read_link'&&status==='failed'){
    const receipt=fields(tool.result),reason=receipt.error as {message?:unknown}|undefined;
    if(receipt.applied===false&&typeof reason?.message==='string')label=action+'失败 · '+reason.message.slice(0,300);
  }
  if (status === 'running' && waitingApproval && tool.name === 'workday_skill_run') label='等待你确认运行脚本';
  if (status === 'running' && isMediaTool(tool) && tool.result?.trim()) label = tool.result.trim().split('\n').at(-1)!;
  if (tool.name === 'workday_schedule_create' && status === 'success' && typeof result.name === 'string')
    label = (result.enabled === false ? '已保存定时任务（已暂停）' : label) + ' · ' + result.name;
  return <details className="turn-activity tool-result" data-status={status} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{status === 'running' ? <ActivityDots /> : <Icon name={icon} size="sm" />}<span aria-live={status === 'running' ? 'polite' : undefined}>{label}</span><Icon name="chevron-right" size="xs" className="activity-chevron" /></summary>
    {open && <div className="activity-detail">
      <code>{tool.capabilityName || tool.name}</code>
      <pre>{tool.name === 'workday_browser' || tool.name === 'workday_read_link' ? label : tool.result ?? tool.arguments}</pre>
    </div>}
  </details>;
});

type ReplyFiles = { artifacts?: WorkArtifact[]; archived?: boolean };
const ReplyText = memo(function ReplyText({ text, streaming, media, artifacts, archived }: ReplyFiles & {
  text: string; streaming: boolean; media?:Message['media'];
}) {
  return <MessageBody message={{ role: 'assistant', content: text, media }} streaming={streaming} artifacts={artifacts} archived={archived} />;
});

function PublicActivity({ activity, running }: { activity:MessageActivity; running:boolean }) {
  if (activity.kind === 'compaction') {
    const active = running && activity.status === 'running';
    return <div className="turn-activity model-activity-line" role="status">
      {active ? <ActivityDots/> : <Icon name="folder" size="sm"/>}
      <span>{active ? '正在压缩上下文' : activity.status === 'complete' ? '已压缩上下文' : '上下文压缩未确认完成'}</span>
    </div>;
  }
  return <div className={activity.kind === 'summary' ? 'model-summary' : 'model-commentary'}
    data-active={running && activity.status === 'running' || undefined}>
    <span className="model-activity-text">{activity.text}</span>
  </div>;
}

export function ReplyFlow({ message, artifacts, archived, streaming = false, running = message.status === 'running', waitingApproval = false }: ReplyFiles & {
  message: Message; streaming?: boolean; running?: boolean; waitingApproval?:boolean;
}) {
  const calls = new Map(message.toolCalls?.map(tool => [tool.id, tool]));
  const parts = message.parts ?? [];
  const boundary = parts.map(part => part.type).lastIndexOf('tool');
  const before:ReactNode[] = [], live:ReactNode[] = [];
  let toolCount = 0;
  function addTool(tool:ToolCall) {
    const row = <ToolActivity key={'tool-' + tool.id} tool={tool} running={running} waitingApproval={waitingApproval} />;
    if ((tool.status === 'running' && running) || tool.status === 'waiting_user') live.push(row);
    else {
      before.push(row);
      toolCount++;
    }
  }

  // Earlier messages may include receipts without positions in the stream.
  const anchored = new Set(parts.flatMap(part => part.type === 'tool' ? [part.id] : []));
  for (const tool of calls.values()) if (!anchored.has(tool.id)) addTool(tool);

  // The final content is what the model returned and what Copy will use. While
  // streaming, only the text after the last tool belongs to the current answer.
  const texts = parts.filter(part => part.type === 'text');
  const accepted = message.status === 'complete' && !!message.content;
  const allTextIsAnswer = accepted && texts.map(part => part.text).join('') === message.content;
  let tail = '';
  for (const [index, part] of parts.entries()) {
    if (part.type === 'tool') {
      const tool = calls.get(part.id);
      if (tool) addTool(tool);
      calls.delete(part.id);
    } else if (part.type === 'activity') {
      const { activity } = part;
      const row = <PublicActivity key={'activity-' + activity.id} activity={activity} running={running}/>;
      if (running && ((activity.kind === 'compaction' && activity.status === 'running')
        || (activity.kind === 'commentary' && index === parts.length - 1))) live.push(row);
      else before.push(row);
    } else if (index > boundary) {
      tail += part.text;
    } else if (!allTextIsAnswer && part.text.trim() && (!accepted || part.text !== message.content)) {
      before.push(<div key={'note-' + index} className="model-activity-text">{part.text}</div>);
    }
  }
  const answer = accepted || !texts.length ? message.content : tail;
  const singleTool = before.length === 1 && toolCount === 1;
  return <div className="reply-flow">
    {singleTool ? before : before.length > 0 && <details className="turn-activity reply-process">
      <summary>
        <Icon name="history" size="sm"/>
        <span>执行过程</span>
        {toolCount > 0 && <span className="activity-count">{toolCount} 次工具调用</span>}
        <Icon name="chevron-right" size="xs" className="activity-chevron"/>
      </summary>
      <div className="activity-log">{before}</div>
    </details>}
    {live}
    {answer && <ReplyText text={answer} media={message.media} artifacts={artifacts} archived={archived} streaming={streaming} />}
  </div>;
}

export function WorkPlan({ work }: { work: WorkSession }) {
  const steps = work.plan;
  if (!steps?.length) return null;
  const completed = steps.filter(step => step.status === 'completed').length;
  return <details className="turn-activity work-plan">
    <summary><Icon name="check" size="sm" /><span>执行计划 · 已完成 {completed}/{steps.length}</span><Icon name="chevron-right" size="xs" className="activity-chevron" /></summary>
    <ul className="activity-detail">{steps.map(step => <li key={step.id}>
      <span>{step.title}</span><small>{step.status === 'completed' ? '已完成' : step.status === 'pending' ? '待处理' : work.status === 'running' ? '进行中' : '未完成'}</small>
    </li>)}</ul>
  </details>;
}

export function replyStatus(message: Message, work?: WorkSession) {
  if (work) {
    if(work.canResumeTimeLimit)return {label:'回复未完成',reason:'进度已保存，可从上次完成的步骤继续。',status:'paused' as const};
    if (work.status === 'budget_exhausted') return {label:'回复未完成',status:'interrupted'};
    const labels = {paused:'已暂停',waiting_user:'等待你补充',interrupted:'执行中断',stopped:'已停止',failed:'执行失败'};
    if (work.status !== 'running' && work.status !== 'completed')
      return {label:labels[work.status], reason:work.stopReason ?? message.error, status:work.status};
  }
  if (message.status === 'failed' && ['模型调用已达到工作或节点预算','工具调用批次超过工作剩余预算','工作时长预算已用完','工作已达到总时限'].includes(message.error ?? ''))
    return {label:'回复未完成',status:'interrupted'};
  const comfy=messageModel(message)?.sourceId===COMFY_MODEL.sourceId;
  if (message.status === 'failed') return {label:comfy?'ComfyUI 运行失败':'回复失败',reason:message.error,status:message.status};
  if (message.status === 'waiting_user') return {label:'等待回答',status:message.status};
  if (message.status === 'cancelled') return {label:'已停止',reason:message.error,status:message.status};
  if (message.status === 'running' || work?.status === 'running') {
    if (comfy) return {label:'正在运行 ComfyUI 工作流',status:'running',phase:'waiting'};
    if (message.toolCalls?.some(tool => tool.status === 'running')) return;
    const snapshot = message.snapshot as {mediaTool?: boolean; continuationPrefix?: string} | undefined;
    if (message.status === 'running' && message.imageJobId && !snapshot?.mediaTool && !message.toolCalls?.some(isMediaTool)) {
      return {label:message.content.trim().split('\n').at(-1) || '正在准备图片', status:'running', phase:'image'};
    }
    const step = work?.plan?.find(step => step.status === 'running');
    const event = work?.events.at(-1);
    const stage = event?.type === 'verification' ? '正在校验交付结果…' :
      event?.type === 'node_started' && event.message === '独立评审开始' ? '正在评审…' : undefined;
    if (stage) return {label:stage,status:'running',phase:'waiting'};
    const lastPart = message.parts?.at(-1);
    if(lastPart?.type==='activity'&&lastPart.activity.kind==='compaction'&&lastPart.activity.status==='running')return;
    const text = lastPart ? (lastPart.type === 'text' ? lastPart.text : '') : message.content;
    if (message.status === 'running' && text.trim() && message.content !== snapshot?.continuationPrefix)
      return {label:'正在回复',status:'running',phase:'streaming'};
    return {label:step?.title || '正在等待回复',status:'running',phase:'waiting'};
  }
}
