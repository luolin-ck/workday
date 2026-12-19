import {expect,it} from 'vitest';
import {referenceRequest} from '../../src/shared/reference-request';

it.each([
 ['请帮我创建一份资料《开会要点》：周五评审。','开会要点','周五评审。'],
 ['新建资料「项目计划」\n周五交付。','项目计划','周五交付。'],
 ['创建资料 周会纪要：周五交付。','周会纪要','周五交付。'],
 ['新建资料，标题是“周报”，内容是测试完成','周报','测试完成'],
 ['帮我把这段话保存到我的资料：第一行\n第二行',undefined,'第一行\n第二行'],
 ['将“周末去书店”存入我的资料。',undefined,'周末去书店'],
 ['保存到我的资料：# 旅行计划\n  - 先买票',undefined,'# 旅行计划\n  - 先买票'],
 ['帮我把项目计划保存到我的资料',undefined,'项目计划'],
 ['新建资料：今天是周五',undefined,'今天是周五'],
])('captures only literal text for %s',(input,name,content)=>{
 expect(referenceRequest(input)).toEqual({kind:'create',name,content});
});
it.each(['请导入文件到我的资料','帮我导入资料','导入本地 Markdown 文件到「我的资料」','从本地导入资料','把本地文件导入我的资料','我要导入一个 TXT 文件到我的资料。','导入资料：周报.md'])('uses the picker for %s',input=>{
 expect(referenceRequest(input)).toEqual({kind:'import'});
});
it.each(['把上一条回复保存到我的资料','请将刚才的回答存入我的资料','帮我把上面的内容加入我的资料'])('can explicitly save the previous answer for %s',input=>{
 expect(referenceRequest(input)).toEqual({kind:'reply'});
});
it.each(['新建资料','创建一份资料','新建资料《周会纪要》','保存到我的资料：'])('asks for missing body for %s',input=>{
 expect(referenceRequest(input)?.kind).toBe('compose');
});
it.each(['请问如何新建资料？','导入资料是什么意思','新建资料要怎么操作？','能不能导入资料','不要导入资料','先别帮我创建资料：秘密','请解释“保存到我的资料：测试”','> 导入资料','生成一篇文章\n新建资料：测试','导入文件','帮我创建一个定时任务','保存到我的资料夹','把上面的内容存入我的资料吗？','导入资料并删除已有文件','把周报导入其他项目','帮我把它保存到我的资料然后删除','新建资料库：新项目'])('leaves regular chat alone for %s',input=>{
 expect(referenceRequest(input)).toBeNull();
});
it('keeps punctuation in the actual text and never recurses on ordinary messages',()=>{
 expect(referenceRequest('保存到我的资料：在「我的资料」里核对，别改！')).toEqual({kind:'create',content:'在「我的资料」里核对，别改！'});
 expect(referenceRequest('普通聊天'+'!'.repeat(12000))).toBeNull();
 expect(referenceRequest('保存到我的资料：请把这句导入资料。')).toEqual({kind:'create',content:'请把这句导入资料。'});
});
it.each(['帮我把这段文字保存为资料：试试','请把以下内容添加到我的资料：试试','在我的资料里新建一条资料：试试','新建资料，内容是试试'])('handles explicit ordinary-language forms %s',input=>{
 expect(referenceRequest(input)).toMatchObject({kind:'create',content:'试试'});
});
it.each(['导入一个文件到我的资料','我要从本地导入一份资料','帮我导入一份本地文件到我的资料','把一个 Markdown 文件导入我的资料'])('recognizes a local picker request %s',input=>{
 expect(referenceRequest(input)).toEqual({kind:'import'});
});
it.each(['新建资料 怎么做','新建资料 有哪些方法','帮我把这段话保存到我的资料吗','把这个文件保存到我的资料并总结','新建资料 为什么失败？'])('does not save a question or extra operations %s',input=>{
 expect(referenceRequest(input)).toBeNull();
});
it('keeps message payloads literal, including Markdown indentation, trailing lines, addresses and URLs',()=>{
 for(const content of ['https://example.org','    first\n    second\n','名称：多行正文\n  - 不要截断\n']){
  for(const prefix of ['保存到我的资料：\n','新建资料\n','新建资料《标签》：\n']){
   expect(referenceRequest(prefix+content)).toMatchObject({kind:'create',content});
  }
 }
});
it('does not turn a file pointer, question or ambiguous instruction into document contents',()=>{
 expect(referenceRequest('把这个文件保存到我的资料')).toEqual({kind:'import'});
 expect(referenceRequest('把这个附件存到我的资料')).toEqual({kind:'import'});
 expect(referenceRequest('新建资料 如何操作：要先选项目吗？')).toBeNull();
 expect(referenceRequest('把它保存到我的资料')).toEqual({kind:'compose'});
 expect(referenceRequest('请新建资料《分类规则》：把这个文件保存到我的资料')).toMatchObject({kind:'create',name:'分类规则',content:'把这个文件保存到我的资料'});
});
it.each([
 'https://example.org/新建资料：内容','https://example.org/?q=导入资料','file:///tmp/notes.md',
 '新建资料 需要选项目吗？','新建资料 需要哪些权限','新建资料 会保存到哪里？','新建资料 功能：能用吗？',
 '新建资料《例子》怎么导入？','把这个文件保存到我的资料可以吗？','新建资料 可以用 https://example.org 吗？',
])('never treats an address or a question as a write request %s',input=>{
 expect(referenceRequest(input)).toBeNull();
});
it.each(['把 /tmp/notes.md 保存到我的资料','把这个 TXT 文件存到我的资料','将文件“记录.txt”存入我的资料','把附件里的文件存入我的资料','把文件夹中的资料.md保存到我的资料'])('always requires a picker for a file pointer %s',input=>{
 expect(referenceRequest(input)).toEqual({kind:'import'});
});
it('only treats the URL as literal content on explicit creation, preserving its scheme and parameters',()=>{
 const url='https://example.org/articles?a=1&b=2#标题';
 for(const prefix of ['保存到我的资料：','新建资料：','新建资料 ']){
  expect(referenceRequest(prefix+url)).toEqual({kind:'create',content:url});
 }
});
it.each(['把这个文件的内容存入我的资料','将 selected.txt 导入我的资料','把这个附件导入我的资料'])('uses the chooser for a named file or attachment %s',input=>{
 expect(referenceRequest(input)).toEqual({kind:'import'});
});
it('keeps the document body literal even when it ends with a file name',()=>{
 expect(referenceRequest('创建资料 笔记：请阅读 docs.md')).toEqual({kind:'create',name:'笔记',content:'请阅读 docs.md'});
 expect(referenceRequest('创建资料 笔记：https://example.org/?q=test')).toEqual({kind:'create',name:'笔记',content:'https://example.org/?q=test'});
});
