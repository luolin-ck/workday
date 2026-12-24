import { expect, it } from 'vitest';
import { extractPublicPage, parseSearchResults } from '../../src/main/cowork/web-content';

it('extracts Bing RSS items in order, strips markup and excludes duplicates and unsafe targets', () => {
  const item = (url: string) => `<item><title><![CDATA[Example &amp; <b>demo</b>]]></title><link>${url}</link>
    <description>Only &lt;i&gt;this&lt;/i&gt; &amp; that</description></item>`;
  const feed = `<rss><channel><title>Ignored</title><link>https://search.example.org/</link>
    ${item('https://example.org/?a=1&amp;b=2')}${item('http://example.org/')}${item('https://user@other.example.org/')}
    ${item('https://example.org/?a=1&amp;b=2#again')}${item('https://example.org/page')}</channel></rss>`;
  const results = parseSearchResults(feed, 'bing');
  expect(results.map(r => r.url)).toEqual(['https://example.org/?a=1&b=2', 'https://example.org/page']);
  expect(results[0]).toMatchObject({ title: 'Example & demo', snippet: 'Only this & that' });
});

it('decodes DuckDuckGo redirect links once and pairs snippets with the correct result', () => {
  const link = 'https://example.org/search?product=red%20box&size=4';
  const html = `<a href="https://example.org/nav">Navigation</a>
    <a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(link)}&amp;rut=x">One &amp; <b>two</b></a>
    <a class="result__snippet" href="#">Item <b>one</b></a>
    <a class="result__a" href="/l/?uddg=javascript%3Afoo">Unsafe</a>
    <a class="result__snippet">Ignored</a>
    <a class="result__a highlight" href="https://other.example.org">Three</a>
    <a class="result__a" href="/relative">Ignored</a>`;
  expect(parseSearchResults(html, 'duckduckgo')).toEqual([
    { title: 'One & two', url: link, snippet: 'Item one' },
    { title: 'Three', url: 'https://other.example.org/', snippet: '' },
  ]);
});

it('reads headings and visible text without exposing scripts, comments or private controls', () => {
  const html = `<head><title>Test &amp; demo</title><style>ignored</style></head><body>
    <h1>产品目录</h1><p>规格 <b>A</b> &amp; B<br>共 10 件</p>
    <aside aria-hidden="true"><p>private</p></aside><div style="display: none !important">hidden</div>
    <div hidden>hidden</div><div style="visibility:hidden">hidden</div><template>hidden</template>
    <input value="private"><textarea>ignored</textarea><select><option>ignored</option></select>
    <div contenteditable>ignored</div><script>throw Error("ignored")</script><!-- ignored -->
    <a href="/login">登录</a></body>`;
  expect(extractPublicPage(html, 'text/html')).toEqual({
    title: 'Test & demo', text: '产品目录\n规格 A & B\n共 10 件\n登录', needsBrowser: false,
  });
});

it.each([
  '<title>产品</title><div id="app"></div><script>load()</script>',
  '<form>Welcome<input type=password></form>',
  '<title>安全验证</title><p>请完成滑块验证</p>',
  '<p>Please sign in to continue</p>',
  '<p>请先登录后查看详情</p>',
  '<p>Checking your browser before accessing...</p>',
  '<title>登录 - 示范商店</title><p>会员中心</p>',
  '<div>You need to enable JavaScript to run this app.</div>',
])('signals a browser handoff for a shell or a challenge: %s', body => {
  expect(extractPublicPage(body, 'text/html').needsBrowser).toBe(true);
});

it('keeps readable prices when the navigation offers sign in and the page contains empty placeholders', () => {
  const html = '<nav><a>请登录</a></nav>' + '<div></div>'.repeat(13000) +
    '<table><tr><td>蓝色</td><td>￥15</td></tr></table>';
  const page = extractPublicPage(html, 'text/html');
  expect(page.text).toContain('蓝色 ￥15');
  expect(page.needsBrowser).toBe(false);
});

it('limits the number and length of potentially large provider results', () => {
  const items = Array.from({length:20}, (_, index) =>
    `<item><title>${'a'.repeat(5000)}</title><link>https://example.org/${index}</link>
      <description>${'b'.repeat(1000)}</description></item>`).join('');
  const rows = parseSearchResults(`<rss><channel>${items}</channel></rss>`, 'bing');
  expect(rows).toHaveLength(10);
  expect(rows[0].title).toHaveLength(200);
  expect(rows[0].snippet).toHaveLength(500);
});

it('caps public content and preserves plain text with no HTML interpretation', () => {
  const text = '<b>Literal</b>\n' + 'text '.repeat(5000);
  const plain = extractPublicPage(text, 'text/plain; charset=UTF-8');
  expect(plain.text).toMatch(/^<b>Literal<\/b>\ntext/);
  expect(plain.text.length).toBeLessThanOrEqual(12000);
  expect(plain.needsBrowser).toBe(false);
  expect(extractPublicPage('<div>'.repeat(20000) + 'x', 'text/html').needsBrowser).toBe(true);
  expect(extractPublicPage('<p>' + 'a'.repeat(20000) + '</p>', 'text/html').text).toHaveLength(12000);
});
