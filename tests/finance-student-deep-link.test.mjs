import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
const code=ts.transpileModule(await readFile(new URL('../src/components/data/program-finances-data.tsx',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const nodes=tree=>!tree||typeof tree!=='object'?[]:Array.isArray(tree)?tree.flatMap(nodes):[tree,...nodes(tree.props?.children)];
function harness({query='studentId=student',previous='/m/demo/admin/masjid?notifications=recent'}={}){
 let cursor=0,effects=[];const hooks=[],calls=[],exports={};
 const row={enrollment:{id:'enrollment',student_profile_id:'student',status:'active'},student:{full_name:'Example Student'}};
 const program={id:'class',is_paid:false};
 function Drawer(){};function Billing(){};
 const pathname='/m/demo/admin/programs/class/finances';
 const router={back:()=>calls.push(['back']),replace:href=>calls.push(['replace',href])};
 vm.runInNewContext(code,{exports,URLSearchParams,Date,Intl,Set,Map,window:{setTimeout(){return 1;},clearTimeout(){}},require:name=>{
  if(name==='react/jsx-runtime')return jsx;
  if(name==='react')return{useState:initial=>{const index=cursor++;if(!(index in hooks))hooks[index]=typeof initial==='function'?initial():initial;return[hooks[index],value=>hooks[index]=typeof value==='function'?value(hooks[index]):value];},useRef:initial=>{const index=cursor++;return hooks[index]??=( {current:initial} );},useEffect:fn=>effects.push(fn)};
  if(name==='next/navigation')return{useSearchParams:()=>new URLSearchParams(query)};
  if(name.endsWith('/workspace-navigation'))return{useWorkspaceRouter:()=>router,useWorkspacePathname:()=>pathname};
  if(name.endsWith('/navigation-origin'))return{previousNavigationOrigin:()=>previous};
  if(name.endsWith('/client-cache'))return{getCachedSessionSnapshot:()=>({user:{id:'admin'}})};
  if(name.endsWith('/query-cache'))return{readPrivatePage:()=>({program,rows:[row],applicants:[]})};
  if(name.endsWith('/student-record-file'))return{FinanceDetailsDrawer:Drawer};
  if(name.endsWith('/billing-roster'))return{BillingRoster:Billing};
  if(name.endsWith('/utils'))return{cn:()=>''};
  return{};
 }});
 return{calls,row,render(){cursor=0;effects=[];return exports.ProgramFinancesData({slug:'demo',programId:'class',mode:'admin'});},flush(){effects.forEach(fn=>fn());effects=[];},drawer:tree=>nodes(tree).find(n=>n.type===Drawer),billing:tree=>nodes(tree).find(n=>n.type===Billing),setQuery:value=>query=value};
}
test('notification student file closes back to its source without reopening during delayed navigation',()=>{
 const h=harness();h.render();h.flush();const drawer=h.drawer(h.render());assert.ok(drawer);
 drawer.props.onClose();assert.equal(h.calls[0][0],'back');
 h.render();h.flush();assert.equal(h.drawer(h.render()),undefined,'old studentId must not reopen the drawer before Back finishes');
});
test('direct student link clears only its selection, and can be opened again after navigation',()=>{
 const h=harness({previous:null,query:'studentId=student&view=overview'});h.render();h.flush();h.drawer(h.render()).props.onClose();
 assert.equal(h.calls[0][0],'replace');assert.equal(h.calls[0][1],'/m/demo/admin/programs/class/finances?view=overview');
 h.render();h.flush();assert.equal(h.drawer(h.render()),undefined);
 h.setQuery('view=overview');h.render();h.flush();
 h.setQuery('studentId=student');h.render();h.flush();assert.ok(h.drawer(h.render()));
});
test('opening a file from Billing closes locally without leaving the billing list',()=>{
 const h=harness({query:''});const tree=h.render();h.flush();h.billing(tree).props.onOpenStudent(h.row,{group:'current',bills:[]});
 assert.ok(h.drawer(h.render()));h.drawer(h.render()).props.onClose();h.render();h.flush();
 assert.equal(h.drawer(h.render()),undefined);assert.equal(h.calls.length,0);
});
test('failed-payment links select the bill and clear its focus when closed directly',()=>{
 const h=harness({previous:null,query:'studentId=student&invoiceId=in_failed&financeEventId=event&view=overview'});h.render();h.flush();
 const drawer=h.drawer(h.render());assert.equal(drawer.props.initialTab,'finances');assert.equal(drawer.props.focusInvoiceId,'in_failed');assert.equal(drawer.props.financeEventId,'event');
 drawer.props.onClose();assert.equal(h.calls[0][1],'/m/demo/admin/programs/class/finances?view=overview');
});
