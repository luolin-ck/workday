import type {DeliverableSpec} from '../../shared/cowork';

// Only infer an artifact requirement from the user's instruction. Quoted
// examples and source passages are data. A quoted filename remains a target.
function instruction(text:string){
 const unquoted=text.replace(/```[\s\S]*?```|`[^`\n]*`|“[^”]*”|「[^」]*」|‘[^’]*’|"[^"\n]*"|(?<!\w)'[^'\n]*'/gu,match=>{
  const name=match.slice(1,-1);
  return /^[\p{L}\d_.-]+\.(?:html?|md)$/iu.test(name)?name:' ';
 });
 const heading=unquoted.split(/[：:\n]/u,1)[0];
 return /翻译|概括|润色|改写|解释|校对|摘要|translate|summari[sz]e|rewrite|explain/i.test(heading)?heading:unquoted;
}

const answerOnly=/(?:只|直接|改为|改成|换成|仅)(?:要|给我|给|用|发|输出|返回|提供)?(?:纯)?(?:文字|文本|正文)|(?:不要|取消|不需要|不用|无需|别)(?:再)?(?:生成|保存|输出|导出)?(?:任何)?(?:文件|附件)|(?:plain )?text only|no files?\b/i;
const discussing=/解释|介绍|如何|怎么|为什么|能否|是否|翻译|意思|含义|查看|读取|分析|检查|总结|explain|describe|how (?:to|do)|what (?:is|does)|translate|inspect|read|review/i;
const cancel=/(?:不要|不需要|不用|无需|别|取消|禁止|不必)\s*再?(?:生成|创建|制作|输出|保存|导出|交付|写|给我)?\s*(?:一份|一个)?(?:新的?)?\s*$|(?:\bdo not|don['’]t|never|without|no)\s+(?:(?:create|generate|make|export|save|write|creating|generating|saving)\s+)?(?:an? )?$/i;
const output=/(?:生成|创建|制作|输出|保存|导出|交付|写|改为|改成|换成|create|generate|save|export|deliver|make|build|write|switch to).{0,40}$|(?:给我|给我们|来)(?:一[个份张版]|个|份|张)?\s*(?:新的?|独立的?|单独的?)?\s*$/i;
const fileType=/^\s*(?:文件(?!格式)|文档|方案|报告|预览|file\b|report\b)/i;
const wording=/^.{0,20}(?:文案|措辞|话术|标语|标题|广告语|按钮文字|提示词|\bcopy\b|\bslogan\b)/i;

export function inferDeliverable(text:string,prior:DeliverableSpec={format:'answer',required:false},question?:string):DeliverableSpec{
 // A bare format choice can be the subject of a task, not necessarily its output.
 if(question&&/格式|交付形式|文件类型|format|file type/i.test(question)){
  if(/^html(?:\s*文件)?$/i.test(text))return {format:'html',required:true};
  if(/^(?:markdown|\.?md)(?:\s*文件)?$/i.test(text))return {format:'markdown',required:true};
  if(/^(?:(?:纯)?文[字本]|plain text)$/i.test(text))return {format:'answer',required:false};
 }
 let result=prior;
 for(const clause of instruction(text).split(/[，,。；;！？?!\n]/u)){
  const mention=clause.search(discussing),request=clause.search(output);
  if(mention>=0&&(request<0||mention<request))continue;
  if(answerOnly.test(clause)){result={format:'answer',required:false};continue;}
  let start=0;
  for(const match of clause.matchAll(/\bhtml?\b|网页|页面|\bmarkdown\b|\.md\b/gi)){
   const before=clause.slice(start,match.index);
   start=match.index!+match[0].length;
   const after=clause.slice(start);
   const format=/markdown|\.md/i.test(match[0])?'markdown':'html';
   if(cancel.test(before)||/^\s*(?:文件|报告)?\s*(?:不要了|取消|不用了)/.test(after)){
    if(result.format===format)result={format:'answer',required:false};
   }else if(!fileType.test(after)&&wording.test(after)){
    continue; // Writing copy for a page doesn't imply delivering the page.
   }else if(output.test(before)||!before.trim()&&fileType.test(after)){
    result={format,required:true};
   }
  }
 }
 return result;
}
