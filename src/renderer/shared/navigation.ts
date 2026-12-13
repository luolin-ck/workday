import type {Page} from './ui';
import type {IconName} from './icons';

export const pageLinks:Record<Page,{icon:IconName;title?:string;aliases?:string[]}> = {
  Home:{icon:'house',title:'首页',aliases:['home','日历']},
  项目:{icon:'folders'},
  定时任务:{icon:'alarm-clock',aliases:['计划']},
  知识库:{icon:'library-big',aliases:['资料']},
  插件:{icon:'puzzle'},
  ComfyUI:{icon:'workflow',title:'工作流',aliases:['ComfyUI','画布','对话流程']},
  设置:{icon:'settings',aliases:['偏好设置']}
};
export const pages=Object.keys(pageLinks) as Page[];
