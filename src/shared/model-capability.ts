import type {Model} from './types';
// Legacy supportsTools had no provenance. Its false value is unknown, not a user deny.
export function toolAvailability(model:Model,sourceVersion?:number):'unknown'|'supported'|'unsupported'|'disabled'{
 if(model.toolPolicy==='disabled')return 'disabled';
 if(model.toolObservation&&model.toolObservation.sourceVersion===sourceVersion)return model.toolObservation.status;
 return 'unknown';
}
export const toolsAllowed=(model:Model,sourceVersion?:number)=>!['disabled','unsupported'].includes(toolAvailability(model,sourceVersion));
