import {fetchPublicText,publicUrl,PublicPageRestricted} from '../cowork/public-http';
import {extractPublicPage} from '../cowork/web-content';
import {hasPrivateMcpLink} from '../../shared/mcp-address';

interface EmployeeSource {
  scheduleId:string;
  projectId:string;
  url:string;
  signal:AbortSignal;
}

const privateRoute=/(?:^|\/)(?:auth|oauth2?|sso|log[-_]?in|log[-_]?out|sign[-_]?in|sign[-_]?out|password|tokens?|secrets?|sessions?|api[-_]?keys?|(?:web)?hooks?|unsubscribe|verify|captcha)(?:[./]|$)/i;
const challenge=/请先登录|登录后(?:才可|可|才能|查看|继续)|请(?:填写|输入|完成).{0,16}(?:验证码|验证)|人机验证|(?:log|sign)\s*in to (?:continue|view|access)|verify (?:that )?you are (?:a )?human/i;
const sensitive=/-----BEGIN [\w ]*PRIVATE KEY-----|\bBearer\s+[\w.=-]+|\b(?:sk-|gh[pousr]_|github_pat_)[a-z0-9_-]{12,}|(?:api[_ -]?key|token|secret|cookie|authorization|password|密码|密钥|验证码)\s*["']?\s*[:=：]\s*\S/i;
const restricted=()=>new PublicPageRestricted('网页需要手动核对');

/** Called both on save and immediately before each read. Never retain a fragment or signed query. */
export function validateEmployeeUrl(value:string):string {
  const url=publicUrl(value);
  if(value.length>1024||url.length>1024||/[?#@]/.test(value))throw restricted();
  let decoded:string;
  try{decoded=decodeURIComponent(value);}catch{throw restricted();}
  if(/[\p{Cc}\p{Cf}\\?#%;=]/u.test(decoded)||privateRoute.test(decoded)||sensitive.test(decoded)||hasPrivateMcpLink(decoded))
    throw restricted();
  return url;
}

/**
 * One anonymous HTTPS read per run. The transport has no shared cookies, cache or persistent session.
 * Static extraction never loads scripts, frames, subresources, popups or the user's browser profile.
 */
export async function readEmployeeWeb(source:EmployeeSource):Promise<{title:string;text:string}>{
  const {scheduleId,projectId,signal}=source;
  signal.throwIfAborted();
  if(!scheduleId.trim()||!projectId.trim())throw restricted();
  const url=validateEmployeeUrl(source.url);
  const page=await fetchPublicText(url,signal,'single-page');
  signal.throwIfAborted();
  if(page.url!==url)throw restricted();
  const {title,text,needsBrowser}=extractPublicPage(page.text,page.contentType==='text/markdown'?'text/plain':page.contentType);
  const visible=(title+'\n'+text).normalize('NFKC').replace(/\p{Cf}/gu,'');
  if(needsBrowser||challenge.test(visible)||sensitive.test(visible)||hasPrivateMcpLink(visible))throw restricted();
  return {title,text:text.slice(0,2000)};
}
