import {it,expect,vi} from 'vitest';
import {fixture} from '../fixtures/chat-service';
it('publishes the open canvas, pins immutable versions and protects scheduled dependencies',async()=>{
 const f=await fixture();
 const graph={'1':{class_type:'Text',inputs:{text:'{{prompt}}'}}};
 const canvas={open:vi.fn(),importGraph:vi.fn(),viewport:vi.fn(),exportGraph:vi.fn(async()=>graph)};
 f.service.comfy.canvas=canvas;
 const connect=vi.spyOn(f.service.comfy,'connect').mockResolvedValue();
 await f.service.call('comfy.open',{});
 expect(connect).toHaveBeenCalled();expect(canvas.open).toHaveBeenCalled();
 const flow=await f.service.call('comfy.save',{name:'测试'});
 expect(flow.usesPrompt).toBe(true);
 graph['1'].inputs.text='other';
 const second=await f.service.call('comfy.save',{name:'测试',json:JSON.stringify(graph)});
 expect(second.ref.hash).not.toBe(flow.ref.hash);
 expect((await f.service.call('state.get',{})).comfyWorkflows).toContainEqual(flow);
 await f.service.call('schedules.save',{name:'计划',projectId:null,harness:flow.ref,prompt:'测试',
  model:{sourceId:'4ed0af0f-7c20-4536-af5c-261cb82b7e01',modelId:'ComfyUI'},
  context:{date:null,taskIds:[],knowledgeRefs:[],skillRef:null,mcpRefs:[]},spec:{kind:'daily',time:'09:00',timezone:'Asia/Shanghai'}});
 await expect(f.service.call('comfy.remove',{ref:flow.ref})).rejects.toThrow('定时任务');
 await f.service.call('comfy.remove',{ref:second.ref});
 expect((await f.service.call('state.get',{})).comfyWorkflows).not.toContainEqual(second);
});
it('keeps the native view inside the window and blocks non-local navigation and external requests',async()=>{
 const {comfyBounds,allowedCanvasURL}=await import('../../src/main/comfy/canvas-policy');
 expect(comfyBounds({x:70,y:55,width:9999,height:780},1.5,900,680)).toEqual({x:105,y:83,width:795,height:597});
 expect(comfyBounds({x:999,y:0,width:10,height:10},1,500,680)).toBeNull();
 expect(allowedCanvasURL('http://127.0.0.1:8188/')).toBe(true);
 expect(allowedCanvasURL('ws://127.0.0.1:8188/ws?clientId=1')).toBe(true);
 for(const url of ['https://example.org','http://127.0.0.1:8188@example.org','file:///tmp/x','http://localhost:3000','http://127.0.0.1:8189/'])expect(allowedCanvasURL(url)).toBe(false);
});
