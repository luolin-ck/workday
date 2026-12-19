import type {HarnessRef} from './cowork';
import type {ModelRef} from './types';

// Old conversations may keep their chat model. Older schedules may only have
// the reserved source ID. Never infer either binding from a user-facing name.
export function isRetiredWorkflow(ref?:HarnessRef|null){
 return ref?.id==='9f769e41-48db-490f-bfc7-1bb01d914465';
}
export function isRetiredModel(model?:ModelRef|null){
 return model?.sourceId==='4ed0af0f-7c20-4536-af5c-261cb82b7e01';
}
export function hasRetiredBinding(binding?:{harness?:HarnessRef|null;model?:ModelRef|null}){
 return isRetiredWorkflow(binding?.harness)||isRetiredModel(binding?.model);
}
export const RETIRED_WORKFLOW_NOTICE='原工作流已停用，请重新选择对话流程和模型。';
