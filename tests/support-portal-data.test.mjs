import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import {supportPortalFixture} from './helpers/support-portal-fixture.mjs';
import {isCurrentEnrollmentStatus} from '../src/lib/programs/enrollment-status.ts';
const source=await readFile(new URL('../src/lib/support-view/portal-data.ts',import.meta.url),'utf8');
const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function harness() {
 const tables=structuredClone(supportPortalFixture.tables),calls=[],exports={};
 tables.notification_delivery_preferences=[];tables.push_subscriptions=[];
 tables.profiles.push({id:'foreign-child',full_name:'Unrelated Child',email:'private@example.test'});
 tables.parent_child_links.push({id:'foreign-link',mosque_id:'other',parent_profile_id:'parent',child_profile_id:'foreign-child'});
 tables.enrollments.push({id:'foreign-enrollment',program_id:tables.programs[0].id,student_profile_id:'foreign-child',status:'active'});
 tables.enrollment_requests.push({id:'foreign-request',mosque_id:'mosque',program_id:tables.programs[0].id,parent_profile_id:'parent',student_profile_id:'foreign-child'});
 tables.program_subscriptions[0].mosque_id='mosque';tables.program_subscriptions[0].stripe_customer_id='must-not-expose';
 tables.program_student_notes[0].mosque_id='mosque';
 const db={from(name){calls.push(['from',name]);let data=[...(tables[name]??[])],fields='*';const q={
  select(value){fields=value;return q;},eq(field,value){data=data.filter(row=>row[field]===value);return q;},
  in(field,values){data=data.filter(row=>values.includes(row[field]));return q;},order(){return q;},limit(n){data=data.slice(0,n);return q;},
  then(yes,no){return Promise.resolve({data:fields==='*'?data:data.map(row=>Object.fromEntries(fields.split(',').map(field=>[field,row[field]??null]))),error:null}).then(yes,no);},
  insert(){throw Error('mutation');},update(){throw Error('mutation');},delete(){throw Error('mutation');},upsert(){throw Error('mutation');},
 };return q;},rpc:async(name,args)=>{calls.push(['rpc',name,args]);assert.equal(name,'get_program_detail_snapshot');return{data:structuredClone(supportPortalFixture.publicDetails[args.p_program_id]),error:null};}};
 vm.runInNewContext(code,{exports,Set,Array,Promise,Error,require:name=>name==='server-only'?{}:{isCurrentEnrollmentStatus}});
 return {calls,run:()=>exports.loadSupportPortal(db,{mosque:{id:'mosque',slug:'demo'},profile:supportPortalFixture.profile})};
}
test('server portal reads exclude other families and foreign-tenant links, and do not expose Stripe credentials',async()=>{
 const h=harness(),bundle=await h.run();
 assert.equal(bundle.tables.enrollments.length,1);assert.equal(bundle.tables.enrollment_requests.length,1);
 assert.equal(bundle.tables.parent_child_links.length,1);
 assert.doesNotMatch(JSON.stringify(bundle),/Unrelated Child|private@example|must-not-expose/);
 assert.equal(bundle.profile.id,'parent');assert.equal(bundle.tables.program_student_notes.length,1);
 assert.ok(h.calls.some(c=>c[0]==='rpc'));
 assert.doesNotMatch(source,/\.insert\(|\.update\(|\.delete\(|\.upsert\(|auth\.admin|generateLink|setSession/);
});
test('public detail hydration is bounded and authorized before any snapshot reaches the browser',async()=>{
 const h=harness();const bundle=await h.run();
 assert.equal(Object.keys(bundle.publicDetails).length,1);
 assert.equal(h.calls.filter(c=>c[0]==='rpc').length,1);
 assert.match(source,/result\.data\.length > 1000/);
});
