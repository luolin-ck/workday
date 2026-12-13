import type {HarnessRef} from './cowork';
import type {ModelRef} from './types';

// Workflows share a namespace. The immutable digest identifies the exact graph.
export const COMFY_WORKFLOW_ID='9f769e41-48db-490f-bfc7-1bb01d914465';
export const COMFY_MODEL:ModelRef={sourceId:'4ed0af0f-7c20-4536-af5c-261cb82b7e01',modelId:'ComfyUI'};
export function isComfy(ref?:HarnessRef|null):ref is HarnessRef & {id:typeof COMFY_WORKFLOW_ID}{
 return ref?.id===COMFY_WORKFLOW_ID;
}
export type ComfyFlow={ref:HarnessRef;name:string;builtin:boolean;usesPrompt:boolean};
export type ComfyImage={filename:string;subfolder:string;type:'output'|'temp'};
// Cloud is an explicit, separate destination. Workflows always use the local server.
export type ComfyNetwork={mode:'local'}|{mode:'system'}|{mode:'proxy';port:number};
export type ComfyViewport={x:number;y:number;width:number;height:number};
