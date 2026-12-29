import {BUILTIN_HARNESS_IDS} from '../../shared/cowork';
import {workflowRequest} from '../../shared/workflow-discovery';

// Evaluate the instruction, not quoted examples, code or a passage to rewrite.
function instruction(goal:string){
 const text=goal.trim().replace(/```[\s\S]*?```|`[^`\n]*`|“[^”]*”|「[^」]*」|"[^"\n]*"/gu,' ');
 const heading=text.split(/[：:\n]/u,1)[0];
 return /翻译|总结|概括|润色|改写|解释|校对|摘要|translate|summari[sz]e|rewrite|explain/i.test(heading)?heading:text;
}

const skipPlan=/(?:不用|不要|无需|不需要|别|跳过|省去|免去)[^，。！？\n]{0,10}(?:规划|计划|分步|拆解|拆分|列清单|流程)|\b(?:skip|without|no|don’t|don't|do not) (?:the |a )?plan(?:ning)?\b/i;
const askPlan=[
 /先列出?(?:待办|清单)/,
 /(?:先|请|帮我|需要|进行|做个|制定|列出?|给出)(?:做|列出?|一个|个|一份|一下|执行|任务|流程|详细的?){0,3}(?:规划|计划)/,
 /(?:拆成|拆分为?|拆解成?|分解成?)(?:几个|多个|若干|[一二三四五六七八九十\d]+个?)?(?:待办|步骤|任务)/,
 /(?:分步骤?|按步骤|逐项|逐步|分阶段)(?:执行|完成|实施|处理|验收)/,
 /\b(?:plan (?:first|this|the task)|step[ -]by[ -]step|make a plan|create a plan)\b/i
];
const substantialChange=[
 /(?:从零|完整|整个|全量|批量|跨模块|端到端).{0,16}(?:开发|搭建|实现|迁移|重构|改造|排查)/,
 /(?:开发|实现|搭建|重构|迁移|改造).{0,20}(?:系统|项目|模块|应用|客户端|移动端)/,
 /\b(?:build|refactor|migrate) (?:an? |the )?(?:entire |whole |full )?(?:app|project|system)\b/i
];
const action=/查找|查询|收集|读取|检查|梳理|整理|汇总|总结|汇报|调研|对比|分析|排查|设计|实现|开发|做完|修改|改成|修复|重构|测试|验证|验收|生成|撰写|写一|给出|输出|导出|保存|提交|推送|发布|部署|更新|交付/;
const englishAction=/\b(?:read|collect|analy[sz]e|review|compare|design|implement|fix|test|verify|generate|write|save|export|commit|push|deploy|release|update)\b/i;

// This local decision never adds a model round trip. Prefer the agent unless
// the user asks for planning or the request has concrete multi-step signals.
export function needsPlanning(goal:string):boolean{
 const request=instruction(goal);
 if(skipPlan.test(request))return false;
 if(workflowRequest(request)?.builtin===BUILTIN_HARNESS_IDS.standard)return true;
 if(/^(?:请)?(?:解释|介绍|说明|什么是|如何|怎么|为什么|哪|what\b|how\b|why\b|explain\b)/i.test(request))return false;
 if(/(?:是否|需不需要|要不要|需要)(?:先)?(?:规划|列计划)(?:吗|呢|么|[？?])/.test(request))return false;
 if(askPlan.some(pattern=>pattern.test(request)))return true;
 if(/先(?!后).{1,120}(?:再|然后|接着)|[，,；;。\n]\s*(?:再|然后|接着|最后(?!一))|\bthen\b/i.test(request))return true;
 if(request.split('\n').filter(line=>/^\s*(?:\d+[.、)）]|[-*] )/.test(line)).length>=2)return true;
 if(substantialChange.some(pattern=>pattern.test(request)))return true;
 const clauses=request.split(/并且?|以及|同时|再|[、，,；;。\n]|\band\b/iu);
 return clauses.filter(clause=>action.test(clause)||englishAction.test(clause)).length>=2;
}
