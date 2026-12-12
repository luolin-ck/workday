import {expect,it} from 'vitest';
import {readModelCatalog} from '../../src/main/model-catalog';
import type {Source} from '../../src/shared/types';
it('keeps model discovery unknown instead of declaring tool support absent',async()=>{
 const source={baseUrl:'https://fixture.invalid/v1',models:[]} as unknown as Source;
 const models=await readModelCatalog(new Response(JSON.stringify({data:[{id:'agent'}]})),source);
 expect(models[0]).toMatchObject({id:'agent',supportsTools:false,toolPolicy:'auto'});
});
it('preserves an explicit disabled policy when refreshing a model catalog',async()=>{
 const source={baseUrl:'https://fixture.invalid/v1',models:[{id:'agent',name:'agent',supportsTools:false,toolPolicy:'disabled'}]} as unknown as Source;
 const models=await readModelCatalog(new Response(JSON.stringify({data:[{id:'agent'}]})),source);
 expect(models[0]).toMatchObject({toolPolicy:'disabled'});
});
