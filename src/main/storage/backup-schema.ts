import {assistantBinding} from '../validation';
import {storedMeeting} from '../calendar/local-meetings';
import {modelResourcesSchema} from '../cowork/resource-feedback';
import {z} from 'zod';
import {handbookSchemas} from './handbook-backup';
import {articleContent} from '../knowledge/articles';
import {summaryText} from '../knowledge/project-summaries';
import {harnessRefSchema,modelProtocolSchema} from '../cowork/cowork-schemas';
import {harnessBackupSchema,workBackupSchema} from '../cowork/backup-schemas';
import {id,date,text,context,model,taskPriority,projectId,knowledgeCategory,projectDirectory,repositoryRef,action,spec,scheduleContext} from '../validation';
import {mediaSchema} from '../media/image-generation';
import {normalizeSnapshot} from '../chat/chat-protocol';
import {messageMetricsSchema} from '../chat/message-metrics';
import {maxActivityText,maxReplyActivities} from '../../shared/chat-stream';
const stamp=z.string().datetime({offset:true});
const base={id,version:z.number().int().positive(),createdAt:stamp,updatedAt:stamp};
const owner=id.nullable();
const activityFields={id:text(300).min(1),status:z.enum(['running','complete','ended'])};
const messageParts=z.array(z.discriminatedUnion('type',[
 z.object({type:z.literal('text'),text:z.string().max(200000)}).strict(),
 z.object({type:z.literal('tool'),id:text(300).min(1)}).strict(),
 z.object({type:z.literal('activity'),activity:z.union([
  z.object({...activityFields,kind:z.enum(['commentary','summary']),text:z.string().min(1).max(maxActivityText)}).strict(),
  z.object({...activityFields,kind:z.literal('compaction')}).strict()
 ])}).strict()
])).refine(parts=>parts.filter(p=>p.type==='activity').length<=maxReplyActivities);

const tool=z.object({name:text(300).min(1),description:text(3000).optional(),inputSchema:z.record(z.unknown())});
const fingerprints=z.array(z.string().regex(/^[0-9a-f]{64}$/)).min(1);
export const backupSchemas:Record<string,z.ZodTypeAny>={
 ...handbookSchemas,localMeetings:storedMeeting,
 harnesses:harnessBackupSchema,workSessions:workBackupSchema,
 tasks:z.object({...base,priority:taskPriority.default('P2'),title:text(300).min(1),notes:text(),date,dueDate:date.nullable().default(null),projectId,completed:z.boolean(),completedDate:date.nullable().optional(),deletedAt:stamp.nullable(),dayOrder:z.object({date,position:z.number().int().min(0).max(9999)}).strict().optional()}).strict().refine(task=>!task.completed||task.completedDate!==null,'已完成事项须有完成日期').transform(task=>({...task,completedDate:task.completed?task.completedDate??task.date:null})),
 projects:z.object({...base,name:text(100).min(1),description:text(),directory:projectDirectory.nullable().default(null),repository:repositoryRef.nullable().default(null),archived:z.boolean()}).strict(),
 conversations:z.object({...base,restoredDrafts:z.array(z.object({id,text:text(30000).min(1).refine(value=>!!value.trim())}).strict()).max(100).refine(drafts=>new Set(drafts.map(d=>d.id)).size===drafts.length).optional(),engine:text(80).optional(),harness:harnessRefSchema.optional(),componentMode:z.object({kind:z.enum(['skill','mcp','plugin']),intent:z.enum(['create','import'])}).strict().optional(),title:text(200).min(1),projectId,model:model.nullable(),context,activeRequestId:z.null(),archived:z.boolean().default(false)}).strict(),
 messages:z.object({parts:messageParts.optional(),metrics:messageMetricsSchema.optional(),media:z.array(mediaSchema).max(6).optional(),imageJobId:id.optional(),id,conversationId:id,requestId:id,role:z.enum(['user','assistant','tool']),content:text(200000),status:z.enum(['complete','failed','cancelled']),createdAt:stamp,replyToMessageId:id.optional(),toolCallId:text(300).optional(),toolCalls:z.array(z.object({id:text(300).min(1),name:text(300),arguments:text(200000),kind:z.enum(['project','skill','component','media','workday']).optional(),mcpId:id.optional(),capabilityName:text(300).optional(),result:text(200000).optional(),status:z.enum(['running','skipped','success','failed','unknown']).optional()}).strict()).optional(),snapshot:z.unknown().optional().transform(normalizeSnapshot),error:text(2000).optional()}).strict(),
 sources:z.object({...base,protocol:modelProtocolSchema.optional(),configVersion:z.number().int().positive(),name:text(100).min(1),baseUrl:text(1000),enabled:z.literal(false),models:z.array(z.object({id:text(200).min(1),name:text(200).min(1),resources:modelResourcesSchema.optional(),supportsTools:z.boolean(),supportsChat:z.boolean().optional(),toolPolicy:z.enum(['auto','disabled']).optional(),toolObservation:z.object({status:z.enum(['supported','unsupported']),sourceVersion:z.number().int().positive(),checkedAt:z.string().datetime({offset:true})}).strict().optional()}).strict()).max(100),chatModelIds:z.array(text(200).min(1)).max(100).optional(),imageModelIds:z.array(text(200).min(1)).max(100).optional(),videoModelIds:z.array(text(200).min(1)).max(100).optional(),audioModelIds:z.array(text(200).min(1)).max(100).optional(),credentialConfigured:z.literal(false),testedAt:z.null(),testStatus:z.null()}).strict(),
 knowledge:z.object({...base,name:text(200).min(1),content:z.string(),projectId,removed:z.boolean(),category:knowledgeCategory,
  memorySources:z.array(z.object({conversationId:id,messageId:id}).strict()).optional(),
  projectSummary:articleContent.pick({lead:true,sections:true}).extend({projectName:text(100).min(1),corrected:z.literal(true).optional()}).optional(),
  summaryProof:z.object({facts:fingerprints,messages:fingerprints}).strict().optional()
 }).strict().refine(doc=>doc.projectSummary
  ? !!doc.projectId&&!!doc.summaryProof&&doc.category==='项目总结'&&doc.content===summaryText(doc.projectSummary)
  : !doc.summaryProof,'项目总结正文与资料不一致'),
 skills:z.object({...base,name:text(200).min(1),description:text(20000),descriptionZh:text(20000).optional(),content:text(100000),enabled:z.boolean(),ownerPluginId:owner,installation:z.object({root:z.string().regex(/^(skills|plugins)\/[a-f0-9-]{36}$/),entry:text(1000).min(1),treeHash:z.string().regex(/^[a-f0-9]{64}$/),sourceKey:z.string().regex(/^[a-f0-9]{64}$/).optional(),origin:z.object({repository:z.literal('huggingface/skills'),revision:z.string().regex(/^[a-f0-9]{40}$/),license:text(100).min(1)}).strict().optional()}).strict().optional()}).strict(),
 mcpServers:z.object({...base,name:text(200).min(1),transport:z.enum(['stdio','http']),command:text(1000),args:z.array(text(2000)).max(50),url:text(1000),enabled:z.literal(false),ownerPluginId:owner,configVersion:z.number().int().positive(),credentialConfigured:z.literal(false),tools:z.array(tool).max(100),resources:z.array(z.object({uri:text(2000),name:text(200)})).max(100),prompts:z.array(z.object({name:text(200)})).max(100),discoveredAt:z.null(),configurationReason:text(3000).optional(),packageEntry:text(1000).optional()}).strict(),
 plugins:z.object({...base,pluginKey:z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/),name:text(200),description:text(20000),descriptionZh:text(20000).optional(),packageVersion:text(200).min(1),versionDeclared:z.boolean().optional(),enabled:z.boolean(),skillIds:z.array(id).max(5000),mcpIds:z.array(id).max(100),format:z.enum(['workday','portable','legacy']).optional(),declarations:z.object({apps:z.array(text(200)).max(100),hooks:z.boolean()}).strict().optional(),fileHash:z.string().regex(/^[a-f0-9]{64}$/).optional()}).strict(),
 drafts:z.union([z.object({...base,kind:z.literal('component'),conversationId:id,messageId:id,requestId:id,componentKind:z.enum(['skill','mcp','plugin']),name:text(4000),description:text(20000),descriptionZh:text(20000).optional(),source:text(1000),digest:z.string().regex(/^[a-f0-9]{64}$/),files:z.array(z.object({path:text(1000),bytes:z.number().int().min(0),text:text(12000).optional()}).strict()).max(5000),components:z.array(z.object({kind:z.enum(['skill','mcp','plugin']),name:text(200),action:z.enum(['create','update']),expectedVersion:z.number().int().positive().optional()}).strict()).max(5101),servers:z.array(z.object({name:text(200),transport:z.enum(['stdio','http']),command:text(1000),args:z.array(text(2000)).max(50),url:text(1000),configurationReason:text(3000).optional()}).strict()).max(100).optional(),status:z.literal('unavailable'),error:text(2000).optional()}).strict(),z.object({...base,kind:z.literal('file'),conversationId:id,messageId:id,projectId:id,requestId:id,file:z.object({path:text(512).min(1),before:text(12000).nullable(),after:text(12000),beforeHash:z.string().regex(/^[a-f0-9]{64}$/).nullable(),afterHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict(),binding:z.null(),status:z.literal('unavailable'),error:text(2000).optional()}).strict(),z.object({...base,kind:z.literal('task').optional(),conversationId:id,messageId:id,projectId,taskIds:z.array(id).max(100),actions:z.array(action).min(1).max(50),status:z.enum(['pending','applied','discarded','needsConfirmation','undone']),appliedTaskIds:z.array(id).max(50)}).strict()]),
 schedules:z.object({...base,assistant:assistantBinding.optional(),chatCreation:z.object({messageId:id,key:z.string().regex(/^[a-f0-9]{64}$/)}).strict().optional(),harness:harnessRefSchema.optional(),name:text(100),prompt:text(30000),projectId,model,opponent:model.optional(),opponentVersion:z.number().int().positive().optional(),context:scheduleContext,spec,enabled:z.literal(false),status:z.literal('paused'),pauseReason:text(1000),nextRunAt:z.null(),nextSlot:z.null(),sourceVersion:z.number().int().positive().optional()}).strict(),
 runs:z.object({id,scheduleId:id,triggerType:z.enum(['auto','manual']),triggerId:id.nullable(),scheduledFor:stamp.nullable(),startedAt:stamp,endedAt:stamp.nullable(),status:z.enum(['success','failed','cancelled','interrupted','missed']),conversationId:id.nullable(),error:text(2000).nullable(),model}).strict(),
 requests:z.array(z.never()),grants:z.array(z.never()),
 settings:z.union([z.object({id:z.literal('computer-use'),enabled:z.literal(false)}).strict(),z.object({id:z.literal('knowledge-memory'),enabled:z.boolean()}).strict(),z.object({id:z.literal('default-harness'),ref:harnessRefSchema}).strict(),z.object({id:z.literal('default'),model:model.nullable()}).strict(),z.object({id:z.literal('image-generation'),primary:model.nullable(),fallback:model.nullable()}).strict()])
};
