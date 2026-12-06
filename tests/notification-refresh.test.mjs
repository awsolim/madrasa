import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import vm from 'node:vm';
const source=await readFile(new URL('../src/hooks/use-notification-counts.ts',import.meta.url),'utf8');
const code=ts.transpileModule(source+'\nexports.watch=useNotificationChanges;', {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function fixture(){
 const effects=[],invalidated=[],listeners=new Map(),intervals=new Map();let time=1000000,path='/classes',seq=0;
 const doc={visibilityState:'visible',addEventListener:(n,f)=>listeners.set(n,f),removeEventListener:n=>listeners.delete(n)};
 const win={addEventListener:(n,f)=>listeners.set(n,f),removeEventListener:n=>listeners.delete(n),setInterval:f=>{intervals.set(++seq,f);return seq;},clearInterval:id=>intervals.delete(id)};
 const exports={};vm.runInNewContext(code,{exports,window:win,document:doc,Date:{now:()=>time},Map,require:name=>{
  if(name==='react')return{useEffect:f=>effects.push(f)};
  if(name.endsWith('/workspace-navigation'))return{useWorkspacePathname:()=>path};
  if(name.endsWith('/query-cache'))return{invalidateQuery:k=>invalidated.push(k)};
  return{};
 }});
 return{doc,invalidated,listeners,intervals,advance:n=>{time+=n},path:p=>{path=p},mount:key=>{exports.watch(key);return effects.splice(0).map(f=>f()).filter(Boolean)}};
}
test('badge watchers share one foreground poll and refresh after returning or changing page',()=>{
 const h=fixture(),first=h.mount('student:parent'),second=h.mount('student:parent');
 assert.equal(h.intervals.size,1);assert.equal(h.invalidated.length,1);
 h.advance(60000);h.doc.visibilityState='hidden';[...h.intervals.values()][0]();assert.equal(h.invalidated.length,1);
 h.doc.visibilityState='visible';h.listeners.get('visibilitychange')();assert.equal(h.invalidated.length,2);
 h.advance(21000);h.path('/inbox');const third=h.mount('student:parent');assert.equal(h.invalidated.length,3);
 [...first,...second,...third].forEach(f=>f());assert.equal(h.intervals.size,0);assert.equal(h.listeners.size,0);
});
