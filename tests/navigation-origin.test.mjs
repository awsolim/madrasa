import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import {workspacePath} from '../src/lib/navigation-paths.ts';
const code=ts.transpileModule(await readFile(new URL('../src/lib/navigation-origin.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function harness(){
  const storage=new Map(),exports={};
  const window={location:{search:'?notifications=recent',hash:'',href:'https://demo.madrasa.ca/admin/masjid'},sessionStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},history:{state:null,length:3,replaceState(state){this.state=state;}}};
  vm.runInNewContext(code,{exports,window,URL,Date,require:()=>({workspacePath})});
  return{api:exports,window,storage};
}
test('Back keeps the actual notification source and its selected view',()=>{
  const {api,window}=harness();
  window.history.state=api.navigationEntryState('/admin/programs/class/finances','/m/demo/admin/masjid','admin');
  assert.equal(api.previousNavigationOrigin('/m/demo/admin/programs/class/finances','admin'),'/m/demo/admin/masjid?notifications=recent');
  assert.equal(api.previousNavigationOrigin('/m/demo/admin/programs/class/finances','guest'),null);
  window.history.length=1;
  assert.equal(api.previousNavigationOrigin('/m/demo/admin/programs/class/finances','admin'),null);
});
test('origins never cross tenants, external sites, or sign-in screens',()=>{
  const {api}=harness();
  for(const href of ['https://external.test/','//external.test','/m/other/admin/programs']) assert.equal(api.navigationEntryState(href,'/m/demo/admin/masjid','admin'),null);
  assert.equal(api.navigationEntryState('/admin/programs','/m/demo/login','guest'),null);
});
test('Next route handoff preserves framework state and binds only the matching viewer',()=>{
  const {api,window,storage}=harness();
  api.rememberNavigationOrigin('/admin/programs/class/finances','/m/demo/admin/masjid','admin');
  window.history.state={__NA:true};
  api.attachPendingNavigationOrigin('/m/demo/admin/programs/class/finances','admin');
  assert.equal(window.history.state.__NA,true);
  assert.equal(api.previousNavigationOrigin('/m/demo/admin/programs/class/finances','admin'),'/m/demo/admin/masjid?notifications=recent');
  assert.equal(storage.size,0);
  window.history.state=null;
  api.rememberNavigationOrigin('/admin/programs/class/finances','/m/demo/admin/masjid','admin');
  api.attachPendingNavigationOrigin('/m/demo/admin/programs/class/finances','other');
  assert.equal(window.history.state,null);
});
test('nested entries retain their own preceding page when navigating back',()=>{
  const {api,window}=harness();
  const first=api.navigationEntryState('/admin/programs/class/finances','/m/demo/admin/masjid','admin');
  window.location.search='?month=2026-12';
  window.history.state=api.navigationEntryState('/admin/programs/class/students','/m/demo/admin/programs/class/finances','admin');
  assert.equal(api.previousNavigationOrigin('/m/demo/admin/programs/class/students','admin'),'/m/demo/admin/programs/class/finances?month=2026-12');
  window.history.state=first;
  assert.equal(api.previousNavigationOrigin('/m/demo/admin/programs/class/finances','admin'),'/m/demo/admin/masjid?notifications=recent');
});
const transitionSource=ts.createSourceFile('transition.tsx',await readFile(new URL('../src/components/layout/transition-link.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
for(const name of ['TransitionBackButton','TransitionCloseButton'])test(`${name} returns to the preceding page and safely falls back for deep links`,()=>{
  const fn=transitionSource.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);
  const compiled=ts.transpileModule(fn.getText(transitionSource),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  for(const previous of ['/m/demo/admin/masjid?notifications=recent',null]){
    const calls=[],exports={};
    vm.runInNewContext(compiled,{exports,require:()=>jsx,usePathname:()=>'/m/demo/admin/programs/class/finances',useRouter:()=>({back:()=>calls.push('back'),replace:href=>calls.push(href)}),getCachedSessionSnapshot:()=>({user:{id:'admin'}}),previousNavigationOrigin:()=>previous,navigationOriginLabel:()=> 'Masjid',dispatchPreview:()=>{},cn:()=>'',Event:class{},window:{dispatchEvent:()=>true}});
    const button=exports[name]({fallbackHref:'/m/demo/admin/programs',closeHref:'/m/demo/admin/programs',label:'Classes'});
    button.props.onClick();
    assert.equal(calls[0],previous?'back':'/m/demo/admin/programs');
  }
});
