import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import vm from 'node:vm';
const code=ts.transpileModule(await readFile(new URL('../src/lib/finance/family-payments.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function fixture({linked=true}={}){
  const calls=[];
  const db={from(table){const q={select(){return q},eq(k,v){calls.push([table,k,v]);return q},or(v){calls.push(['or',v]);return q},limit:async()=>({data:[{id:'own-child',student_profile_id:'child',parent_profile_id:'parent',mosque_id:'mosque'},{id:'other-parent',student_profile_id:'other-child',parent_profile_id:'other',mosque_id:'mosque'},{id:'adult-self',student_profile_id:'parent',parent_profile_id:null},{id:'unrelated',student_profile_id:'other',parent_profile_id:null}]}),maybeSingle:async()=>({data:linked?{child_profile_id:'child'}:null})};return q}};
  const exports={};vm.runInNewContext(code,{exports,Error,require:name=>name==='server-only'?{}:{}});
  return {calls,run:()=>exports.ownedFamilySubscriptions(db,'class','parent')};
}
test('filters by class and verifies current family links rather than trusting supplied IDs',async()=>{
  const h=fixture();assert.deepEqual(Array.from(await h.run(),r=>r.id),['own-child','adult-self']);
  assert.ok(h.calls.some(c=>c[0]==='program_subscriptions'&&c[1]==='program_id'&&c[2]==='class'));
  assert.ok(h.calls.some(c=>c[0]==='parent_child_links'&&c[1]==='parent_profile_id'&&c[2]==='parent'));
});
test('revoked family links cannot access the former child subscription',async()=>{
  assert.deepEqual(Array.from(await fixture({linked:false}).run(),r=>r.id),['adult-self']);
});
