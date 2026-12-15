import { isOfficialOpenAI } from '../../shared/openai-source';
import type { AppState, Source } from '../../shared/types';

export type GuideTrack = 'chat' | 'image';
export type GuideSetup = { track: GuideTrack; step: 'source' | 'model' | 'default' };
export const examples = {
  chat: '帮我把明天的工作分成三个时间段，给我一份简短的日程示例。',
  image: '生成一张水墨画，湖面有一叶扁舟，远处的山间藏着一座小亭。',
};
export const guidePreference = 'workday.guide.auto';
type GuideStorage = Pick<Storage, 'getItem' | 'setItem'>;

export function claimGuide({ appVersion, releaseGuide }: Pick<AppState, 'appVersion' | 'releaseGuide'>,
  storage: GuideStorage): boolean {
  if (releaseGuide !== 'models') return false;
  const key = `workday.guide.seen.${appVersion}`;
  if (storage.getItem(key)) return false;
  // Turning reminders back on applies to future releases, never to a previously skipped one.
  storage.setItem(key, '1');
  return storage.getItem(guidePreference) !== 'off';
}

function eligibleSource(source: Source, track: GuideTrack) {
  return source.enabled && (track === 'chat' || source.protocol !== 'codex-cli') &&
    (!isOfficialOpenAI(source.baseUrl) || source.credentialConfigured);
}

export function guideSource(sources: Source[], track: GuideTrack) {
  const eligible = sources.filter(s => eligibleSource(s, track));
  return eligible.find(s => isOfficialOpenAI(s.baseUrl)) ?? eligible[0];
}

export function guideStep({ sources, defaultModel, imageGeneration }: Pick<AppState, 'sources' | 'defaultModel' | 'imageGeneration'>, track: GuideTrack) {
  const chat = track === 'chat';
  const preferred = chat ? defaultModel : imageGeneration?.primary;
  let step: GuideSetup['step'] = 'source';
  for (const source of sources) {
    if (!eligibleSource(source, track)) continue;
    if (step === 'source') step = 'model';
    const ids = chat ? source.chatModelIds : source.imageModelIds;
    for (const model of source.models) {
      if (!ids?.includes(model.id) || (chat && model.supportsChat === false)) continue;
      if (preferred?.sourceId === source.id && preferred.modelId === model.id) return 'try';
      step = 'default';
    }
  }
  return step;
}

export const guideActions = {
  source: '添加模型源',
  model: '去添加模型',
  default: '选择默认模型',
  try: '到首页填入示例',
};
