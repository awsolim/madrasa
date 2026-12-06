import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import vm from 'node:vm';

// Run the actual Inbox route guard and loading effect, including its real hook
// imports. The account viewer's physical URL differs from its displayed page.
const source=await readFile(new URL('../src/components/data/student-inbox.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('inbox.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const component=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='InboxAnnouncementsData');
const navigationImports=ast.statements.filter(n=>ts.isImportDeclaration(n)&&/navigation/.test(n.moduleSpecifier.text)).map(n=>n.getText(ast)).join('\n');
const declarations=component.body.statements.filter(n=>ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>['pathname','inboxActive'].includes(d.name.getText(ast)))).map(n=>n.getText(ast)).join('\n');
const effect=component.body.statements.find(n=>ts.isExpressionStatement(n)&&n.expression.expression?.getText(ast)==='useEffect'&&n.getText(ast).includes('refreshVisibleInbox'));
const code=ts.transpileModule(navigationImports+'\n'+declarations+'\n'+effect.getText(ast),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function render(physicalPath,workspacePath){
 let loads=0;const timers=[],listeners=new Map(),cleanups=[];
 vm.runInNewContext(code,{exports:{},slug:'demo',useEffect:fn=>cleanups.push(fn()),loadInbox:()=>{loads++;},getCachedSessionSnapshot:()=>null,invalidatePrivateSnapshots(){},
  document:{visibilityState:'visible',addEventListener:(n,f)=>listeners.set(n,f),removeEventListener:n=>listeners.delete(n)},
  window:{setTimeout:f=>{timers.push(f);return 1},clearTimeout(){},setInterval:()=>2,clearInterval(){},addEventListener:(n,f)=>listeners.set(n,f),removeEventListener:n=>listeners.delete(n)},
  require:name=>name==='next/navigation'?{usePathname:()=>physicalPath}:name.endsWith('/workspace-navigation')?{useWorkspacePathname:()=>workspacePath}: {},
 });
 timers.forEach(f=>f());
 return{loads,listeners,cleanup:()=>cleanups.filter(Boolean).forEach(f=>f())};
}
for(const [label,physical] of [['read-only account viewer','/support-view/demo/parent'],['custom-domain app','/inbox'],['standard portal','/m/demo/portal/announcements']]){
 test(`${label} starts Inbox loading using the displayed workspace route`,()=>{
  const page=render(physical,'/m/demo/portal/announcements');assert.equal(page.loads,1);
  assert.ok(page.listeners.has('visibilitychange'));page.cleanup();assert.equal(page.listeners.size,0);
 });
}
test('a cached hidden Inbox does not load while the account viewer displays Classes',()=>{
 const page=render('/support-view/demo/parent','/m/demo/portal/classes');assert.equal(page.loads,0);assert.equal(page.listeners.size,0);
});
