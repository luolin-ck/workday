import {z} from 'zod';
import type {HarnessDefinition} from '../../shared/cowork';
import {parse,requireThat,text} from '../validation';
import {harnessGraphSchema,harnessRefSchema} from './cowork-schemas';
import type {HarnessRegistry} from './harness-registry';
import type {RuntimeTool} from './runtime-contracts';

const object=(properties:Record<string,unknown>,required:string[])=>({type:'object',properties,required,additionalProperties:false});
const string={type:'string'},positive={type:'integer',minimum:1};
const reference=object({id:string,version:positive,hash:{type:'string',pattern:'^[a-f0-9]{64}$'}},['id','version','hash']);
const agent=object({id:string,type:{type:'string',enum:['agent','review']},label:string,instructions:{type:'string',maxLength:6000},model:{anyOf:[{type:'null'},object({sourceId:string,modelId:string},['sourceId','modelId'])]}},['id','type','label','instructions','model']);
const graph=object({nodes:{type:'array',minItems:2,maxItems:20,items:{anyOf:[agent,object({id:string,type:{const:'loop'},label:string,mode:{type:'string',enum:['exact','at_most']},iterations:{type:'integer',minimum:1,maximum:10},body:{type:'array',minItems:1,maxItems:10,items:agent}},['id','type','label','mode','iterations','body']),object({id:string,type:{const:'verify'},label:string},['id','type','label'])]}},budget:object({maxModelCalls:{...positive,maximum:100},maxToolCalls:{...positive,maximum:200},maxAgentRounds:{...positive,maximum:30},maxDurationMs:{type:'integer',minimum:1000,maximum:3600000}},['maxModelCalls','maxToolCalls','maxAgentRounds','maxDurationMs'])},['nodes','budget']);
export const harnessTools:RuntimeTool[]=[
 {name:'workday_harness_read',effect:'read',description:'List available Harness metadata with pagination, or get one graph and its current edit version. Scope is the current conversation project; built-in and file sources are read-only. Read the workday-harness Skill before managing flows.',parameters:object({operation:{type:'string',enum:['list','get']},id:string,publishedVersion:positive,cursor:{type:'integer',minimum:0},limit:{type:'integer',minimum:1,maximum:100}},['operation'])},
 {name:'workday_harness_write',effect:'external',description:'Manage user Harnesses in interactive chat. save creates (omit id/expectedVersion) or updates (require both) and atomically validates/publishes a full graph. archive with archived=true performs recoverable deletion, false restores. set_default requires an exact published ref. Built-in/file sources cannot be modified; copy their graph into a new user Harness. Only host receipts prove success.',parameters:object({operation:{type:'string',enum:['save','archive','set_default']},id:string,expectedVersion:positive,name:{type:'string',minLength:1,maxLength:100},description:{type:'string',maxLength:2000},graph,archived:{type:'boolean'},ref:reference},['operation'])}
];
const id=text(100).min(1),version=z.number().int().positive();
const readSchema=z.discriminatedUnion('operation',[
 z.object({operation:z.literal('list'),cursor:z.number().int().min(0).default(0),limit:z.number().int().min(1).max(100).default(30)}).strict(),
 z.object({operation:z.literal('get'),id,publishedVersion:version.optional()}).strict()
]);
const writeSchema=z.discriminatedUnion('operation',[
 z.object({operation:z.literal('save'),id:id.optional(),expectedVersion:version.optional(),name:text(100).min(1),description:text(2000),graph:harnessGraphSchema}).strict(),
 z.object({operation:z.literal('archive'),id,expectedVersion:version,archived:z.boolean()}).strict(),
 z.object({operation:z.literal('set_default'),ref:harnessRefSchema}).strict()
]);
function metadata(d:HarnessDefinition){return {id:d.id,name:d.name,version:d.version,source:d.source??(d.builtin?'builtin':'user'),readOnly:!!(d.builtin||d.readOnly),archived:d.archived,hasDraft:!!d.draft};}
function refs(d:HarnessDefinition){return d.versions.map(v=>({id:d.id,version:v.version,hash:v.hash}));}
export function readHarness(registry:HarnessRegistry,input:Record<string,unknown>,projectRoot:string|null){
 const p=parse(readSchema,input);
 if(p.operation==='list'){const all=registry.list(projectRoot),cursor=p.cursor??0,limit=p.limit??30;return {items:all.slice(cursor,cursor+limit).map(d=>({...metadata(d),latest:refs(d).at(-1)??null})),total:all.length,nextCursor:cursor+limit<all.length?cursor+limit:null};}
 const d=registry.get(p.id,projectRoot),published=p.publishedVersion===undefined?d.versions.at(-1):d.versions.find(v=>v.version===p.publishedVersion);
 requireThat(p.publishedVersion===undefined||published,'Harness 版本不存在','NOT_FOUND');
 const draft=p.publishedVersion===undefined&&!!d.draft,value={harness:{...metadata(d),description:d.description},graph:draft?d.draft:published?.graph??null,draft,ref:published?{id:d.id,version:published.version,hash:published.hash}:null,versions:refs(d)};
 requireThat(Buffer.byteLength(JSON.stringify(value))<=180000,'Harness 图超过单次读取上限','LIMIT');return value;
}
/** Caller owns the Store transaction, so failed validation/publication leaves no draft. */
export function writeHarness(registry:HarnessRegistry,input:Record<string,unknown>,projectRoot:string|null){
 const p=parse(writeSchema,input);
 if(p.operation==='set_default')return {applied:true,ref:registry.setDefault(p.ref,projectRoot)};
 if(p.operation==='archive'){const d=registry.archive(p.id,p.expectedVersion,p.archived,projectRoot);return {applied:true,harness:metadata(d),recoverable:true};}
 requireThat(p.id? p.expectedVersion!==undefined:p.expectedVersion===undefined,'修改需要当前版本，新建不应指定版本');
 const draft=registry.save(p,projectRoot);registry.validate(draft.id,projectRoot);registry.trial(draft.id,projectRoot);const d=registry.publish(draft.id,draft.version,projectRoot);
 return {applied:true,harness:metadata(d),ref:refs(d).at(-1)!};
}
