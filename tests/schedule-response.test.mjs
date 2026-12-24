import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as policy from '../src/lib/programs/schedule-response.ts';

const change=()=>({id:'change',program_id:'class',student_profile_id:'child',status:'scheduled',effective_at:'2027-01-01T06:00:00Z',change_details:{studentName:'Adam Marwan',programTitle:'Weekend School',timeZone:'America/Resolute',attendanceOnAcceptance:true,attendanceAppliedAt:'2026-12-23T22:00:00Z',priceChanged:true,amountCents:10000,toNames:['Saturday and Sunday']}});
test('success follows completed attendance, not acceptance or a scheduled future operation',()=>{
  const c=change();
  assert.equal(policy.scheduleResponseOutcome(c),'switched');
  const notice=policy.scheduleResponseNotice(c,'switched');
  assert.equal(notice.title,'Adam Marwan has switched to both days');
  assert.match(notice.message,/\$100.00 on January 1, 2027/);
  delete c.change_details.attendanceAppliedAt;
  assert.equal(policy.scheduleResponseOutcome(c),null);
  c.status='processing';assert.equal(policy.scheduleResponseOutcome(c),null);
  c.change_details.error='Temporary failure';assert.equal(policy.scheduleResponseOutcome(c),'review');
  c.status='awaiting_acceptance';assert.equal(policy.scheduleResponseOutcome(c),null);
  c.status='declined';assert.equal(policy.scheduleResponseOutcome(c),'declined');
  assert.match(policy.scheduleResponseNotice(c,'declined').message,/Enrollment and billing are still active/);
  c.change_details.attendanceOnAcceptance=false;
  assert.doesNotMatch(policy.scheduleResponseNotice(c,'declined').message,/withdrawal/);
});

const code=ts.transpileModule(await readFile(new URL('../src/lib/programs/schedule-response-delivery.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function harness(){
  const c=change(),key=policy.scheduleResponseKey(c.id,'switched'),emails=[],pushes=[],logs=[],calls=[];
  let notified=false,leased=false,fail=null;
  const receipts={};c.staff_response_deliveries=receipts;
  const db={
    async rpc(name,args){
      calls.push(name);
      if(name==='schedule_response_delivery_queue')return{data:notified?[]:[{key,outcome:'switched',change:c}]};
      if(name==='claim_schedule_response'){const available=!leased;leased=true;return{data:available};}
      if(name==='record_schedule_response_delivery'){(receipts[key]??={})[args.p_profile]=true;return{data:true};}
      if(name==='mark_schedule_response_notified'){notified=true;return{data:true};}
      throw Error(name);
    },
    from(table){const q={select(){return q},eq(){return q},single:async()=>({data:table==='programs'?{id:'class',mosque_id:'masjid',title:'Weekend School'}:{slug:'assiddiq'}}),then(resolve,reject){return Promise.resolve({data:[{profile_id:'admin'}]}).then(resolve,reject)}};return q;},
  };
  const exports={};
  vm.runInNewContext(code,{exports,Set,Error,require:name=>{
    if(name==='server-only')return{};
    if(name.endsWith('/schedule-response'))return policy;
    if(name.endsWith('/push/program-recipients'))return{getProgramLeadershipProfileIds:async()=>['director','admin']};
    if(name.endsWith('/email/resend'))return{getTenantAppUrl:(slug,path)=>`https://${slug}.madrasa.ca${path}`};
    if(name.endsWith('/email/notifications'))return{sendProfileNotificationEmails:async(_db,ids,email)=>{emails.push({ids,email});return{failed:ids.includes(fail)?1:0,reasons:[]}}};
    if(name.endsWith('/push/send-push'))return{sendPushNotification:async(_db,p)=>pushes.push(p)};
    if(name.endsWith('/monitoring/log-error'))return{logServerError:async(_db,l)=>logs.push(l)};
    throw Error(name);
  }});
  return{run:()=>exports.deliverScheduleResponses(db),emails,pushes,logs,calls,receipts,key,setFailure:id=>{fail=id},expireLease:()=>{leased=false}};
}
test('staff delivery identifies child and class, uses role-correct direct links, and acknowledges independently of family notifications',async()=>{
  const h=harness();await h.run();await h.run();
  assert.equal(h.emails.length,2);assert.equal(h.pushes.length,2);
  assert.deepEqual(Array.from(h.emails[0].ids),['director']);assert.deepEqual(Array.from(h.emails[1].ids),['admin']);
  assert.match(h.emails[0].email.subject,/Adam Marwan has switched to both days.*Weekend School/);
  for(const [index,route] of [[0,'teacher/classes'],[1,'admin/programs']]){
    const e=h.emails[index].email;assert.equal(e.includeAdmins,true);assert.equal(e.category,'applications');
    assert.ok(e.action.href.includes(`/${route}/class/finances?studentId=child`));assert.match(e.action.href,/scheduleResponse=switched/);
    assert.equal(e.adminAction.href,e.action.href);assert.equal(e.eventKey,h.key);
  }
  assert.doesNotMatch(h.calls.join(' '),/notifyScheduleChange|respond_schedule_change|apply_schedule_change/);
});
test('failed delivery remains queued, suppresses push until complete, and does not re-email recipients already delivered',async()=>{
  const h=harness();h.setFailure('admin');await h.run();
  assert.equal(h.emails.length,2);assert.equal(h.pushes.length,0);assert.equal(h.logs.length,1);
  assert.equal(h.receipts[h.key].director,true);assert.equal(h.receipts[h.key].admin,undefined);
  h.expireLease();h.setFailure(null);await h.run();
  assert.equal(h.emails.length,3);assert.deepEqual(Array.from(h.emails[2].ids),['admin']);
  assert.equal(h.pushes.length,2);await h.run();assert.equal(h.emails.length,3);
});
