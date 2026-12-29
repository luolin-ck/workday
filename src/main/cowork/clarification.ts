// A clarification can supply a task detail. Never treat it as a reusable
// approval or as a way to pass links and credentials to another role.
const sensitive=/https?:\/\/|密码|密钥|口令|令牌|登录|验证|认证|凭据|凭证|password|passcode|token|secret|credential|api[ _-]?key|log\s*in|sign\s*in|verify|one.time.code/i;
const consent=/授权|允许|许可|准许|批准|同意|确认|审批|付款|发送|删除|提交|发布|approve|consent|allow|authori[sz]|permission|confirm|send|delete|publish/i;

export function protectedClarification(text:string){
 const normalized=text.normalize('NFKC').replace(/[\u200B-\u200F\u2060\uFEFF]/g,'');
 return sensitive.test(normalized)||consent.test(normalized);
}

// A narrow signal for a missing input on a planned action. A question may
// itself be the requested text. Never convert prose into a tool call.
export function missingDetail(text:string,goal:string){
 const question=text.trim();
 if(question.length>100||protectedClarification(question)||!/[?？]$/.test(question))return false;
 if(/文案|示例|问题|提问|问句|问卷|访谈|对话|问答|翻译|润色|改写|引用|原样|模板|模拟|扮演|话术|面试|考题|question|interview|dialog|copywrit|translate|rewrite|example/i.test(goal))return false;
 if(!/统计|汇总|核对|查询|查找|检索|搜索|调研|整理|分析|安排|计算|比对|count|check|search|calculate|analy[sz]e|summari[sz]e/i.test(goal))return false;
 return /^(?:请(?:你)?(?:告诉我|提供|补充|指定|选择|问)|麻烦(?:你)?(?:告诉我|提供|补充)|(?:could|can) you (?:tell me|provide|specify)|please (?:provide|specify))[^。！？?!\n]+[?？]$/i.test(question);
}
