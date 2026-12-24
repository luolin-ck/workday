import { Parser } from 'htmlparser2';

type Attributes = Record<string, string>;
type Result = { title: string; url: string; snippet: string };
const ignored = new Set([
  'script', 'style', 'noscript', 'template', 'svg', 'iframe', 'object', 'canvas',
  'textarea', 'select', 'option', 'datalist',
]);
const lineBreak = /^(?:address|article|aside|blockquote|br|div|footer|h[1-6]|header|hr|li|main|p|pre|section|tr|ul|ol)$/;
const hiddenStyle = /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:collapse|hidden)|opacity\s*:\s*0(?:\.0+)?)\s*(?:!important\s*)?(?:;|$)/i;

// No DOM, scripts or subresource loads. Bound nesting even for malformed, unclosed pages.
function scan(body: string, xml: boolean, visitor: {
  open?(tag: string, attr: Attributes, depth: number): void;
  text(value: string): void;
  close?(tag: string, depth: number): void;
}) {
  let depth = 0, skip = 0;
  const parser = new Parser({
    onopentag(tag, attr) {
      if (++depth > 256) return parser.pause();
      if (skip) return;
      if (ignored.has(tag) || 'hidden' in attr || attr['aria-hidden'] === 'true' ||
          ('contenteditable' in attr && attr.contenteditable !== 'false') || hiddenStyle.test(attr.style ?? '')) {
        skip = depth;
        return;
      }
      visitor.open?.(tag, attr, depth);
    },
    onclosetag(tag) {
      if (!skip) visitor.close?.(tag, depth);
      if (skip === depth) skip = 0;
      depth--;
    },
    ontext(value) { if (!skip) visitor.text(value); },
  }, { xmlMode: xml, lowerCaseTags: true });
  parser.end(body);
}

const compact = (s: string) => s.replace(/\s+/g, ' ').trim();
function feedText(source: string) {
  // RSS descriptions can contain a second layer of escaped HTML.
  let result = '';
  scan(source, false, { text: s => { result += s; } });
  return result;
}

function target(raw: string, duck: boolean) {
  if (!raw || raw.length > 4096) return;
  try {
    const url = duck ? new URL(raw, 'https://duckduckgo.com/') : new URL(raw);
    let dest = url;
    if (duck && /^(?:[a-z0-9-]+\.)*duckduckgo\.com$/i.test(url.hostname)) {
      if (url.pathname !== '/l/' && url.pathname !== '/l') return;
      dest = new URL(url.searchParams.get('uddg') ?? '');
    }
    if (dest.protocol !== 'https:' || dest.username || dest.password || dest.port) return;
    dest.hash = '';
    if (dest.href.length <= 4096) return dest.href;
  } catch { /* Ignore malformed result targets. */ }
}

export function parseSearchResults(body: string, provider: 'bing' | 'duckduckgo'): Result[] {
  const rss = provider === 'bing';
  const found = new Map<string, Result>();
  let item: Result | undefined, field: keyof Result | undefined, level = 0;
  function finish() {
    if (!item || found.size >= 10) return;
    const url = target(item.url.trim(), !rss);
    if (!url || found.has(url)) return;
    const clean = (s: string) => compact(rss ? feedText(s) : s);
    const title = clean(item.title).slice(0, 200);
    if (title) found.set(url, { url, title, snippet: clean(item.snippet).slice(0, 500) });
  }
  scan(body, rss, {
    open(tag, attr, depth) {
      const classes = attr.class?.split(/\s+/);
      if (rss && tag === 'item') {
        item = { title: '', url: '', snippet: '' };
        field = undefined;
      } else if (!rss && tag === 'a' && classes?.includes('result__a')) {
        finish();
        item = { title: '', url: attr.href ?? '', snippet: '' };
        field = 'title';
      } else if (item && !field) {
        if (rss && tag === 'title') field = 'title';
        if (rss && tag === 'link') field = 'url';
        if (rss ? tag === 'description' : classes?.includes('result__snippet')) field = 'snippet';
      } else return;
      if (field) level = depth;
    },
    text(s) {
      if (item && field && item[field].length < 4097) item[field] += s.slice(0, 4097 - item[field].length);
    },
    close(tag, depth) {
      if (level === depth) field = undefined;
      if (rss && tag === 'item') { finish(); item = undefined; }
    },
  });
  finish();
  return [...found.values()];
}

const prompt = /请先登录|登录后(?:才可|可|才能|查看|继续)|请完成.{0,12}验证|安全验证|访问受限|人机验证|验证码校验|(?:log|sign) in to (?:continue|view|access)|(?:enable|turn on) javascript|verify (?:that )?you are (?:a )?human|checking your browser|access denied|captcha/i;
const loginTitle = /(?:^|[-|_·–—])\s*(?:登录|请登录|log in|sign in)\s*(?:$|[-|_·–—])/i;
const shell = /^(?:请稍候|请稍等|加载中|正在加载|登录|请登录|loading|just a moment|sign in|log in)[\s.。…!！]*$/i;

export function extractPublicPage(body: string, contentType: string) {
  let title = '', text = '', inTitle = false, inHead = false, credentials = false;
  if (/^text\/plain\b/i.test(contentType)) {
    text = body.slice(0, 12000).replace(/\r\n?/g, '\n').trim();
  } else {
    // Defer separators so empty layout elements cannot consume the text budget.
    let separator = '';
    scan(body, false, {
      open(tag, attr) {
        if (tag === 'head') inHead = true;
        if (tag === 'title') inTitle = true;
        if (tag === 'input' && (attr.type?.toLowerCase() === 'password' ||
            /\b(?:current-password|one-time-code)\b/i.test(attr.autocomplete ?? ''))) credentials = true;
        if (lineBreak.test(tag)) separator = '\n';
      },
      text(s) {
        if (inTitle) { title += s.slice(0, 512 - title.length); return; }
        if (inHead || text.length >= 12000) return;
        if (!separator && /^\s/.test(s)) separator = ' ';
        const value = compact(s);
        if (!value) return;
        text += ((text ? separator : '') + value).slice(0, 12000 - text.length);
        separator = /\s$/.test(s) ? ' ' : '';
      },
      close(tag) {
        if (tag === 'head') inHead = false;
        if (tag === 'title') inTitle = false;
        if (lineBreak.test(tag)) separator = '\n';
        if (tag === 'td' || tag === 'th') separator = ' ';
      },
    });
    title = compact(title).slice(0, 200);
  }
  const needsBrowser = credentials || !text || shell.test(text) || loginTitle.test(title) || prompt.test(title) ||
    (text.length < 700 && prompt.test(text));
  return { title, text, needsBrowser };
}
