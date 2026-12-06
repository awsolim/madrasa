import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import {isCurrentEnrollmentStatus} from '../src/lib/programs/enrollment-status.ts';
const code=ts.transpileModule(await readFile(new URL('../src/lib/support-view/snapshot.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function fixture(){
 const parent={id:'parent',account_type:'parent',full_name:'Parent'},mosque={id:'mosque',slug:'demo',name:'Demo'};
 const tables={
  parent_child_links:[{mosque_id:'mosque',parent_profile_id:'parent',child_profile_id:'child'},{mosque_id:'other',parent_profile_id:'parent',child_profile_id:'other-child'}],
  profiles:[{id:'child',full_name:'Child',account_type:'child'},{id:'other-child',full_name:'Other Child'}],
  programs:[{id:'class',mosque_id:'mosque',title:'Quran',is_active:true,publication_status:'published'},{id:'draft',mosque_id:'mosque',title:'Secret draft',is_active:true,publication_status:'draft'},{id:'foreign-class',mosque_id:'other',title:'Foreign class',is_active:true,publication_status:'published'}],
  enrollments:[{id:'enrollment',program_id:'class',student_profile_id:'child',status:'active',created_at:'2026-11-01',program_track_id:'track'},{id:'foreign',program_id:'foreign-class',student_profile_id:'other-child',status:'active'}],
  enrollment_requests:[{id:'request',mosque_id:'mosque',program_id:'class',parent_profile_id:'parent',student_profile_id:'child',status:'approved',requested_at:'2026-11-02',reviewed_at:'2026-11-03',student_dismissed_at:null},{id:'old-family',mosque_id:'mosque',program_id:'class',parent_profile_id:'parent',student_profile_id:'removed-child',status:'approved',student_dismissed_at:null}],
  program_subscriptions:[{mosque_id:'mosque',program_id:'class',parent_profile_id:'parent',student_profile_id:'child',status:'active'}],
  teacher_notification_state:[],program_tracks:[{id:'track',program_id:'class',is_active:true}],enrollment_tracks:[],
  program_announcements:[{id:'visible',program_id:'class',message:'Visible announcement',created_at:'2026-11-10',target_program_track_ids:['track']},{id:'wrong-track',program_id:'class',message:'Other section',created_at:'2026-11-10',target_program_track_ids:['other-track']},{id:'old',program_id:'class',message:'Before joining',created_at:'2026-10-10',target_program_track_ids:[]},{id:'dismissed',program_id:'class',message:'Dismissed',created_at:'2026-11-12',target_program_track_ids:[]}],
  program_announcement_receipts:[{profile_id:'parent',announcement_id:'dismissed',dismissed_at:'2026-11-13'}],
  program_student_notes:[{id:'note',mosque_id:'mosque',program_id:'class',student_profile_id:'child',recipient_profile_id:'parent',message:'Your child’s note',created_at:'2026-11-14',seen_at:null},{id:'private',mosque_id:'mosque',program_id:'class',student_profile_id:'child',recipient_profile_id:'teacher',message:'Not addressed to parent',created_at:'2026-11-15'}],
  withdrawal_requests:[],
 };
 const queries=[];
 const db={from(table){const filters=[];let limit=Infinity;const q={select(){return q},eq(k,v){filters.push(row=>row[k]===v);return q},or(expression){const terms=expression.split(',').map(term=>term.split('.eq.'));filters.push(row=>terms.some(([field,value])=>row[field]===value));return q},in(k,v){filters.push(row=>v.includes(row[k]));return q},is(k,v){filters.push(row=>row[k]===v);return q},order(){return q},limit(value){limit=value;return q},then(yes,no){queries.push(table);return Promise.resolve({data:(tables[table]||[]).filter(row=>filters.every(filter=>filter(row))).slice(0,limit),error:null}).then(yes,no)}};return q}};
 const exports={};vm.runInNewContext(code,{exports,Date,Set,Error,require:name=>name==='server-only'?{}:{isCurrentEnrollmentStatus}});
 return{tables,queries,run:()=>exports.loadSupportSnapshot(db,{mosque,profile:parent,actorId:'admin'})};
}
test('snapshot stays within the current tenant and family and hides drafts from Browse',async()=>{
 const h=fixture(),data=await h.run();
 assert.equal(data.children.length,1);assert.equal(data.children[0].id,'child');
 assert.deepEqual(Array.from(data.programs,row=>row.id),['class']);assert.equal(data.enrollments.length,1);
 assert.equal(data.requests.length,1);assert.equal(data.requests[0].id,'request');
 assert.doesNotMatch(JSON.stringify(data),/Other Child|Foreign class|Secret draft|removed-child/);
});
test('viewing Inbox never writes read state and respects track, join-date and dismissal visibility',async()=>{
 const h=fixture(),data=await h.run();const ids=Array.from(data.messages,row=>row.id);
 assert.ok(ids.includes('visible'));assert.ok(ids.includes('note'));assert.ok(ids.includes('request:request'));
 for(const id of ['wrong-track','old','dismissed','private'])assert.equal(ids.includes(id),false);
 assert.equal(data.messages.find(row=>row.id==='note').unread,true);
 assert.equal(h.tables.program_student_notes[0].seen_at,null);
 assert.equal(h.tables.teacher_notification_state.length,0);
});
test('legacy support snapshot includes parent self registration without listing the parent as a child',async()=>{
 const h=fixture();h.tables.enrollment_requests.push({...h.tables.enrollment_requests[0],id:'self',student_profile_id:'parent',parent_profile_id:null,student_dismissed_at:'2026-12-01'});
 h.tables.program_subscriptions.push({mosque_id:'mosque',program_id:'class',student_profile_id:'parent',parent_profile_id:null,status:'checkout_started'});
 const result=await h.run();assert.ok(result.requests.some(r=>r.id==='self'));assert.ok(result.subscriptions.some(s=>s.student_profile_id==='parent'));
 assert.equal(result.children.some(c=>c.id==='parent'),false);
});
