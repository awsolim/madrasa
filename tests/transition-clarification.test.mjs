import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {timingSafeEqual} from 'node:crypto';
import {compile} from './helpers/opening-tuition.mjs';
import {helpContact} from './helpers/help-contact.mjs';
import * as transitionMessage from '../src/lib/programs/transition-message.ts';
const source=compile(await readFile(new URL('../src/lib/programs/schedule-changes.ts',import.meta.url),'utf8'));
function fixture({status='awaiting_acceptance',already=false,lateResponse=false,failed=false,linked=true}={}) {
 const emails=[],audits=[],exports={};
 const change={id:'change',program_id:'class',student_profile_id:'child',recipient_profile_id:'parent',status,change_details:{attendanceOnAcceptance:true,transitionDeadlineMonth:'2099-02',acceptBefore:'2099-02-01T00:00:00Z',studentName:'Child',programTitle:'Weekend School',toNames:['Both days'],amountCents:10000,paymentType:'monthly',timeZone:'UTC'}};
 const db={from(table){let fields='*';const q={select(value){fields=value;return q},eq(){return q},contains(){return q},limit(){return q},single:async()=>({data:table==='program_track_switch_requests'?(fields==='status'?{status:lateResponse?'declined':status}:change):table==='programs'?{mosque_id:'masjid'}:{slug:'assiddiq'},error:null}),insert(value){assert.equal(table,'program_finance_audit_events');audits.push(value);return Promise.resolve({error:null});},update(){throw Error('No proposal writes');},delete(){throw Error('No deletion');},then(yes,no){return Promise.resolve({data:table==='parent_child_links'?(linked?[{id:'link'}]:[]):already||audits.length?[{id:'audit'}]:[],error:null}).then(yes,no)}};return q;}};
 vm.runInNewContext(source,{exports,Date,Intl,Error,Number,require:n=>{
  if(n==='server-only'||n.endsWith('/stripe/server')||n.endsWith('/schedule-change-policy')||n.endsWith('/section-transition'))return{};
  if(n.endsWith('/transition-message'))return transitionMessage;
  if(n.endsWith('/help/contact'))return helpContact;
  if(n.endsWith('/email/notifications'))return{sendProfileNotificationEmails:async(_db,ids,payload)=>{emails.push({ids,payload});return{sent:failed?0:1,failed:failed?1:0,reasons:[]}}};
  if(n.endsWith('/email/resend'))return{getTenantAppUrl:(slug,path)=>`https://${slug}.madrasa.ca${path}`};
  if(n.endsWith('/push/send-push'))return{sendPushNotification(){throw Error('Clarification must not push');}};
  throw Error(n);
 }});
 return{emails,audits,run:()=>exports.sendTransitionClarification(db,'class','change','admin')};
}
test('one clarification keeps the same proposal link and terms, uses a new email key, and records delivery',async()=>{
 const h=fixture();assert.equal((await h.run()).state,'sent');assert.equal((await h.run()).state,'skipped');
 assert.equal(h.emails.length,1);const email=h.emails[0].payload;
 assert.match(email.subject,/clarification/);assert.match(email.message,/same request sent earlier/);assert.match(email.message,/already responded/);
 assert.equal(email.eventKey,'schedule-change:change:clarification-v1');assert.equal(email.action.href,'https://assiddiq.madrasa.ca/portal/schedule-changes/change');
 assert.equal(h.audits[0].actor_profile_id,'admin');
});
test('answered proposals, previous clarification deliveries and changed parent links are skipped',async()=>{
 for(const options of [{status:'declined'},{status:'scheduled'},{already:true},{linked:false},{lateResponse:true}]){const h=fixture(options);assert.equal((await h.run()).state,'skipped');assert.equal(h.emails.length,0);}
});
test('failed email delivery is not recorded as a successful clarification',async()=>{
 const h=fixture({failed:true});await assert.rejects(h.run(),/not confirmed sent/);assert.equal(h.audits.length,0);
});

const routeCode=compile(await readFile(new URL('../src/app/api/internal/class-lifecycle/route.ts',import.meta.url),'utf8'));
test('the existing internal worker requires its secret, explicit confirmation and both staff capabilities for a bounded clarification batch',async()=>{
 const exports={},calls=[];
 vm.runInNewContext(routeCode,{exports,Response,Buffer,Date,Set,process:{env:{SUPABASE_SERVICE_ROLE_KEY:'service-secret'}},require:n=>{
  if(n==='node:crypto')return{timingSafeEqual};if(n.endsWith('/supabase/service'))return{createSupabaseServiceClient:()=>({})};
  if(n.endsWith('/programs/auth'))return{requireProgramEnrollmentAccess:async()=>({ok:true})};
  if(n.endsWith('/finance/auth'))return{requireProgramFinanceAccess:async()=>({ok:true})};
  if(n.endsWith('/support-view/uuid'))return{supportUuid:v=>typeof v==='string'&&/^[a-f0-9-]{36}$/.test(v)};
  if(n.endsWith('/programs/schedule-changes'))return{sendTransitionClarification:async(_db,program,id,actor)=>{calls.push({program,id,actor});return{state:'sent'}},maintainScheduleChanges(){throw Error('Do not run unrelated maintenance');}};
  if(n.endsWith('/programs/schedule-response-delivery'))return{deliverScheduleResponses:async()=>{throw Error('Not part of clarification delivery');}};
  if(n.endsWith('/programs/lifecycle')||n.endsWith('/monitoring/log-error'))return{};throw Error(n);
 }});
 const id='11111111-1111-1111-1111-111111111111',body={action:'clarify_schedule_transition',confirmed:true,programId:id,actorId:id,changeIds:[id]};
 const request=(payload,token='service-secret')=>new Request('https://madrasa.ca/api/internal/class-lifecycle',{method:'POST',headers:{authorization:`Bearer ${token}`},body:JSON.stringify(payload)});
 assert.equal((await exports.POST(request(body,'wrong'))).status,401);
 assert.equal((await exports.POST(request({...body,confirmed:false}))).status,400);
 assert.equal((await exports.POST(request({...body,changeIds:[id,id,id]}))).status,400);
 assert.equal((await exports.POST(request(body))).status,200);assert.equal(calls.length,1);
});
