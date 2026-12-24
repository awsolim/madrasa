import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {compile} from './helpers/opening-tuition.mjs';
import {helpContact} from './helpers/help-contact.mjs';
import {sectionPolicy} from './helpers/section-transition.mjs';
const code=compile(await readFile(new URL('../src/lib/programs/schedule-changes.ts',import.meta.url),'utf8'));
test('a schedule confirmation email identifies child, class, price, dates, rationale and direct action',async()=>{
 const exports={},emails=[],pushes=[];
 const db={from:table=>({select(){return this},eq(){return this},single:async()=>({data:table==='programs'?{mosque_id:'masjid'}:{slug:'assiddiq'},error:null}),update:()=>({eq:async()=>({error:null})})})};
 vm.runInNewContext(code,{exports,Date,Intl,Error,require:n=>{
  if(n==='server-only')return{};
  if(n.endsWith('/stripe/server'))return{};
  if(n.endsWith('/schedule-change-policy'))return{};
  if(n.endsWith('/help/contact'))return helpContact;
  if(n.endsWith('/section-transition'))return sectionPolicy;
  if(n.endsWith('/email/notifications'))return{sendProfileNotificationEmails:async(_db,ids,email)=>emails.push({ids,email})};
  if(n.endsWith('/email/resend'))return{getTenantAppUrl:(slug,path)=>`https://${slug}.madrasa.ca${path}`};
  if(n.endsWith('/push/send-push'))return{sendPushNotification:async(_db,push)=>pushes.push(push)};
  throw Error(n);
 }});
 await exports.notifyScheduleChange(db,{id:'change',program_id:'class',recipient_profile_id:'parent',status:'awaiting_acceptance',effective_at:'2027-01-01T15:00:00Z',change_details:{studentName:'Child',programTitle:'Weekend School',fromNames:['Saturday'],toNames:['Saturday and Sunday'],amountCents:10000,paymentType:'monthly',timeZone:'UTC',transitionMonth:'2027-01',transitionDeadlineMonth:'2027-02',acceptBefore:'2027-01-01T00:00:00Z'}});
 assert.equal(emails.length,1);assert.deepEqual(Array.from(emails[0].ids),['parent']);
 const email=emails[0].email;assert.match(email.subject,/Confirm your new schedule.*Child.*Weekend School/);
 assert.match(email.message,/\$100.00\/month/);assert.match(email.message,/teaching team/);assert.match(email.message,/awsolim@gmail.com/);assert.match(email.message,/780-655-9057/);
 assert.equal(email.action.label,'Review and confirm');assert.equal(email.action.href,'https://assiddiq.madrasa.ca/portal/schedule-changes/change');assert.equal(pushes[0].url,'/m/assiddiq/portal/schedule-changes/change');
});
