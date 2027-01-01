import {deliveryCommandSchema} from './calendar/assistant-delivery';
import {assistantBinding} from './validation';
import {saveMeetingInput} from './calendar/local-meetings';
import {articleContent} from './knowledge/articles';
import {modelResourcesSchema} from './cowork/resource-feedback';
import {harnessGraphSchema,harnessRefSchema,modelProtocolSchema} from './cowork/cowork-schemas';
import {z} from 'zod';
import {DateTime} from 'luxon';
import {id,text,date,holidayYear,taskPriority,projectId,knowledgeCategory,projectDirectory,repositoryRef,model,context,contextOwner,scheduleContext,edit,expected,action,spec} from './validation';
import {workflowId} from './mcp/n8n-protocol';
const n8nScope={conversationId:id,projectId};
const n8nTarget={...n8nScope,serverId:id,serverVersion:z.number().int().positive()};
const n8nRef={...n8nScope,bindingId:id};
const object=(shape:z.ZodRawShape)=>z.object(shape).strict();const toggle=expected.extend({enabled:z.boolean()});
const scope={scopeType:z.enum(['conversation','schedule']),scopeId:id};
const executionPolicy=object({version:z.literal(2),compactCatalog:z.boolean(),discovery:z.boolean(),feedback:z.boolean(),memory:z.boolean()});
const modelEntry=object({id:text(200).min(1),name:text(200).min(1),resources:modelResourcesSchema.optional(),supportsTools:z.boolean(),supportsChat:z.boolean().optional(),toolPolicy:z.enum(['auto','disabled']).optional(),toolObservation:z.object({status:z.enum(['supported','unsupported']),sourceVersion:z.number().int().positive(),checkedAt:z.string().datetime({offset:true})}).strict().optional()});
const weatherText=z.string().max(120).refine(v=>v.trim().length>0&&!/[\u0000-\u001f\u007f]/.test(v)).transform(v=>v.trim());
export const weatherLocation=z.object({name:weatherText,country:weatherText,region:weatherText.optional(),latitude:z.number().finite().min(-90).max(90),longitude:z.number().finite().min(-180).max(180),timezone:z.string().max(100).refine(v=>{if(!/^(?:UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+.-]+)+)$/.test(v))return false;try{new Intl.DateTimeFormat('en',{timeZone:v});return true;}catch{return false;}})}).strict();
export const schemas:Record<string,z.ZodTypeAny>={
 'mobile.link':z.union([
  object({type:z.literal('state')}),object({type:z.literal('pairing')}),object({type:z.literal('pause')}),object({type:z.literal('reset')}),
  object({type:z.enum(['approve','reject']),id:z.string().regex(/^[a-f0-9]{32}$/)}),
  object({type:z.literal('code'),server:text(512),email:z.string().trim().max(254).email()}),
  object({type:z.literal('verify'),server:text(512),email:z.string().trim().max(254).email(),code:z.string().regex(/^[0-9]{6}$/)}),
  object({type:z.literal('enable'),projectId:id})
 ]),
 'settings.computerUse':object({enabled:z.boolean()}),
 'settings.executionPolicies':object({}),
 'settings.executionDefaults':object({}),
 'settings.setExecutionDefaults':object({policy:executionPolicy}),
 'settings.executionPolicy':object({model,scope:z.enum(['personal','project','schedule']),policy:executionPolicy.nullable()}),
 'harness.discover':object({projectId,conversationId:id.nullable(),model:model.nullable(),ref:harnessRefSchema.optional()}),
 'workflow.n8nSearch':object({...n8nTarget,query:z.string().trim().max(100).regex(/^[^\p{Cc}\p{Cf}]*$/u)}),
 'workflow.n8nBind':object({...n8nTarget,workflowId,previous:id.nullable()}),
 'workflow.n8nCurrent':object(n8nScope),
 'workflow.n8nRelease':object(n8nRef),
 'workflow.n8nPreview':object({...n8nRef,input:z.string().max(4000).refine(s=>s.trim().length>0&&!/[\p{Cf}\x00-\x08\x0b-\x1f\x7f]/u.test(s))}),
 'workflow.n8nCancel':object({...n8nRef,ticket:id}),
 'workflow.n8nRun':object({...n8nRef,ticket:id,confirmed:z.literal(true)}),
 'workflow.n8nStatus':object(n8nRef),
 'workflow.openSource':object({key:z.enum(['n8n','dify'])}),
 'harness.list':object({projectId:projectId.optional()}),'harness.get':object({projectId:projectId.optional(),id:text(100).min(1)}),
 'harness.saveDraft':object({projectId:projectId.optional(),...edit,name:text(100).min(1),description:text(1000),graph:harnessGraphSchema}),
 'harness.validate':object({projectId:projectId.optional(),id:text(100).min(1)}),'harness.tryRun':object({projectId:projectId.optional(),id:text(100).min(1)}),
 'harness.publish':object({projectId:projectId.optional(),id:text(100).min(1),expectedVersion:z.number().int().positive()}),
 'harness.archive':object({projectId:projectId.optional(),id:text(100).min(1),expectedVersion:z.number().int().positive(),archived:z.boolean()}),
 'harness.setDefault':object({projectId:projectId.optional(),ref:harnessRefSchema}),
 'work.list':object({conversationId:id}),'work.get':object({id}),'work.pause':object({id}),'work.resume':object({id}),'work.stop':object({id}),
 'work.steer':object({id,inputId:id,text:text(30000).min(1),interrupt:z.boolean().optional()}),
 'work.answer':object({id,questionId:id,answer:text(2000).min(1)}),
 'work.artifact.read':object({workId:id,artifactId:id}),'work.artifact.open':object({workId:id,artifactId:id,directory:z.boolean().optional()}),

 'components.start':object({kind:z.enum(['skill','mcp','plugin']),intent:z.enum(['create','import'])}),
 'components.end':object({conversationId:id}),
 'components.session':object({conversationId:id}),'components.chooseMaterial':object({conversationId:id}),
 'components.removeMaterial':object({conversationId:id,token:id}),
 'components.confirm':object({draftId:id,expectedVersion:z.number().int().positive()}),'components.discard':object({draftId:id,expectedVersion:z.number().int().positive()}),
 'components.readDraftFile':object({draftId:id,path:text(1000).min(1),offset:z.number().int().min(0).optional(),limit:z.number().int().min(1).max(12000).optional()}),
 'credentials.status':object({}), 'credentials.importLegacy':object({}),
 'meetings.save':saveMeetingInput,'meetings.delete':expected,
 'meetings.query':object({startDate:date,endDate:date,timezone:z.string().max(100).refine(v=>/^(?:UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+.-]+)+)$/.test(v)&&DateTime.now().setZone(v).isValid),requestAccess:z.boolean().optional()}).refine(v=>{const days=DateTime.fromISO(v.endDate,{zone:'UTC'}).diff(DateTime.fromISO(v.startDate,{zone:'UTC'}),'days').days;return days>0&&days<=42;},'查询范围须为 1 至 42 天'),
 'state.get':object({}), 'tasks.save':object({...edit,priority:taskPriority.optional(),title:text(300).min(1),notes:text(),date,dueDate:date.nullable().optional(),projectId,completed:z.boolean(),completedDate:date.nullable().optional()}).refine(task=>!task.completed||task.completedDate!==null,'已完成事项须有完成日期'),
 'weather.search':object({query:z.string().max(80).refine(v=>v.trim().length>=2&&!/[\u0000-\u001f\u007f]/.test(v)).transform(v=>v.trim())}),'weather.query':object({date,location:weatherLocation.nullable(),refresh:z.boolean().optional()}),
 'holidays.query':object({year:holidayYear,refresh:z.boolean().optional()}),'holidays.openSource':object({year:holidayYear}),
 'tasks.delete':expected,'tasks.restore':expected,
 'tasks.reorder':object({date,items:z.array(expected).max(10000).refine(items=>new Set(items.map(item=>item.id)).size===items.length,'待办不能重复')}),
 'git.connect':object({secret:z.string().min(1).max(1024).refine(v=>!/[\s\u0000-\u001f\u007f]/.test(v),'令牌不得包含空格或控制字符')}),
 'git.disconnect':object({connectionId:id}),'git.repositories':object({connectionId:id,page:z.number().int().min(1).max(10000)}),'git.preview':object({projectId:id,paths:z.array(text(512).min(1)).min(1).max(5)}),'git.import':object({token:id}),'git.openSettings':object({}),
 'projects.pickDirectory':object({}),
 'projects.save':object({...edit,name:text(100).min(1),description:text(),directory:projectDirectory.nullable(),repository:repositoryRef.nullable().optional()}),'projects.download':expected,'projects.archive':expected.extend({archived:z.boolean()}),
 'conversations.create':object({title:text(200).optional(),projectId,date:date.nullable(),model:model.nullable()}),
 'conversations.rename':expected.extend({title:text(200).min(1)}),'conversations.move':expected.extend({projectId}),
 'conversations.archive':expected.extend({archived:z.boolean()}),
 'conversations.history':object({id}),'conversations.context':expected.extend({context}),
 'context.attachments.preview':object({owner:contextOwner,tokens:z.array(id).max(6)}),'context.attachments.pick':object({owner:contextOwner}),'context.attachments.remove':object({owner:contextOwner,tokens:z.array(id).max(6)}),'context.attachments.transfer':object({owner:contextOwner,conversationId:id,tokens:z.array(id).min(1).max(6)}),'context.conversations':object({owner:contextOwner,id:id.optional(),query:text(200)}),
 'messages.attachments.preview':object({conversationId:id,messageId:id}),
 'media.read':object({messageId:id,artifactId:id}),'media.open':object({messageId:id,artifactId:id,directory:z.boolean().optional()}),
 'chat.enqueue':object({workId:id,inputId:id,text:text(30000).trim().min(1)}),
 'chat.steerQueued':object({conversationId:id,workId:id,inputId:id}),
 'chat.editRestoredDraft':object({conversationId:id,id,expectedText:text(30000).min(1),text:text(30000).trim().min(1).nullable()}),
 'chat.dequeue':object({conversationId:id,inputId:id}),
 'chat.sendQueued':object({conversationId:id,inputId:id}),
 'chat.send':object({conversationId:id.nullable(),text:text(30000),model:model.nullable(),opponent:model.optional(),context,restoredDraftId:id.optional(),historyTransfer:object({sourceId:id,sourceVersion:z.number().int().positive(),destinationVersion:z.number().int().positive()}).optional(),invokedSkill:object({id,version:z.number().int().positive()}).optional(),owner:contextOwner.optional(),harness:harnessRefSchema.nullable().optional(),discoveryRouteHash:z.string().regex(/^[a-f0-9]{64}$/).optional()})
  .refine(p=>p.conversationId!==null||p.owner?.conversationId===null,'新聊天需要有效的草稿归属')
  .refine(p=>p.text.trim().length>0||!!p.context.attachmentRefs?.length,'请输入消息或添加附件'),
 'chat.retry':object({conversationId:id,userMessageId:id}),'chat.continue':object({conversationId:id,requestId:id}),'chat.cancel':object({requestId:id}),
 'drafts.save':expected.extend({actions:z.array(action).min(1).max(50),confirmProject:z.boolean().optional()}),'drafts.undo':expected,'drafts.apply':expected,'drafts.discard':expected,
 'sources.codexStatus':object({}),
 'sources.codexInstall':object({}),
 'sources.openApiKeys':object({}),
 'sources.save':object({...edit,name:text(100).min(1),baseUrl:text(1000),protocol:modelProtocolSchema.optional(),models:z.array(modelEntry).max(100),secret:text(4096).optional()}),
 'sources.delete':expected,
 'sources.usage':object({}),
 'sources.chatModels':expected.extend({chatModelIds:z.array(text(200).min(1)).max(100)}),
 'sources.imageModels':expected.extend({imageModelIds:z.array(text(200).min(1)).max(100)}),
 'sources.videoModels':expected.extend({videoModelIds:z.array(text(200).min(1)).max(100)}),
 'sources.audioModels':expected.extend({audioModelIds:z.array(text(200).min(1)).max(100)}),
 'settings.imageGeneration':object({primary:model.nullable(),fallback:model.nullable()}),
 'sources.toggle':toggle,'sources.models':object({id}),'sources.test':object({id,modelId:text(200).min(1)}),'settings.defaultModel':object({model:model.nullable()}),
 'knowledge.evalReference':object({claimId:id,expectedVersion:z.number().int().positive()}),
 'knowledge.endTrial':object({claimId:id,expectedVersion:z.number().int().positive()}),
 'knowledge.trial':object({claimId:id,expectedVersion:z.number().int().positive(),conversationId:id}),
 'knowledge.correctSummary':expected.extend({name:articleContent.shape.title,lead:articleContent.shape.lead,sections:articleContent.shape.sections}).strict(),
 'knowledge.organize':object({}),
 'knowledge.rebuild':object({conversationId:id}),
 'knowledge.organizeCase':object({caseId:id,expectedVersion:z.number().int().positive(),targetCaseId:id.optional(),targetVersion:z.number().int().positive().optional(),conversationId:id.optional(),title:text(200).min(1).optional(),deliverable:text(200).min(1).optional()}),
 'knowledge.reviseClaim':object({claimId:id,expectedVersion:z.number().int().positive(),action:z.enum(['adopt','project','exception','reject','global']),caseId:id.optional(),sharedText:text(600).trim().min(1).optional(),sharedTrigger:text(160).trim().min(2).optional()}),
 'knowledge.withdrawSource':object({sourceId:id,expectedVersion:z.number().int().positive()}),
 'knowledge.setAutoMemory':object({enabled:z.boolean()}),
 'knowledge.capture':object({owner:contextOwner,text:text(30000).min(1),replyId:id.optional()}),
 'knowledge.save':object({...edit,name:text(200).min(1),content:z.string(),projectId,category:knowledgeCategory}),'knowledge.import':object({projectId,category:knowledgeCategory}),'knowledge.remove':expected,
 'skills.runtime':object({interpreters:z.array(projectDirectory).max(8)}),'skills.approveRun':object({id,digest:z.string().regex(/^[a-f0-9]{64}$/),approved:z.boolean()}),'components.previewLegacy':object({}),'components.migrate':object({token:id}),'components.restoreMigration':object({recoveryId:id}),
 'skills.externalList':object({refresh:z.boolean()}),
 'skills.externalPreview':object({name:z.string().max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),revision:z.string().regex(/^[a-f0-9]{40}$/)}),
 'skills.externalConfirm':object({token:id}),
 'skills.externalOpen':object({}),
 'skills.catalog':object({projectId:projectId.optional()}),
 'skills.save':object({...edit,name:text(100).min(1),description:text(1000),descriptionZh:text(20000).optional(),content:text(100000)}),'skills.previewImport':object({}),'skills.import':object({token:id.optional()}),'skills.toggle':toggle,
 'skills.uninstall':expected,
 'mcp.save':object({...edit,name:text(100).min(1),transport:z.enum(['stdio','http']),command:text(1000),args:z.array(text(2000)).max(50),url:text(1000),secret:text(4096).optional()}),
 'mcp.toggle':toggle,'mcp.discover':object({id}),'mcp.call':object({id,...scope,name:text(300).min(1),arguments:z.record(z.unknown())}),'mcp.readResource':object({id,...scope,uri:text(2000).min(1)}),
 'grants.save':object({...scope,mcpId:id,configVersion:z.number().int().positive(),capabilityType:z.enum(['tool','resource']),capabilityName:text(2000).min(1),readOnly:z.literal(true),allowedSchema:z.record(z.unknown())}),'grants.revoke':expected,
 'plugins.preview':object({}),'plugins.install':object({token:id}),'plugins.toggle':toggle,'plugins.uninstall':expected,
 'schedules.delivery':deliveryCommandSchema,
 'schedules.save':object({...edit,assistant:assistantBinding.optional(),name:text(100).min(1),prompt:text(30000).min(1),projectId,model,opponent:model.optional(),context:scheduleContext,spec,harness:harnessRefSchema.optional(),enabled:z.boolean().optional()}),'schedules.toggle':toggle,'schedules.run':object({id,triggerId:id,retryRunId:id.optional(),instruction:text(600).optional()}),
 'schedules.resetAssistant':expected,'schedules.stopAssistant':object({id,runId:id}),'schedules.runs':object({id}),
 'data.openDirectory':object({}),'data.backup':object({}),'data.validate':object({}),'data.restoreCopy':object({token:id})
};
