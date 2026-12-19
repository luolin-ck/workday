/** UI projections only. Package bytes and confirmation authority stay in the main process. */
export interface ExternalSkillItem {
 name:string;
 description:string;
 descriptionZh?:string;
 installed:boolean;
 conflict:boolean;
}
export interface ExternalSkillList {
 items:ExternalSkillItem[];
 syncedAt:string|null;
 revision:string|null;
}
export interface ExternalSkillPreview {
 name:string;
 description:string;
 descriptionZh?:string;
 content:string;
 original:string;
 files:string[];
 revision:string;
 license:string;
 token:string|null;
 reason?:string;
}
export interface SkillOrigin {
 repository:'huggingface/skills';
 revision:string;
 license:string;
}
