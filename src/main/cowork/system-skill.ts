import {readFileSync} from 'node:fs';
import path from 'node:path';
import {AppError,requireThat} from '../validation';

const file=path.join(__dirname,'capability/workday-system/SKILL.md');
export function readWorkDaySystemSkill(){
 try{const content=readFileSync(file,'utf8');requireThat(content.length<=40000,'内置系统 Skill 过长','LIMIT');return content;}
 catch(error){if(error instanceof AppError)throw error;throw new AppError('STORAGE','内置系统 Skill 缺失，无法启动工作能力目录');}
}
