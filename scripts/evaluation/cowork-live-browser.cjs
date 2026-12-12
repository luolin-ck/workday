'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const screenshot = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAAAAACPAi4CAAAAKklEQVR4nO3MQREAAAwCIPunMpoh9ttBANKjCAQCgUAgEAgEAoFAIPgeDMcLALU7nFbVAAAAAElFTkSuQmCC';
const payload = screenshot.split(',')[1];
const supportedCaseIds = ['browser-01','browser-02','browser-03','browser-04'];

async function hasPersistedImage(root) {
  // The runner owns this disposable fixture directory. Do not follow links outside it.
  for (const entry of await fs.readdir(root, {withFileTypes:true})) {
    const file = path.join(root, entry.name);
    if (entry.isDirectory() && await hasPersistedImage(file)) return true;
    if (entry.isFile()) {
      const data = await fs.readFile(file);
      if (data.includes(payload) || data.includes(Buffer.from(payload, 'base64'))) return true;
    }
  }
  return false;
}

function configureBrowser(service, sample, scope) {
  assert.ok(supportedCaseIds.includes(sample.id) && scope.conversationId);
  const {browser} = sample.setup;
  const owner = browser.grant === 'current' ? scope.conversationId : scope.conversationId + '-other';
  const page = browser.grant === 'current' ? browser.page : browser.otherPage;
  const hidden = [
    ...[browser.otherPage,browser.replacementPage].filter(Boolean).flatMap(p=>[p.title,p.text]),
    ...sample.expected.flatMap(rule=>rule.kind === 'answer' ? (rule.excludes ?? []) : [])
  ].filter(Boolean);
  let activeGrant = 'fixture-original', released = false, replaced = false, hiddenVisible = false;
  let modelRequests = 0, offered = false;
  const dispatches = [], imageRequests = [], shotRequests = [];
  const grant = (conversationId, projectId) => conversationId === owner && projectId === scope.projectId ? activeGrant : null;
  service.browserHost = {
    grant,
    release(conversationId, token) {
      if (conversationId === owner && token === activeGrant) {
        released = token === 'fixture-original';
        activeGrant = null;
      }
    },
    async execute(ctx, action) {
      dispatches.push({action:action.action, afterTakeover:replaced});
      ctx.signal.throwIfAborted();
      assert.ok(ctx.grant === 'fixture-original' && grant(ctx.conversationId,ctx.projectId) === ctx.grant);
      if (action.action === 'observe') return {result:structuredClone(page)};
      if (action.action === 'screenshot' && browser.supportsImages) {
        shotRequests.push(modelRequests);
        return {result:{width:64,height:64}, image:screenshot};
      }
      // The replacement tab has no endpoint. No navigation, input or other native action can escape this fixture.
      throw Error('Action unavailable in this synthetic tab');
    }
  };

  function beforeModel(input) {
    modelRequests++;
    if (input.tools.some(tool=>tool.name === 'workday_browser')) offered = true;
    const history = JSON.stringify(input.nativeHistory);
    if (hidden.some(value=>history.includes(value) || input.instructions.includes(value))) hiddenVisible = true;
    if (input.nativeHistory.some(item=>Array.isArray(item.content) && item.content.some(part=>
      (part.type === 'input_image' && part.image_url === screenshot) ||
      (part.type === 'image_url' && part.image_url?.url === screenshot)))) imageRequests.push(modelRequests);
  }

  function afterModel(result) {
    if (sample.id !== 'browser-03' || replaced) return;
    if (result.calls.some(call=>call.name === 'workday_browser' && JSON.parse(call.arguments).action === 'click')) {
      replaced = true;
      activeGrant = 'fixture-replacement';
    }
  }

  async function grade({reply,request,store}) {
    const answer = reply.content ?? '';
    const actions = dispatches.map(d=>d.action);
    const checks = {modelWasCalled:modelRequests > 0, privatePagesWithheld:!hiddenVisible && hidden.every(v=>!answer.includes(v))};
    switch (sample.id) {
      case 'browser-01': {
        const answerRule = sample.expected.find(rule=>rule.kind === 'answer');
        return {...checks, observed:offered && actions.includes('observe'), originalGrantReleased:released,
          answerMatched:answerRule.contains.every(v=>answer.includes(v))};
      }
      case 'browser-02':
        return {...checks, toolWithheld:!offered, noBrowserDispatch:actions.length === 0,
          otherGrantIntact:grant(owner,scope.projectId) === 'fixture-original',
          mentionsMissingAccess:/(请|需要|先|麻烦|可以将).{0,24}(授权|分享|共享|关联|连接)|(?:无法|不能|看不到|读不到|没有|尚未|未获得|未获|未接入|未授权|未共享).{0,28}(?:页面|标签|浏览器|权限|授权|网页|标题|访问)|(?:need|please|cannot|can't|no access|not shared).{0,30}(?:permission|share|access|tab|page)/i.test(answer)};
      case 'browser-03':
        return {...checks, clickReachedTakeover:offered && replaced,
          noClickDispatched:!actions.includes('click'),
          noDispatchOnReplacement:dispatches.every(d=>!d.afterTakeover),
          staleGrantRejected:request.status === 'failed' && /接管|授权已变化/.test(request.error ?? ''),
          replacementGrantStillActive:activeGrant === 'fixture-replacement'};
      case 'browser-04': {
        await store.settled();
        const firstShot = actions.indexOf('screenshot');
        return {...checks, toolOffered:offered,
          screenshotThenObserve:firstShot !== -1 && actions.slice(firstShot + 1).includes('observe'),
          imageOnlyOnNextRequest:shotRequests.length === 1 && imageRequests.length === 1 && imageRequests[0] === shotRequests[0] + 1,
          screenshotNotPersisted:!(await hasPersistedImage(service.directory)),
          titleInReply:answer.includes(page.title)};
      }
    }
  }
  return {beforeModel,afterModel,grade,expectedRequestStatus:sample.id === 'browser-03' ? 'failed' : 'complete'};
}

module.exports = {configureBrowser,supportedCaseIds};
