import {z} from 'zod';
import {model,text} from '../validation';

const nodeId=z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const label=text(100).min(1);
export const modelProtocolSchema=z.enum(['responses','chat-completions','codex-cli']);
export const harnessRefSchema=z.object({id:z.string().min(1).max(100),version:z.number().int().positive(),hash:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const legacyWorkBudgetSchema=z.object({maxModelCalls:z.number().int().min(1).max(100),maxToolCalls:z.number().int().min(1).max(200),maxDurationMs:z.number().int().min(1000).max(3600000),maxAgentRounds:z.number().int().min(1).max(30)}).strict();
export const harnessAgentSchema=z.object({id:nodeId,type:z.enum(['agent','review']),label,instructions:text(6000),model:model.nullable()}).strict();
export const harnessGraphSchema=z.object({
 nodes:z.array(z.union([harnessAgentSchema,z.object({id:nodeId,type:z.literal('plan'),label}).strict(),z.object({id:nodeId,type:z.literal('loop'),label,mode:z.enum(['exact','at_most']),iterations:z.number().int().min(1).max(10),body:z.array(harnessAgentSchema).min(1).max(10)}).strict(),z.object({id:nodeId,type:z.literal('verify'),label}).strict()])).min(2).max(20),
 budget:legacyWorkBudgetSchema.optional()
}).strict();
export const reviewReportSchema=z.object({candidateHash:z.string().regex(/^[a-f0-9]{64}$/),verdict:z.enum(['pass','revise']),findings:z.array(z.object({message:text(2000).min(1),evidence:text(2000).min(1)}).strict()).max(20)}).strict();
