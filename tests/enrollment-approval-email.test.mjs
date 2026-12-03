import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
const source=ts.createSourceFile('enrollment.ts',await readFile(new URL('../src/lib/email/enrollment.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true);
const names=['sendEnrollmentReviewedEmail','renderShell','registrationConfirmationUrl','portalInboxUrl','profileName'];
const code=ts.transpileModule(source.statements.filter(node=>ts.isFunctionDeclaration(node)&&names.includes(node.name?.text)).map(node=>node.getText(source)).join('\n'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function fixture({status='approved',completed=false,paid=true,bypassed=false}={}){
 const sent=[],exports={};
 const context={request:{id:'application',status,admission_completed_at:completed?'2026-12-01':null,payment_bypassed:bypassed},program:{id:'class',title:'Quran Class',is_paid:paid},mosque:{slug:'assiddiq'},student:{id:'student',full_name:'Example Student'},parent:{id:'parent',email:'parent@example.test'}};
 vm.runInNewContext(code,{exports,Error,loadEnrollmentEmailContexts:async()=>[context],createSupabaseServiceClient:()=>({rpc:async()=>({data:true})}),filterNotificationRecipients:async()=>['parent'],getTenantAppUrl:(slug,path)=>`https://${slug}.madrasa.ca${path}`,escapeHtml:value=>value,notificationPreferenceInstructionsHtml:'',notificationPreferenceInstructionsText:'',sendEmail:async message=>{sent.push(message);return{skipped:false};}});
 return{sent,run:()=>exports.sendEnrollmentReviewedEmail('application','teacher')};
}
test('approval email explains unfinished enrollment and links directly to the exact registration',async()=>{
 const h=fixture();await h.run();const email=h.sent[0];
 assert.equal(email.to,'parent@example.test');assert.match(email.text,/Approval alone does not complete enrollment/);
 assert.match(email.text,/finish the confirmation or Stripe checkout/);assert.match(email.text,/account used to apply/);
 assert.match(email.text,/Even if no payment is due today/);
 assert.match(email.html,/href="https:\/\/assiddiq\.madrasa\.ca\/registration\/application"/);
 assert.match(email.html,/>Complete Registration<\/a>/);
});
test('free and waived enrollment emails do not imply that a paid subscription is required',async()=>{
 for(const options of [{paid:false},{bypassed:true}]){
  const h=fixture(options);await h.run();assert.match(h.sent[0].text,/finish the confirmation or Stripe checkout/);
  assert.doesNotMatch(h.sent[0].text,/finish the setup to join/);
 }
});
test('completed or rejected applications do not ask the payer to register again',async()=>{
 for(const options of [{completed:true},{status:'rejected'}]){
  const h=fixture(options);await h.run();assert.match(h.sent[0].html,/>Open Inbox<\/a>/);
  assert.doesNotMatch(h.sent[0].text,/Approval alone|finish the confirmation/);
 }
});
