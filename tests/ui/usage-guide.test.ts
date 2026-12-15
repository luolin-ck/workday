import { expect, it } from 'vitest';
import * as releases from '../../src/main/version';
import { claimGuide, examples, guidePreference, guideStep } from '../../src/renderer/settings/usage-guide';
import { isImageRequest } from '../../src/shared/image-request';
import { OPENAI_BASE_URL } from '../../src/shared/openai-source';
import type { Source } from '../../src/shared/types';

it('opts in only the exact installed release, not the previous or a future patch', () => {
  expect(releases).toHaveProperty('guideForVersion');
  expect(releases.guideForVersion('0.2.10')).toBeUndefined();
  expect(releases.guideForVersion('0.2.11')).toBe('models');
  expect(releases.guideForVersion('0.2.110')).toBeUndefined();
  expect(releases.guideForVersion('0.2.11-beta')).toBeUndefined();
});

it('remembers each selected version separately, including after rollback and opting back in', () => {
  const data = new Map<string,string>();
  const storage = { getItem: (key:string) => data.get(key) ?? null, setItem: (k:string,v:string) => data.set(k,v) };
  const eligible = { appVersion: '1.3.0', releaseGuide: 'models' as const };
  expect(claimGuide({appVersion:'1.3.0'},storage)).toBe(false);
  expect(data.size).toBe(0);
  expect(claimGuide(eligible,storage)).toBe(true);
  expect(claimGuide(eligible,storage)).toBe(false);
  storage.setItem(guidePreference,'off');
  expect(claimGuide({...eligible, appVersion:'1.4.0'},storage)).toBe(false);
  storage.setItem(guidePreference,'on');
  expect(claimGuide({...eligible, appVersion:'1.4.0'},storage)).toBe(false);
  expect(claimGuide({...eligible, appVersion:'1.5.0'},storage)).toBe(true);
  expect(claimGuide(eligible,storage)).toBe(false);
});

it('routes the examples to different composer modes without requiring a chat model for an image', () => {
  expect(isImageRequest(examples.chat)).toBe(false);
  expect(isImageRequest(examples.image)).toBe(true);
  const source: Source = { id:'s', version:1, createdAt:'', updatedAt:'', name:'OpenAI', baseUrl:OPENAI_BASE_URL,
    enabled:true, configVersion:1, credentialConfigured:true, testedAt:null, testStatus:null,
    models:[{id:'a',name:'A',supportsTools:false},{id:'b',name:'B',supportsChat:false,supportsTools:false}] };
  const state = { sources:[source], defaultModel:null, imageGeneration:{primary:null, fallback:null} };
  expect(guideStep({...state,sources:[]},'chat')).toBe('source');
  expect(guideStep(state,'chat')).toBe('model');
  source.chatModelIds = ['a'];
  expect(guideStep(state,'chat')).toBe('default');
  expect(guideStep({...state, defaultModel:{sourceId:'s',modelId:'a'}},'chat')).toBe('try');
  expect(guideStep(state,'image')).toBe('model');
  source.imageModelIds = ['b'];
  expect(guideStep(state,'image')).toBe('default');
  const image = { ...state, imageGeneration:{primary:{sourceId:'s',modelId:'b'},fallback:null} };
  expect(guideStep(image,'image')).toBe('try');
  source.enabled = false;
  expect(guideStep(image,'image')).toBe('source');
  source.enabled = true;
  source.credentialConfigured = false;
  expect(guideStep(image,'image')).toBe('source');
  source.protocol = 'codex-cli';
  source.baseUrl = '';
  expect(guideStep(state,'chat')).toBe('default');
  expect(guideStep(image,'image')).toBe('source');
});
