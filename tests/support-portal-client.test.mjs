import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import {supportPortalFixture} from './helpers/support-portal-fixture.mjs';
import {isCurrentEnrollmentStatus} from '../src/lib/programs/enrollment-status.ts';
const compile=async path=>ts.transpileModule(await readFile(new URL(path,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const exports={};vm.runInNewContext(await compile('../src/lib/support-view/portal-client.ts'),{exports,structuredClone,URL,Set,Promise,require:()=>({isCurrentEnrollmentStatus})});
const client=()=>exports.createSupportPortalClient(structuredClone(supportPortalFixture),'demo');
test('action-needed in support view survives read receipts and legacy dismissal for self and children',async()=>{
 const bundle=structuredClone(supportPortalFixture);
 const child=bundle.tables.enrollment_requests[0];
 bundle.tables.enrollment_requests.push({...child,id:'self',student_profile_id:'parent',parent_profile_id:null,student_dismissed_at:'2026-12-01'});
 for(const request of bundle.tables.enrollment_requests)bundle.tables.teacher_notification_state.push({notification_key:[request.id,request.status,request.reviewed_at].join(':'),seen_at:'2026-12-01'});
 const c=exports.createSupportPortalClient(bundle,'demo');
 assert.equal((await c.rpc('get_registration_confirmation_snapshot',{p_slug:'demo',p_request_id:'self'})).data.parent,null);
 const counts=(await c.rpc('get_notification_counts',{p_slug:'demo',p_audience:'student'})).data;
 assert.equal(counts.actionRequired,true);assert.equal(counts.requestCount,2);
 assert.equal((await c.rpc('get_student_inbox_snapshot',{p_slug:'demo'})).data.requests.length,2);
 for(const request of bundle.tables.enrollment_requests)request.admission_completed_at='2026-12-02';
 const completed=exports.createSupportPortalClient(bundle,'demo');
 assert.equal((await completed.rpc('get_notification_counts',{p_slug:'demo'})).data.actionRequired,false);
});
test('portal identity is the selected parent with no usable auth credential',async()=>{
 const c=client(),{data}=await c.auth.getSession();assert.equal(data.session.user.id,'parent');
 assert.equal(data.session.access_token,'support-view-no-login-token');assert.equal(data.session.refresh_token,'');
 assert.ok((await c.auth.signOut()).error);assert.ok((await c.auth.setSession({})).error);
 let initial;const listener=c.auth.onAuthStateChange((event,s)=>{initial=[event,s.user.id];});await Promise.resolve();
 assert.equal(initial[0],'INITIAL_SESSION');assert.equal(initial[1],'parent');listener.data.subscription.unsubscribe();
});
test('real portal snapshot contracts hydrate classes, family applications and inbox with real scoped rows',async()=>{
 const c=client();
 const enrollment=(await c.rpc('get_student_enrollments_snapshot',{p_slug:'demo'})).data;
 assert.equal(enrollment.children[0].full_name,'Example Child');assert.equal(enrollment.enrollments[0].student_profile_id,'child');
 const applications=(await c.rpc('get_applicant_applications_snapshot',{p_slug:'demo'})).data;
 assert.equal(applications.requests[0].id,'request');assert.equal(applications.subscriptions[0].status,'past_due');
 const inbox=(await c.rpc('get_student_inbox_snapshot',{p_slug:'demo'})).data;
 assert.equal(inbox.notes[0].message,'Please review the homework.');assert.equal(inbox.noteAuthors.find(p=>p.id==='teacher').full_name,'Example Teacher');
 const details=(await c.rpc('get_program_detail_snapshot',{p_slug:'demo',p_program_id:'quran-class'})).data;
 assert.equal(details.program.title,'Quran Class');assert.equal(details.isStaffForProgram,false);assert.equal(details.childStatuses.child.enrolled,true);
});
test('every write operation and unknown RPC is rejected, including automatic read receipts',async()=>{
 const c=client();
 for(const name of ['insert','update','upsert','delete'])assert.ok((await c.from('profiles')[name]({id:'parent'})).error,name);
 for(const name of ['mark_program_student_notes_seen','complete_oauth_profile','finalize_paid_program_enrollment','unknown'])assert.ok((await c.rpc(name,{})).error,name);
 assert.ok((await c.rpc('get_student_enrollments_snapshot',{p_slug:'other'})).error);
 assert.equal(supportPortalFixture.tables.program_student_notes[0].seen_at,null);
 assert.ok((await c.from('auth.users').select('*')).error);
});
test('read filters narrow the already authorized rows and cannot mutate the bundle',async()=>{
 const c=client();const row=await c.from('profiles').select('*').eq('id','child').maybeSingle();
 assert.equal(row.data.full_name,'Example Child');row.data.full_name='Changed';
 assert.equal((await c.from('profiles').select('*').eq('id','child').maybeSingle()).data.full_name,'Example Child');
 assert.equal((await c.from('profiles').select('*').eq('id','not-in-family')).data.length,0);
});
test('navigation stays in the isolated portal and rejects tenant changes and admin destinations',async()=>{
 const runtime={};vm.runInNewContext(await compile('../src/lib/support-view/portal-runtime.ts'),{exports:runtime,URL,URLSearchParams});
 assert.equal(runtime.isSupportPortalPath('/m/demo/admin/settings','demo'),false);
 assert.equal(runtime.isSupportPortalPath('/m/other/portal/classes','demo'),false);
 assert.equal(runtime.isSupportPortalPath('/m/demo/portal/classes','demo'),true);
 const href=runtime.supportPortalHref('/support-view/demo/parent','/m/demo/portal/classes?tab=applications');
 assert.match(href,/tab=applications/);assert.match(href,/path=%2Fm%2Fdemo%2Fportal%2Fclasses/);
});
test('mutation controls are visibly disabled while ordinary navigation and filters remain usable',async()=>{
 const actions={};vm.runInNewContext(await compile('../src/lib/support-view/portal-actions.ts'),{exports:actions});
 for(const label of ['Pay outstanding balance','Update payment method','Submit application','Save changes','Marked seen','Log out','Delete account'])assert.equal(actions.isSupportMutation(label),true,label);
 for(const label of ['Browse','My Classes','Applications','Account Settings','Family','Billing','Refresh','Back','View Details'])assert.equal(actions.isSupportMutation(label),false,label);
});
