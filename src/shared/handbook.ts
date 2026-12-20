import type {Entity, Message} from './types';

export interface MethodFinding {
  caseTitle: string;
  deliverable: string;
  scenario: string;
  kind: 'action' | 'reason' | 'sequence' | 'exception' | 'stop';
  text: string;
  trigger: string;
  skip: string;
  origin: 'declared' | 'observed' | 'assistant' | 'policy';
  scope: 'case' | 'project' | 'global';
  alternatives: string[];
  optionSpeakers?: {action:string;proposer:'user'|'assistant'|'unknown';messageId:string}[];
  reason: string | null;
  outcome: string | null;
  evidence: {messageId: string; quote: string}[];
}
interface ScopedEntity extends Entity { projectId: string | null }
export interface HandbookCase extends ScopedEntity {
  title: string;
  deliverable: string;
  conversationIds: string[];
  captionSourceIds?: string[];
  decisions?: {claimId:string;at:string;chosenBy:'user'|'unknown';options:{action:string;proposer:'user'|'assistant'|'unknown'}[]}[];
}
export interface HandbookSource extends ScopedEntity {
  conversationId: string;
  messageId: string;
  role: Message['role'];
  quote: string;
  caseId: string;
  withdrawn: boolean;
}
export type ClaimAction = 'adopt' | 'project' | 'exception' | 'reject' | 'global';
export interface ClaimRevision {
  action: ClaimAction;
  baseVersion: number;
  caseId: string | null;
  at: string;
}
export interface HandbookClaim extends ScopedEntity, Pick<MethodFinding,
  'scenario' | 'kind' | 'text' | 'trigger' | 'skip' | 'origin' | 'scope' | 'reason' | 'alternatives' | 'outcome'> {
  status: 'candidate' | 'active' | 'rejected' | 'policy';
  caseIds: string[];
  sourceIds: string[];
  excludedCaseIds: string[];
  revisions?: ClaimRevision[];
  trial?: {conversationId:string; version:number; fingerprint:string; route:{sourceId:string;sourceVersion:number;modelId:string}};
}
export interface HandbookPrediction extends ScopedEntity {
  claimId: string;
  caseId: string | null;
  conversationId: string;
  outcome: 'pending' | 'matched' | 'missed' | 'unknown';
  prompted: boolean;
  claimVersion?: number;
}
export interface HandbookView {
  cases: HandbookCase[];
  claims: HandbookClaim[];
  sources: HandbookSource[];
  predictions: HandbookPrediction[];
}
export interface OrganizeCase {caseId:string;expectedVersion:number;targetCaseId?:string;targetVersion?:number;conversationId?:string;title?:string;deliverable?:string}
export interface ReviseClaim {claimId: string; expectedVersion: number; action: ClaimAction; caseId?: string; sharedText?: string; sharedTrigger?: string}

/** The reader and chat share the same published edition, without the editor's private notes. */
export interface KnowledgeArticle extends Entity {
  projectId: string | null;
  category: string;
  topic: string;
  title: string;
  lead: string;
  sections: {heading: string; body: string}[];
}
