import {BUILTIN_HARNESS_IDS,type HarnessRef} from './cowork';
export type GoalMode='confirm'|'reflect'|'auto'|'normal';

export function supportsAlignment(ref?:Pick<HarnessRef,'id'|'version'>|null):boolean{
 return ref?.id===BUILTIN_HARNESS_IDS.standard&&ref.version===4;
}

// Both the composer and the runner inspect the submitted words only. Never
// concatenate attachment content, history, a model summary or system prompts.
function instruction(text:string){
 const prose=text
  .replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g,' ')
  .replace(/^[ \t]*>.*$/gm,' ')
  .replace(/`[^`\n]*`|“[^“”]*”|「[^「」]*」|『[^『』]*』|‘[^‘’]*’|"[^"\n]*"|(?<!\w)'[^'\n]*'(?!\w)/gu,' ');
 const heading=prose.split(/[:\n]/,1)[0];
 return /翻译|总结|概括|润色|改写|解释|校对|示例|例子|比如|原文|原样|引用|提示词|prompt|translate|summari[sz]e|rewrite|explain|example/i.test(heading)?heading:prose;
}

const confirmation=[
 /(?:等|待|让|需|征得|未经|得到)(?:待|到)?我(?:的|先|来)?(?:明确|亲自)?(?:确认|同意|批准|点头|认可|回复|说可以)/,
 /(?:^|[,\s])确认(?:目标|需求)?后再(?:执行|做|动手|继续)/,
 /我(?:还?没(?:有)?|未)?(?:确认|同意|点头|批准)[^,。!?\n]{0,30}(?:之前|以前|前不要|前别|(?:后|了)?再(?:做|继续|开始|动手|执行)|后才)/,
 /(?:先|请)(?:[跟和与向]我)?(?:确认|对齐)(?:一下|下)?(?:本次|我的)?(?:目标|需求|理解)(?=[\s,。!:]|再|$)/,
 /\b(?:wait for (?:my (?:approval|confirmation)|me to confirm)|until I (?:approve|confirm)|ask me to confirm|do not proceed without my approval)\b/i
];
const reflection=[
 /(?:只|仅|先|请|帮我|^)(?:要|需|你)?(?:用自己的话)?(?:复述|重述|说说|描述|讲讲|谈谈)[^,。!?\n]{0,22}(?:目标|需求|理解|意图)/,
 /(?:只|仅)(?:想)?听听[^,。!?\n]{0,16}理解/,
 /\b(?:just|only) (?:restate|summari[sz]e|describe) (?:my |the )?(?:goal|request|understanding)\b/i
];
const pause=/(?:先别|先不|不要|暂停)(?:开始|直接)?(?:动手|执行|操作|做)(?:任何(?:操作|任务|事|修改))?(?=,|\s|$)|先停一下/;
const continueAfter=/(?:然后|再|接着)(?:直接|开始)?(?:执行|做|动手|实施|继续)/;
const correction=/^纠正[: ,]|方向(?:搞|弄)?错了|理解错了|不是这个意思|跑偏了|我说的是/;

// "整理" alone is a follow-up. "整理一下会议记录" could mean one result
// or changing how future results are produced. Leave detailed instructions alone.
function unclearScope(request:string){
 const words=request.replace(/^(?:请)?(?:帮我)?(?:把)?/,'').replace(/[。!]$/,'');
 const action=/(?:优化|整理|改进|调整|处理)(?:一下|下)?/.exec(words);
 if(!action||words.length===action[0].length)return false;
 const subject=words.replace(action[0],'');
 return /^(?:这个|这些|这块)?(?:工作流|流程|会议记录|会议纪要|录音|功能|项目|界面|系统|问题|需求|页面)?$/.test(subject);
}

export function goalMode(text:string):GoalMode{
 const raw=text.trim().normalize('NFKC');
 if(/^\/对齐(?:[\s,:。!]|$)/u.test(raw))return 'confirm';
 const request=instruction(raw).trim();
 const directives=request
  .replace(/(?:不需要|不用|无需|无须|不必|不要|别)(?:再|先)?(?:等|等候|等待|让|需|征得|[跟和与向])?我?的?(?:明确|亲自)?(?:确认|同意|批准|点头|回复|对齐|复述|重述)/g,' ')
  .replace(/\b(?:do not|don['’]t|no need to) wait for (?:my (?:approval|confirmation)|me to confirm)\b/ig,' ')
  .split(/[,。!;\n]/).filter(s=>!/(?:什么意思|怎么理解这句|吗|么|呢)\s*\??$/.test(s.trim())).join(',');
 if(confirmation.some(pattern=>pattern.test(directives)))return 'confirm';
 if(pause.test(directives))return 'reflect';
 if(reflection.some(pattern=>pattern.test(directives)))return continueAfter.test(directives)?'auto':'reflect';
 if(correction.test(request))return 'auto';
 if(unclearScope(request))return 'auto';
 if(request.split(/[,;。\n]/).filter(s=>/切换|弹窗|恢复|显示|隐藏|悬停|点击|展开|收起/.test(s)).length>=3)return 'auto';
 return 'normal';
}

export function holdsExecution(text:string):boolean{
 const mode=goalMode(text);
 return mode==='confirm'||mode==='reflect';
}
