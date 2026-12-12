import {describe,it,expect,vi,afterEach} from 'vitest';
import {imageIntent,ImageJobs} from '../../src/main/media/image-generation';
it('routes a colloquial image command while keeping discussion and negation in chat',()=>{
 for(const prompt of ['生个图，跳动的小猫','请帮我生张图：一只猫']) {
  expect(imageIntent(prompt)).toEqual({mode:'single',frameCount:1});
 }
 for(const prompt of ['别生个图，先讨论','把「生个图」这个按钮移一下','生个图为什么失败？','这个功能能生个图吗']) {
  expect(imageIntent(prompt)).toBeNull();
 }
});
describe('image generation host boundary (fake backend, no real model)',()=>{
 it('routes explicit image and 24 frame GIF requests only',()=>{expect(imageIntent('使用生图，生成24帧，最后拼成一个gif动图')).toEqual({mode:'sheet',frameCount:24});expect(imageIntent('画一张白熊图片')).toEqual({mode:'single',frameCount:1});expect(imageIntent('为什么生图不能合成GIF？')).toBeNull();expect(imageIntent('解释 GIF 的原理')).toBeNull();expect(()=>imageIntent('生图生成 25 帧并合成gif')).toThrow();});

});
import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import {randomUUID} from 'node:crypto';
it('rejects malformed reference images before invoking any fake backend',async()=>{const dir=await fs.mkdtemp('/private/tmp/workday-image-reference-'),jobs=new ImageJobs(dir);try{await expect(jobs.create({conversationId:randomUUID(),userMessageId:randomUUID()},'生成图片',{mode:'single',frameCount:1},[{name:'bad.png',mime:'image/png',size:10,dataUrl:'data:image/png;base64,YmFk'}])).rejects.toThrow();}finally{await fs.rm(dir,{recursive:true,force:true});}});

import {syntheticSheet} from '../fixtures/image-sheet';
import {backupImages,validateImages,restoreImages} from '../../src/main/media/image-backup';
const routing=()=>({primary:{sourceId:randomUUID(),modelId:'fixture-image',sourceVersion:1},fallback:null});
afterEach(()=>vi.unstubAllGlobals());
it('API bytes → real ImageIO 24 frames → media backup/restore; local retry never invokes model',async()=>{
 const dir=await fs.mkdtemp('/private/tmp/workday-image-integration-');
 try{const network=vi.fn(async()=>Response.json({data:[{b64_json:syntheticSheet().toString('base64')}]}));vi.stubGlobal('fetch',network);const jobs=new ImageJobs(dir,{resolve:()=>({baseUrl:'https://fixture.invalid/v1',secret:''})}),owner={conversationId:randomUUID(),userMessageId:randomUUID()},id=await jobs.create(owner,'生图生成24帧并合成GIF',{mode:'sheet',frameCount:24},[],routing());const first=await jobs.run(id,new AbortController().signal);
 expect(first.media.at(-1)?.frameCount).toBe(24);expect(first.frames).toHaveLength(24);expect(new Set(first.frames!.map(f=>f.sha256)).size).toBe(24);const repeated=await jobs.run(id,new AbortController().signal);expect(repeated.media.at(-1)?.sha256).toBe(first.media.at(-1)?.sha256);expect(network).toHaveBeenCalledTimes(1);
 const messages:any[]=[{id:owner.userMessageId,conversationId:owner.conversationId,role:'user'},{id:randomUUID(),conversationId:owner.conversationId,role:'assistant',imageJobId:id,media:repeated.media}];const images=await backupImages(messages,jobs);expect(Object.keys(images[id].files)).toHaveLength(26);expect(images[id].manifest.prompt).toBe('');expect(images[id].manifest.references).toEqual([]);expect(JSON.stringify(images)).not.toContain('Bearer');await validateImages(messages,images);const restored=path.join(dir,'restored');await fs.mkdir(restored);await restoreImages(restored,images);expect(await new ImageJobs(restored).read(repeated.media.at(-1)!)).toEqual(await jobs.read(repeated.media.at(-1)!));
 // Old manifest-v1 files have neither API routing nor attempts, but remain readable and locally composable.
 delete images[id].manifest.routing;delete images[id].manifest.attempts;await validateImages(messages,images);await restoreImages(restored,images);const legacy=await new ImageJobs(restored).run(id,new AbortController().signal);expect(legacy.media.at(-1)?.sha256).toBe(first.media.at(-1)?.sha256);expect(network).toHaveBeenCalledTimes(1);
 const damaged=structuredClone(images);damaged[id].files['source.png'].sha256='0'.repeat(64);await expect(validateImages(messages,damaged)).rejects.toThrow();await expect(jobs.read({...repeated.media[0],relativePath:'../elsewhere'})).rejects.toThrow();
 }finally{await fs.rm(dir,{recursive:true,force:true});}
},60000);
it('never rebinds a pending legacy Codex job to the current API policy',async()=>{const dir=await fs.mkdtemp('/private/tmp/workday-image-legacy-job-');try{const network=vi.fn();vi.stubGlobal('fetch',network);const jobs=new ImageJobs(dir),id=await jobs.create({conversationId:randomUUID(),userMessageId:randomUUID()},'生成图片',{mode:'single',frameCount:1});await expect(jobs.run(id,new AbortController().signal)).rejects.toThrow('旧版');expect(network).not.toHaveBeenCalled();}finally{await fs.rm(dir,{recursive:true,force:true});}});
it('accepts polite action requests but excludes negation and product discussion',()=>{expect(imageIntent('能帮我生成24帧并合成GIF吗？')).toEqual({mode:'sheet',frameCount:24});expect(imageIntent('不要生图，先看看图片')).toBeNull();expect(imageIntent('修改生成图片按钮')).toBeNull();expect(imageIntent('生成图片为什么失败')).toBeNull();});
