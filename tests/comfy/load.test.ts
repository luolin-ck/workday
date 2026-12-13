import {expect,it,vi} from 'vitest';
import {fixture} from '../fixtures/chat-service';
import {OPERATIONS} from '../../src/shared/api';

const graph={'1':{class_type:'EmptyImage',inputs:{width:64}}};

it('loads the checked graph by reference, rejects caller-supplied graphs and never executes it',async()=>{
 const {service}=await fixture();
 const canvas={open:vi.fn(),viewport:vi.fn(),exportGraph:vi.fn(),importGraph:vi.fn()};
 service.comfy.canvas=canvas;
 const connect=vi.spyOn(service.comfy,'connect').mockResolvedValue();
 const execute=vi.spyOn(service.comfy,'execute');
 const flow=await service.call('comfy.save',{name:'示例',json:JSON.stringify(graph)});
 expect(OPERATIONS).toContain('comfy.load');
 await expect(service.call('comfy.load',{ref:flow.ref,graph})).rejects.toThrow();
 await expect(service.call('comfy.load',{ref:{...flow.ref,hash:'0'.repeat(64)}})).rejects.toThrow();
 expect(connect).not.toHaveBeenCalled();
 await expect(service.call('comfy.load',{ref:flow.ref})).resolves.toBe(true);
 expect(canvas.open).toHaveBeenCalledTimes(1);
 expect(canvas.importGraph).toHaveBeenCalledWith(graph);
 expect(execute).not.toHaveBeenCalled();
});

it('an old binding removed during cold start cannot be loaded',async()=>{
 const {service}=await fixture();
 const canvas={open:vi.fn(),viewport:vi.fn(),exportGraph:vi.fn(),importGraph:vi.fn()};
 service.comfy.canvas=canvas;
 const flow=await service.call('comfy.save',{name:'示例',json:JSON.stringify(graph)});
 vi.spyOn(service.comfy,'connect').mockImplementation(async()=>service.comfy.flows.remove(flow.ref));
 await expect(service.call('comfy.load',{ref:flow.ref})).rejects.toThrow(/更改/);
 expect(canvas.importGraph).not.toHaveBeenCalled();
});
