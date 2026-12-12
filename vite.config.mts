import { defineConfig } from 'vitest/config';
import {readFileSync} from 'node:fs';
export default defineConfig({plugins:[{name:'menubar-icons',generateBundle(){for(const name of ['workday-menubarTemplate.png','workday-menubarTemplate@2x.png'])this.emitFile({type:'asset',fileName:name,source:readFileSync(new URL('./assets/branding/'+name,import.meta.url))});}}],base:'./',server:{host:'127.0.0.1'},build:{outDir:'dist/renderer',emptyOutDir:true},test:{maxWorkers:2,include:['tests/**/*.test.ts'],testTimeout:30000}});
