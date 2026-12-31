import { memo, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { WorkArtifact, WorkSession } from '../../shared/cowork';
import type { Message, MessageActivity, ToolCall } from '../../shared/types';
import { Icon, type IconName } from '../shared/icons';
import { MessageBody } from './ChatMessageContent';

const actions: Record<string, [IconName, string]> = {
  workday_skill_read: ['skill', '读取技能文件'],
  workday_skill_run: ['skill', '运行脚本'],
  workday_time: ['alarm-clock', '查询本地时间'],
  workday_ask_user: ['info', '询问用户'],
  workday_read_link: ['globe', '读取网页文字'],
  workday_web_search: ['globe', '搜索网页'],
  workday_web_read: ['globe', '读取公开网页'],
  workday_tasks_list: ['calendar-clock', '查询待办'],
  workday_meeting_create: ['presentation', '创建会议'],
  workday_schedule_create: ['calendar-clock', '创建定时任务'],
  workday_dingtalk_read: ['folder', '读取钉钉文档'],
  workday_attachment_read: ['folder', '读取本地附件'],
  workday_knowledge: ['library-big', '查询知识库'],
  workday_plan_update: ['list-checks', '更新计划'],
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
  if (tool.name === 'workday_desktop') {
    const labels: Record<string,string> = {observe:'读取窗口内容',readText:'识别窗口文字',screenshot:'分享窗口画面',click:'点击窗口控件',scroll:'滚动窗口',guide:'标出窗口位置',locate:'核对并点击窗口控件',search:'填写窗口搜索框'};
    const action = fields(tool.arguments).action;
    return ['browser-window',typeof action==='string' && Object.hasOwn(labels,action) ? labels[action] : '操作应用窗口'];
  }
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
  return actions[tool.name] ?? [tool.mcpId ? 'mcp' : 'puzzle', '调用 ' + (tool.capabilityName || tool.name)];
}

export function ActivityPulse() {
  return <Icon name="activity" size="md" className="activity-pulse"/>;
}

function isMediaTool(tool: ToolCall) {
  return tool.kind === 'media' || tool.name === 'workday_media_generate';
}

const ToolActivity = memo(function ToolActivity({ tool, running, waitingApproval }: { tool: ToolCall; running: boolean; waitingApproval:boolean }) {
  const [open, setOpen] = useState(false);
  const [icon, action] = toolAction(tool);
  const result = tool.status === 'success' && (tool.kind === 'project' || tool.name === 'workday_schedule_create' || tool.name === 'workday_meeting_create' || tool.name === 'workday_desktop') ? fields(tool.result) : {};
  const status = tool.name==='workday_desktop' && result.status==='unknown' ? 'unknown' : result.error ? 'failed' : tool.status === 'running' && !running ? 'unknown' : tool.status;
  let label = status === 'running' ? '正在' + action : status === 'success' ? '已' + action :
    status === 'failed' ? action + '失败' : status === 'unknown' ? action + ' · 结果待核实' : action + ' · 已提交';
  if(tool.name==='workday_read_link'&&status==='waiting_user')label='等待网页登录';
  if(tool.name==='workday_read_link'&&status==='skipped')label='已跳过网页读取';
  if (!tool.name) label = '工具记录';
  const web=tool.name==='workday_read_link'||tool.name==='workday_web_search'||tool.name==='workday_web_read';
  if(tool.name==='workday_web_read'&&status==='success'&&fields(tool.result).needsBrowser===true)
    label='需在浏览器中继续读取';
  const privateRead=web||tool.name==='workday_desktop'||tool.name==='workday_dingtalk_read'||tool.name==='workday_attachment_read';
  if(privateRead&&status==='failed'){
    const receipt=fields(tool.result),reason=receipt.error as {message?:unknown}|undefined;
    if(receipt.applied===false&&typeof reason?.message==='string')label=action+'失败 · '+reason.message.slice(0,300);
  }
  if (status === 'running' && waitingApproval && tool.name === 'workday_skill_run') label='等待你确认运行脚本';
  if (status === 'running' && isMediaTool(tool) && tool.result?.trim()) label = tool.result.trim().split('\n').at(-1)!;
  if (tool.name === 'workday_schedule_create' && status === 'success' && typeof result.name === 'string')
    label = (result.enabled === false ? '已保存定时任务（已暂停）' : label) + ' · ' + result.name;
  if (tool.name === 'workday_meeting_create' && status === 'success' && typeof result.title === 'string')
    label += ' · ' + result.title;
  return <details className="turn-activity tool-result" data-status={status} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{status === 'running' ? <ActivityPulse /> : <Icon name={icon} size="md" />}<span aria-live={status === 'running' ? 'polite' : undefined}>{label}</span><Icon name="chevron-right" size="xs" className="activity-chevron" /></summary>
    {open && <div className="activity-detail">
      <code>{tool.capabilityName || tool.name}</code>
      <pre>{privateRead || tool.name === 'workday_browser' ? label : tool.result ?? tool.arguments}</pre>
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
      {active ? <ActivityPulse/> : <Icon name="folder" size="md"/>}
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
        <Icon name="process" size="md"/>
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

const activeStepState: Record<WorkSession['status'], [IconName, string]> = {
  running: ['arrow-right', '进行中'], paused: ['pause', '已暂停'], waiting_user: ['pause', '等待补充'],
  interrupted: ['pause', '已中断'], stopped: ['square', '已停止'], failed: ['triangle-alert', '执行失败'],
  budget_exhausted: ['pause', '未完成'], completed: ['circle', '未完成']
};

// Keep the latest step in view inside a long list without moving the conversation.
function revealStep(list: HTMLOListElement | null) {
  const step = list?.querySelector('[data-step="running"]');
  if (!list || !step || list.scrollHeight <= list.clientHeight) return;
  const row = step.getBoundingClientRect(), viewport = list.getBoundingClientRect();
  if (row.top < viewport.top || row.height > viewport.height) list.scrollTop += row.top - viewport.top;
  else if (row.bottom > viewport.bottom) list.scrollTop += row.bottom - viewport.bottom;
}

export function WorkPlan({ work }: { work: WorkSession }) {
  const list = useRef<HTMLOListElement>(null);
  const steps = work.plan;
  const current = steps?.find(step => step.status === 'running');
  useLayoutEffect(() => { revealStep(list.current); }, [current?.id]);
  if (!steps?.length) return null;
  const completed = steps.filter(step => step.status === 'completed').length;
  const done = work.status === 'completed' && completed === steps.length;
  return <details className="turn-activity work-plan" open={!done} onToggle={event => {
    if (event.currentTarget.open) revealStep(list.current);
  }}>
    <summary>
      <Icon name="list-checks" size="md" /><span>执行计划</span>
      <span className="activity-count">已完成 {completed}/{steps.length}</span>
      <Icon name="chevron-right" size="xs" className="activity-chevron" />
    </summary>
    <ol ref={list} aria-label="待办清单">{steps.map(step => {
      const [icon, label]: [IconName, string] = step.status === 'completed' ? ['check', '已完成']
        : step.status === 'pending' ? ['circle', '待处理'] : activeStepState[work.status];
      return <li key={step.id} data-step={step.status} aria-current={step === current && work.status === 'running' ? 'step' : undefined}>
        <Icon name={icon} size="md" /><span>{step.title}</span><small>{label}</small>
      </li>;
    })}</ol>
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
  if (message.status === 'failed') return {label:'回复失败',reason:message.error,status:message.status};
  if (message.status === 'waiting_user') return {label:'等待回答',status:message.status};
  if (message.status === 'cancelled') return {label:'已停止',reason:message.error,status:message.status};
  if (message.status === 'running' || work?.status === 'running') {
    if (message.toolCalls?.some(tool => tool.status === 'running')) return;
    const snapshot = message.snapshot as {mediaTool?: boolean; continuationPrefix?: string} | undefined;
    if (message.status === 'running' && message.imageJobId && !snapshot?.mediaTool && !message.toolCalls?.some(isMediaTool)) {
      return {label:message.content.trim().split('\n').at(-1) || '正在准备图片', status:'running', phase:'image'};
    }
    if (!work?.plan?.length && work?.currentNodeId && work.harness.graph.nodes.some(node => node.type === 'plan' && node.id === work.currentNodeId))
      return {label:'正在规划步骤',status:'running',phase:'waiting'};
    const event = work?.events.at(-1);
    const stage = event?.type === 'verification' ? '正在校验交付结果…' :
      event?.type === 'node_started' && event.message === '独立评审开始' ? '正在评审…' : undefined;
    if (stage) return {label:stage,status:'running',phase:'waiting'};
    const lastPart = message.parts?.at(-1);
    if(lastPart?.type==='activity'&&lastPart.activity.kind==='compaction'&&lastPart.activity.status==='running')return;
    const text = lastPart ? (lastPart.type === 'text' ? lastPart.text : '') : message.content;
    if (message.status === 'running' && text.trim() && message.content !== snapshot?.continuationPrefix)
      return {label:'正在回复',status:'running',phase:'streaming'};
    const index = work?.plan?.findIndex(step => step.status === 'running') ?? -1;
    return {label:index >= 0 ? `正在执行第 ${index + 1} 步` : '正在等待回复',status:'running',phase:'waiting'};
  }
}
