const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require(process.env.WORKDAY_PLAYWRIGHT_MODULE || 'playwright');
const { launchWithWeatherFixture, getMainFixturePage } = require('../fixtures/electron-fixture-launch.cjs');
const { setFixtureTheme } = require('../fixtures/appearance-fixture.cjs');
const { createMockServer } = require('../fixtures/mock-model.cjs');

// The two conversations overlap on editing. The writer sees only private working notes,
// never chat titles, speaker quotes, or the unrelated advice in the assistant's reply.
const cut = '我们给雨巷那场戏试了两版。剪在手刚碰到门环的地方，大家只看出敲门。留到手指蜷回来，才有人说他在犹豫。';
const sound = '我剪雨声会先摘下耳机换小音箱听。门内外都铺满雨声就没有距离了，我让关门后只剩檐下落水的声音。';
const trial = '我会先把对白关掉，放给没看过的人看。先问他看到了什么动作，再问他猜这个人为什么停下来。';
const portrait = '那位修伞师傅每次收摊前都把修好的伞重新撑开，转一圈，摸一遍伞骨。我在稿子里删了认真这两个字，留下这几个动作。';
const correction = '补充一点，靠声音交代转折的片子要保留关键声响，门里有人咳嗽的镜头就得带着咳嗽声看。';
const suggestion = '我建议每段都配鼓点。';
const title = '门还没敲响，故事已经发生了';

const firstSummary = '手指缩回来，才看得出犹豫';
const nextSummary = '两处改动，都把判断留给观众';
function writeSummary(materials) {
  const sections = [{ heading: '镜头多留一瞬', body: '剪到碰上门环为止，观众只看见敲门。把收手的动作也留下来，才有人读出犹豫。' }];
  if (materials.length > 1) sections.push({ heading: '修伞师傅是怎样收摊的', body: '稿子删去了对师傅的评价，改写他撑开伞、转动伞柄、用手摸过伞骨的动作。' });
  return [{ keys: materials.map(m => m.key), category: '项目总结', topic: '项目进展',
    title: sections.length > 1 ? nextSummary : firstSummary,
    lead: sections.length > 1 ? '雨巷里收回的手和修伞师傅忙碌的手，让观众自己读懂了人物。' : '同一个敲门镜头，剪在哪里，决定了观众能不能看出人物的心思。',
    sections }];
}

function writeArticles(materials) {
  const keys = (...titles) => materials.filter(m => titles.includes(m.title)).map(m => m.key);
  const corrected = materials.some(m => m.points.some(p => p.includes('咳嗽')));
  const sections = [
    { heading: '动作里藏着一次选择', body: '雨巷尽头，一个人抬手去碰门环。剪在指尖落下的瞬间，观众记住了敲门。再留片刻，等那几根手指慢慢蜷回去，敲门就成了犹豫。\n\n剪辑时，先问这个镜头要让人看懂什么。如果答案是人物改了主意，就得把改主意的那一刹那留下来。' },
    { heading: '把剪点放在两边试一试', body: '给同一个镜头留两种结尾。一版停在动作最清楚的地方，一版多留一点余地，看人物会不会收手。比较两版时，先说出各自讲了什么，再决定哪一版拖沓。' }
  ];
  if (keys('试看片段').length) sections.push({
    heading: '请第一次看的人复述',
    body: '先关掉对白。让没看过这场戏的人说说，刚才那只手做了什么，然后再问，他为什么停下来？把观察和猜测分开问，才知道观众从哪里开始跟丢了故事。' +
      (corrected ? '\n\n有些转折得用耳朵听。要是门里传来一声咳嗽，门外的人才缩回手，试映时就该留下那声咳嗽。拿走它，连犹豫的缘由也一起拿走了。' : '')
  });
  const articles = [
    { keys: keys('剪点对比', '试看片段'), category: '短片创作', topic: '剪辑节奏', title,
      lead: '一个镜头该留多久？有时，答案在动作结束以后。多留一瞬，观众才能看见一个人如何改变主意。', sections },
    { keys: keys('雨声层次'), category: '短片创作', topic: '声音设计', title: '关上门，让雨退到远处',
      lead: '一扇门能隔开两个空间。关门前后的雨声只要有了远近，画面就多了一层看得见的纵深。',
      sections: [
        { heading: '让声音跟着人走', body: '门外的雨铺满巷子。门一关，只剩屋檐往下滴水的声音。听的人随之从街上回到屋里，心也静下来。' },
        { heading: '换个地方再听', body: '摘下耳机，用小音箱重放关门前后那一段。闭上眼，听听能否分出门里和门外。若雨还贴在耳边，先检查哪一层雨声穿过了门。' }
      ] },
    { keys: keys('用动作写人物'), category: '人物写作', topic: '细节取舍', title: '把一个形容词还给一双手',
      lead: '写一个人认真，读者得到的是作者的判断。看他怎样收摊，读者就有了自己的判断。',
      sections: [
        { heading: '在收摊时多看一会儿', body: '修伞师傅把修好的伞重新撑开，转过一圈，伸手挨根摸过伞骨。伞已经修好，这多出来的几下动作，才是他跟别人的分别。' },
        { heading: '删掉结论，读一遍动作', body: '改稿时先遮住“认真”两个字。只读撑伞、转伞、摸伞骨这几个动词，看看读者能否认出这位师傅。能认出来，那个形容词就可以留在草稿里。' }
      ] }
  ];
  return articles.filter(article => article.keys.length);
}

async function main() {
  const root = path.resolve(__dirname, '../..');
  const data = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'workday-distillation-')));
  const executable = process.env.WORKDAY_ELECTRON_EXECUTABLE;
  const output = path.resolve(process.env.WORKDAY_SMOKE_OUTPUT || path.join(root, 'output/playwright', executable ? 'distillation-stage' : 'distillation-source'));
  const failures = [];
  let rejectOnce = true;
  const mock = createMockServer({ onError: error => failures.push(error.message), respond: ({ user, body }) => {
    if (body.tools?.length) return { text: suggestion };
    const { sources, materials } = JSON.parse(user);
    if (materials) {
      for (const text of [cut, sound, trial, portrait, correction, suggestion, 'messageId', 'conversationId']) assert.ok(!user.includes(text));
      if (materials.some(m => ['门环镜头', '人物改稿'].includes(m.title))) {
        assert.ok(materials.every(m => ['门环镜头', '人物改稿'].includes(m.title)), 'Project and method notes must stay separate');
        return { text: JSON.stringify(writeSummary(materials)), delay: 1 };
      }
      return { text: JSON.stringify(writeArticles(materials)), delay: 1 };
    }
    const step = (quote, text) => {
      const source = sources.find(s => s.role === 'user' && s.text.includes(quote));
      assert.ok(source, quote);
      return { text, evidence: [{ messageId: source.messageId, quote }] };
    };
    if (sources.some(s => s.text.includes(cut))) return { text: JSON.stringify([
      { kind: 'projectExperience', title: '门环镜头', steps: [step(cut, '雨巷片段两种剪法的差别在于，保留碰门环后收手的瞬间才让观众读出犹豫。')] },
      { kind: 'workflow', title: '剪点对比', steps: [step(cut, '比较动作结束前后的剪法，让观众复述两版中人物的意图。')] },
      { kind: 'workflow', title: '雨声层次', steps: [step(sound, '关门后只保留檐下滴水声表现距离，换小音箱复听。')] }
    ]), delay: 1 };
    const corrected = sources.some(s => s.text.includes(correction));
    if (corrected && rejectOnce) { rejectOnce = false; return { text: '模拟上游响应格式错误' }; }
    const steps = [step(trial, '关掉对白，请初次观看的人先描述动作，再猜停顿的缘由。')];
    if (corrected) steps.push(step(correction, '试映要保留门内咳嗽这类推动情节的声音。'));
    return { text: JSON.stringify([
      { kind: 'projectExperience', title: '人物改稿', steps: [step(portrait, '以修伞师傅收摊前撑伞、转伞、摸伞骨的细节代替认真的评语。')] },
      { kind: 'workflow', title: '用动作写人物', steps: [step(portrait, '把性格判断换成具体的手上动作。')] },
      { kind: 'workflow', title: '试看片段', steps }
    ]), delay: 1 };
  }});
  await new Promise((resolve, reject) => mock.server.once('error', reject).listen(0, '127.0.0.1', resolve));
  let app, page;
  try {
    await fs.mkdir(output, { recursive: true });
    const env = { ...process.env, WORKDAY_DATA_DIR: data, WORKDAY_CODEX_CLI: path.join(data, 'missing') };
    for (const key of Object.keys(env)) if (/TOKEN|SECRET|API_KEY|PASSWORD/.test(key) || key === 'ELECTRON_RUN_AS_NODE') delete env[key];
    app = await launchWithWeatherFixture(_electron, { executablePath: executable || require('electron'),
      args: executable ? [] : [root], env }, { mockHolidays: true, credentials: true });
    page = await getMainFixturePage(app);
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const call = (operation, input = {}) => page.evaluate(async ({ operation, input }) => {
      const r = await window.workday.call(operation, input);
      if (!r.ok) throw Error(r.error.message);
      return r.value;
    }, { operation, input });
    const directory = path.join(data, 'fixture-project');
    await fs.mkdir(directory);
    const project = await call('projects.save', { name: '雨巷', directory, description: '' });
    const source = await call('sources.save', { name: '本地验收模型', baseUrl: 'http://127.0.0.1:' + mock.server.address().port + '/v1',
      models: [{ id: 'workday-mock', name: '合成模型', supportsTools: true }] });
    const model = { sourceId: source.id, modelId: 'workday-mock' };
    const chat = title => call('conversations.create', { title, projectId: project.id, date: null, model });
    const first = await chat('合成讨论甲'), second = await chat('合成讨论乙');
    const send = async (chat, text, ready) => {
      const { requestId } = await call('chat.send', { conversationId: chat.id, model, text,
        context: { date: null, taskIds: [], knowledgeRefs: [], skillRef: null, mcpRefs: [] } });
      const until = Date.now() + 20000;
      let events = [];
      do {
        const state = await call('state.get');
        const conversation = state.conversations.find(c => c.id === chat.id);
        events = state.workSessions.filter(w => w.requestId === requestId).flatMap(w => w.events.map(e => e.type));
        if (!conversation.activeRequestId && ready(state.distillations, events, state.knowledge.filter(doc => doc.projectSummary))) return state.distillations;
        await new Promise(resolve => setTimeout(resolve, 100));
      } while (Date.now() < until);
      throw Error('Synthetic chat did not reach expected state: ' + JSON.stringify({ events, failures }));
    };
    const initial = await send(first, cut + sound, (articles, _, summaries) => articles.length === 2 && summaries.length === 1);
    const combined = await send(second, trial + portrait, (articles, _, summaries) => articles.length === 3 && summaries.length === 2);
    const article = entries => entries.find(e => e.topic === '剪辑节奏');
    assert.equal(article(initial).id, article(combined).id);
    assert.ok(article(combined).version > article(initial).version);
    assert.equal(article(combined).sections.length, 3);
    const retained = await send(second, correction, (_, events) => events.includes('memory_failed'));
    assert.deepEqual(retained, combined);
    const nav = page.getByRole('navigation', { name: '全局导航' }).getByRole('button', { name: '知识库', exact: true });
    const home = page.locator('.knowledge-page');
    await nav.click();
    await home.locator('.knowledge-progress').filter({ hasText: '有经验待归类' }).waitFor();
    await home.getByRole('button', { name: '整理', exact: true }).click();
    await home.locator('.knowledge-progress').filter({ hasText: '已更新 1 篇' }).waitFor();
    await page.getByRole('navigation', { name: '全局导航' }).getByRole('button', { name: 'Home', exact: true }).click();
    const rebuild = () => call('knowledge.rebuild', { conversationId: second.id });
    assert.equal((await rebuild()).processed, 0);
    const { distillations, knowledge } = await call('state.get');
    assert.equal(distillations.length, 3);
    assert.equal(knowledge.length, 5);
    assert.deepEqual(knowledge.filter(doc => doc.projectSummary).map(doc => doc.name), [firstSummary, nextSummary]);
    assert.match(article(distillations).sections.at(-1).body, /咳嗽/);
    assert.equal(article(distillations).id, article(initial).id);
    const banned = [first.title, second.title, cut, trial, correction, suggestion, '查看来源', '定位原话', '项目经验', '我的工作链路'];
    for (const value of [...banned, '"evidence"', '"conversationId"', '"keys"', '"routeHash"']) assert.ok(!JSON.stringify({ distillations, knowledge }).includes(value));

    const panel = home.getByRole('tabpanel');
    const reader = panel.locator('.knowledge-reader');
    const tree = panel.locator('.knowledge-tree');
    const branch = tree.locator('.knowledge-branch').filter({ hasText: '短片创作' });
    const leaf = name => tree.locator('.knowledge-leaf').filter({ hasText: name });
    const search = home.getByLabel('搜索知识树', { exact: true });
    const appWindow = await app.browserWindow(page);
    for (const [width, height, theme, density] of [[1320, 820, 'mono', 'compact'], [1120, 760, 'dark', 'standard'],
      [660, 620, 'dark', 'compact'], [660, 620, 'mono', 'standard']]) {
      await appWindow.evaluate((w, size) => w.setContentSize(...size), [width, height]);
      await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
      await setFixtureTheme(page, theme, density);
      await nav.click();
      await home.getByRole('tab', { name: /^知识树\s*3$/, selected: true }).waitFor();
      await home.getByRole('tab', { name: /^我的资料\s*2$/ }).waitFor();
      assert.equal(await home.getByRole('tab').count(), 2);
      await reader.getByRole('heading', { name: title, exact: true }).waitFor();
      assert.equal(await reader.locator('section h3').count(), 3);
      assert.match(await reader.innerText(), /咳嗽/);
      for (const text of banned) assert.ok(!(await home.textContent()).includes(text));
      assert.equal(await tree.locator('.knowledge-leaf').count(), 3);
      assert.equal(await branch.getAttribute('aria-expanded'), 'true');
      assert.equal(await leaf('剪辑节奏').getAttribute('aria-current'), 'true');
      const layout = await panel.evaluate(el => {
        const boxes = selector => [...el.querySelectorAll(selector)].map(node => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return range.getBoundingClientRect().toJSON();
        });
        return {
          labels: boxes('.knowledge-branch > .knowledge-label'),
          counts: boxes('.knowledge-branch > .muted'),
          topics: boxes('.knowledge-leaf > .knowledge-label'),
          fitting: [document.documentElement, el, ...el.querySelectorAll('.knowledge-tree, .knowledge-reader')].every(n =>
            n.scrollWidth <= n.clientWidth + 1 && n.getBoundingClientRect().right <= innerWidth + 1)
        };
      });
      assert.ok(layout.fitting, 'Knowledge tree or article overflows the window');
      for (const [boxes, count, edge] of [[layout.labels, 2, 'left'], [layout.counts, 2, 'right'], [layout.topics, 3, 'left']]) {
        assert.equal(boxes.length, count);
        assert.ok(boxes.every(box => box.width > 0 && Math.abs(box[edge] - boxes[0][edge]) <= 1), 'Misaligned ' + JSON.stringify(boxes));
      }
      await page.mouse.move(2, 2);
      await page.screenshot({ path: path.join(output, theme + '-' + density + '-' + width + '.png'), scale: 'css', animations: 'disabled' });
      await branch.click();
      assert.equal(await branch.getAttribute('aria-expanded'), 'false');
      await leaf('声音设计').waitFor({ state: 'hidden' });
      await branch.press('Enter');
      await leaf('声音设计').waitFor();
      await search.fill('伞骨');
      await leaf('细节取舍').waitFor();
      assert.equal(await tree.locator('.knowledge-leaf:visible').count(), 1);
      await leaf('细节取舍').click();
      await reader.getByRole('heading', { name: '把一个形容词还给一双手' }).waitFor();
      await search.clear();
      await leaf('剪辑节奏').click();
      await reader.getByRole('heading', { name: title }).waitFor();
      await tree.locator('.knowledge-outline button').last().click();
      await reader.locator('section').last().getByText(/咳嗽/).first().waitFor();
      assert.ok(await reader.locator('section').last().evaluate(el => el.getBoundingClientRect().top < innerHeight));
      await home.getByRole('tab', { name: /^我的资料/ }).click();
      await reader.getByRole('heading', { name: nextSummary }).waitFor();
      await reader.getByRole('button', { name: '纠正', exact: true }).waitFor();
      assert.equal(await reader.getByRole('button', { name: /引用|插入/ }).count(), 0);
      const projectSearch = tree.getByRole('textbox', { name: '搜索资料' });
      await projectSearch.waitFor();
      assert.equal(await panel.getByRole('combobox').count(), 0);
      const editions = tree.locator('.knowledge-leaf');
      assert.equal(await editions.count(), 2);
      const alignment = await editions.evaluateAll(buttons => buttons.map(button => {
        const label = button.querySelector('.knowledge-label').getBoundingClientRect();
        const time = button.querySelector('small').getBoundingClientRect();
        return [label.left, time.left, time.top - label.bottom];
      }));
      assert.ok(alignment.every(([left, time, gap]) => Math.abs(left - time) <= 1 && Math.abs(left - alignment[0][0]) <= 1 && gap >= 0));
      assert.ok(await panel.evaluate(el => [...el.querySelectorAll('.knowledge-tree,.knowledge-reader')]
        .every(n => n.scrollWidth <= n.clientWidth + 1)));
      await page.screenshot({ path: path.join(output, 'projects-' + theme + '-' + density + '-' + width + '.png'), scale: 'css', animations: 'disabled' });
      await leaf(firstSummary).click();
      await reader.getByRole('heading', { name: firstSummary }).waitFor();
      await projectSearch.fill('转动伞柄');
      await reader.getByRole('heading', { name: nextSummary }).waitFor();
      assert.equal(await editions.count(), 1);
      await projectSearch.press('Escape');
      await reader.getByRole('heading', { name: firstSummary }).waitFor();
      assert.equal(await editions.count(), 2);
      await leaf(nextSummary).click();
      await home.getByRole('tab', { name: /^知识树/ }).click();
    }
    const memory = home.getByLabel('自动记忆', { exact: true });
    const organize = home.getByRole('button', { name: '整理', exact: true });
    await memory.click();
    await home.locator('.knowledge-progress').filter({ hasText: '自动记忆已关闭' }).waitFor();
    assert.ok(await organize.isDisabled());
    assert.equal((await call('state.get')).autoMemoryEnabled, false);
    await memory.click();
    await home.locator('.knowledge-progress').filter({ hasText: '自动记忆已关闭' }).waitFor({ state: 'hidden' });
    const before = mock.requests.length;
    await home.getByRole('button', { name: '整理', exact: true }).click();
    await home.locator('.knowledge-progress').filter({ hasText: '没有需要更新的内容' }).waitFor();
    assert.deepEqual((await call('state.get')).distillations, distillations);
    assert.equal(mock.requests.length, before);
    await reader.getByRole('button', { name: '在新聊天中引用' }).click();
    await page.getByRole('button', { name: '移除上下文 ' + title }).waitFor();
    assert.equal(mock.requests.length, before);
    assert.deepEqual(failures, []);
    assert.deepEqual(errors, []);
    console.log('Passed: cross-chat topic synthesis, correction, retry, stable IDs, no quotes, search, folding, chapter links, idempotent organization, citation, alignment and four themed layouts.');
  } catch (error) {
    if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'failure.png'), scale: 'css' });
    throw error;
  } finally {
    if (app) await app.close();
    mock.server.closeAllConnections();
    await new Promise(resolve => mock.server.close(resolve));
    await fs.rm(data, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
