import {z} from 'zod';
import {id,model,text,versionRef} from '../validation';

const meeting=z.object({id:text(4096).trim().min(1),title:text(2048),start:text(80),end:text(80),
  allDay:z.boolean(),startDate:text(10).nullable(),endDate:text(10).nullable()}).strict()
  .refine(m=>Date.parse(m.start)<Date.parse(m.end));
const name=z.string().trim().min(1).max(120);
const content=z.string().trim().min(1).max(10000);
export const meetingCommand=z.union([
  z.object({type:z.enum(['state','install','cancelInstall','remove'])}).strict(),
  z.object({type:z.literal('autoMinutes'),enabled:z.boolean()}).strict(),
  z.object({type:z.enum(['start','show']),meeting}).strict(),
  z.object({type:z.enum(['pause','resume','finish','cancelStart']),id}).strict(),
  z.object({type:z.literal('speakerCount'),id,count:z.number().int().min(0).max(8)}).strict(),
  z.object({type:z.literal('open'),id:id.nullable()}).strict(),
  z.object({type:z.literal('note'),id,text:content}).strict(),
  z.object({type:z.literal('saveNote'),text:content}).strict(),
  versionRef.extend({type:z.literal('rename'),speaker:name,name}),
  versionRef.extend({type:z.literal('revise'),turnId:id,text:content,speaker:name.optional()}),
  versionRef.extend({type:z.literal('split'),turnId:id,at:z.number().int().positive().max(10000)}),
  versionRef.extend({type:z.literal('merge'),turnId:id}),
  versionRef.extend({type:z.literal('summarize'),model,configVersion:z.number().int().positive()}),
  versionRef.extend({type:z.literal('delete')})
]);
