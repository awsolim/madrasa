import test from 'node:test';
import {helpContact} from './helpers/help-contact.mjs';
import {sectionPolicy} from './helpers/section-transition.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import {supportPortalFixture} from './helpers/support-portal-fixture.mjs';
import {isCurrentEnrollmentStatus} from '../src/lib/programs/enrollment-status.ts';
const source=await readFile(new URL('../src/lib/support-view/portal-data.ts',import.meta.url),'utf8');
const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function harness(tweak=()=>{}) {
 const tables=structuredClone(supportPortalFixture.tables),calls=[],exports={};
 tables.notification_delivery_preferences=[];tables.push_subscriptions=[];
 tables.profiles.push({id:'foreign-child',full_name:'Unrelated Child',email:'private@example.test'});
 tables.parent_child_links.push({id:'foreign-link',mosque_id:'other',parent_profile_id:'parent',child_profile_id:'foreign-child'});
 tables.enrollments.push({id:'foreign-enrollment',program_id:tables.programs[0].id,student_profile_id:'foreign-child',status:'active'});
 tables.enrollment_requests.push({id:'foreign-request',mosque_id:'mosque',program_id:tables.programs[0].id,parent_profile_id:'parent',student_profile_id:'foreign-child'});
 tables.program_subscriptions[0].mosque_id='mosque';tables.program_subscriptions[0].stripe_customer_id='must-not-expose';
 tables.program_student_notes[0].mosque_id='mosque';
 tweak(tables);
 const db={from(name){calls.push(['from',name]);let data=[...(tables[name]??[])],fields='*';const q={
  select(value){fields=value;return q;},eq(field,value){data=data.filter(row=>row[field]===value);return q;},
  or(expression){const terms=expression.split(',').map(term=>term.split('.eq.'));data=data.filter(row=>terms.some(([field,value])=>row[field]===value));return q;},
  in(field,values){data=data.filter(row=>values.includes(row[field]));return q;},order(){return q;},limit(n){data=data.slice(0,n);return q;},
  not(field,op,value){assert.equal(op,'is');data=data.filter(row=>(row[field]??null)!==value);return q;},
  then(yes,no){return Promise.resolve({data:fields==='*'?data:data.map(row=>Object.fromEntries(fields.split(',').map(field=>[field,row[field]??null]))),error:null}).then(yes,no);},
  insert(){throw Error('mutation');},update(){throw Error('mutation');},delete(){throw Error('mutation');},upsert(){throw Error('mutation');},
 };return q;},rpc:async(name,args)=>{calls.push(['rpc',name,args]);assert.equal(name,'get_program_detail_snapshot');return{data:structuredClone(supportPortalFixture.publicDetails[args.p_program_id]),error:null};}};
 vm.runInNewContext(code,{exports,Set,Array,Promise,Error,require:name=>name==='server-only'?{}:name.endsWith('/help/contact')?helpContact:name.endsWith('/section-transition')?sectionPolicy:{isCurrentEnrollmentStatus}});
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
test('parent support portal includes their own registration alongside two linked children',async()=>{
 const h=harness(tables=>{
  const template=tables.enrollment_requests[0];
  tables.profiles.push({id:'second-child',full_name:'Second Child'});
  tables.parent_child_links.push({mosque_id:'mosque',parent_profile_id:'parent',child_profile_id:'second-child'});
  tables.enrollment_requests.push({...template,id:'self-request',student_profile_id:'parent',parent_profile_id:null},{...template,id:'second-request',student_profile_id:'second-child'});
  tables.program_subscriptions.push({id:'self-sub',mosque_id:'mosque',program_id:template.program_id,student_profile_id:'parent',parent_profile_id:null,status:'checkout_started'});
  tables.withdrawal_requests.push({id:'self-withdrawal',mosque_id:'mosque',program_id:template.program_id,student_profile_id:'parent',parent_profile_id:null});
 });
 const bundle=await h.run();
 assert.deepEqual(bundle.tables.enrollment_requests.map(r=>r.student_profile_id).sort(),['child','parent','second-child']);
 assert.ok(bundle.tables.program_subscriptions.some(s=>s.id==='self-sub'));
 assert.ok(bundle.tables.withdrawal_requests.some(s=>s.id==='self-withdrawal'));
 assert.equal(bundle.tables.parent_child_links.length,2);
});
test('public detail hydration is bounded and authorized before any snapshot reaches the browser',async()=>{
 const h=harness();const bundle=await h.run();
 assert.equal(Object.keys(bundle.publicDetails).length,1);
 assert.equal(h.calls.filter(c=>c[0]==='rpc').length,1);
 assert.match(source,/result\.data\.length > 1000/);
});

test('schedule proposals in support view expose family-facing terms without provider IDs or other families',async()=>{
 const h=harness(tables=>{const program=tables.programs[0].id;const details={programTitle:'Class',studentName:'Child',fromNames:['Both'],toNames:['Saturday'],oldAmountCents:10000,amountCents:6000,timeZone:'UTC',stripeAccountId:'must-not-expose',scheduleId:'must-not-expose',snapshot:{private:'must-not-expose'}};tables.program_track_switch_requests=[{id:'own-change',program_id:program,student_profile_id:'child',recipient_profile_id:'parent',status:'scheduled',effective_at:'2027-01-01',change_details:details},{id:'foreign-change',program_id:program,student_profile_id:'foreign-child',recipient_profile_id:'parent',change_details:details}];});
 const b=await h.run();assert.equal(b.tables.reviewed_schedule_changes.length,1);assert.equal(b.tables.reviewed_schedule_changes[0].id,'own-change');assert.doesNotMatch(JSON.stringify(b.tables.reviewed_schedule_changes),/must-not-expose|foreign-change/);
});

test('a child schedule proposal is visible in the addressed parents support Inbox even when the child profile is typed student',async()=>{
 const h=harness(tables=>{
  const program=tables.programs[0].id;
  tables.profiles.find(p=>p.id==='child').account_type='student';
  tables.program_track_switch_requests=[{id:'awaiting-family',program_id:program,student_profile_id:'child',recipient_profile_id:'parent',status:'awaiting_acceptance',effective_at:'2099-01-01',change_details:{studentName:'Adam',programTitle:'Weekend School',fromNames:['Sunday'],toNames:['Both days'],oldAmountCents:5000,amountCents:10000,timeZone:'UTC'}}];
 });
 const bundle=await h.run();
 assert.equal(bundle.profile.id,'parent');
 assert.equal(bundle.tables.reviewed_schedule_changes[0].status,'awaiting_acceptance');
 assert.equal(bundle.tables.reviewed_schedule_changes[0].studentName,'Adam');
});
