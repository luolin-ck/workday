// Only the current user's own instruction can authorize a scheduled write.
// Keep quoted titles out of the decision without dropping the surrounding verb.
function instruction(text:string){
 return text.normalize('NFKC')
  .replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`|“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|"[^"\n]*"|(?<!\w)'[^'\n]*'/gu,' ')
  .replace(/^\s*>.*$/gm,' ').replace(/\s+/g,' ').trim();
}

const pauseOnly=/(?:暂缓|暂不|不要|不用|不必|不需要|先不|别|不)\s*(?:自动|立即|直接|马上)?(?:启用|开启|启动)|暂停|停用|\b(?:paused|disabled|(?:do not|don['’]t) (?:enable|activate))\b/ig;
const veto=/(?:不要|不用|不需要|不必|无需|(?<![分识特类判告])别)(?!包含|列出|发群|通知|发送)|不许|禁止|不想|暂缓|暂不|先不|取消|停止|不再|不做|不创建|算了|先等等|先停下|只(?:是|需|要)?(?:看|讨论|预览|展示|给我看|写草稿)|\b(?:do not|don['’]t|never|cancel|stop|without creating)\b/i;
const discussion=/举例|示例|例子|假如|假设|什么意思|哪些|几次|怎么|如何(?:设置|创建)|引用内容|这句话|操作步骤|使用说明|(?:吗|么)[?。]?$|\b(?:example|hypothetical|what if|a quote)\b/i;
const clock=/[零一二两三四五六七八九十\d]{1,3}\s*[点时]|\d{1,2}:\d{2}|\b\d{1,2}\s*(?:am|pm)\b/ig;

// “总结今天九点的会议” describes the input. “每天九点总结会议” specifies a job.
const create=/^(?:把|将)?\s*(?:创建|建立|新建|新增|添加|保存|设定|设置|安排|建个|加个|设个)[^,。!?]{0,64}(?:定时|项目助理|提醒|计划(?=.*(?:每天|每周|每日|每两周|每晚|点|\d{1,2}:\d{2})))/;
const timed=/^(?:从(?:今天|明天|现在)起?|以后)?(?:在|于)?\s*(?:每(?:天|日|晚|早|周|星期|两周|隔|个工作日)|隔周|定期|定时(?!任务|计划)|(?:今天|明天|后天|下周)(?!的)|周[一二三四五六日天]|上午|下午|晚上|早上|\d{1,4}\s*(?:分钟后|小时后|点|:)|\d{4}[-/年])/;
const action=/提醒|整理|汇总|总结|归纳|盘点|生成|发(?:给)?我|发送|推送|检查|扫描|运行|执行|统计|同步|更新|监控|跟踪|翻译|出(?:一份)?[晨日周]报/;
const englishCreate=/^(?:schedule\b|(?:create|set up|add|save)\b.{0,64}\b(?:schedule|scheduled task|recurring task|reminder|project assistant)\b)/i;
const englishAction=/\b(?:remind|run|send|check|summari[sz]e|generate|monitor)\b/i;
const englishTime=/\b(?:every|daily|weekly|biweekly|tomorrow|at \d|in \d)/i;

function requestsSchedule(text:string){
 const command=text.replace(/^\/对齐[\s,:。!]+/,'').replace(/^(?:请帮忙|请你?|麻烦你?|帮我|给我|我想要?|我需要|我希望你?|现在|先|可以帮我|能帮我|能不能帮我|[, ])+/,'')
  .replace(/^(?:为|在|给)[^,。!?]{0,24}项目(?:中|里)?[, ]*/,'');
 if(create.test(command)||/^提醒我.{0,12}(?:明天|后天|下周|每周|每天|点|分钟后|小时后)/.test(command))return true;
 if(timed.test(command)){
  const verb=command.search(action);
  if(verb<0)return false;
  const before=command.slice(0,verb);
  if(/(?:点半?|时|:\d\d)的(?:会议|日程|待办|记录|文档|报告)/.test(before))return false;
  return /每|定时|隔周|定期|分钟后|小时后/.test(before)||before.search(clock)>=0;
 }
 const english=text.replace(/^(?:(?:please|(?:can|could|would) you|i want you to)\s+)+/i,'');
 const when=english.search(englishTime),verb=english.search(englishAction);
 return englishCreate.test(english)||(when===0&&verb>0)||(verb===0&&when>0);
}

function requestedSlots(text:string,changes:readonly string[]){
 if(changes.some(t=>/只(?:要|保留|建|创建|留)(?:一|1)个/.test(t)))return {limit:1,sameTime:false};
 // Count independent timed actions. A second time inside a task description
 // (e.g. the 10am meeting in a 9am report) does not authorize another job.
 const clauses=text.split(/[,。;!]|\band\b/i);
 const jobs=clauses.filter(c=>c.search(clock)>=0&&(action.test(c)||englishAction.test(c)));
 const clocks=new Set(text.match(clock));
 const count=text.match(/(两|[二三四五六七八九十]|\d{1,2})\s*(?:个|条|项|份)\s*(?:定时|计划|项目助理|提醒)/)?.[1];
 const explicit=count?(Number(count)||'零一二三四五六七八九十'.indexOf(count.replace('两','二'))):0;
 // Different phrasing is not evidence of a second job for the same time.
 return {limit:explicit||Math.max(1,Math.min(jobs.length,clocks.size)),sameTime:explicit>1&&clocks.size<=1};
}

export function scheduleIntent(goal:string,corrections:readonly string[]=[],inProject=false){
 const inputs=[goal,...corrections].map(instruction);
 if(/^(?:请|帮我|先)*(?:暂停|停用)(?![, ]*(?:并|再)?(?:创建|新建|保存))/.test(inputs[0]))return;
 // A later answer can revoke or narrow a request, never authorize one by itself.
 const [text,...changes]=inputs.map(value=>value.replace(pauseOnly,' ').trim());
 if(!text||veto.test(text)||changes.some(t=>veto.test(t))||discussion.test(text)||!requestsSchedule(text))return;
 return {
  assistant:/项目助理|\bproject assistant\b/i.test(text)||
   inProject&&/项目晨报|\bproject briefing\b/i.test(text)&&!/普通定时任务/.test(text),
  paused:inputs.some(value=>!!value.match(pauseOnly)),
  ...requestedSlots(text,changes)
 };
}
