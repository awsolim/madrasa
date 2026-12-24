import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {compile} from './helpers/opening-tuition.mjs';
import {helpContact} from './helpers/help-contact.mjs';
const code=compile(await readFile(new URL('../src/app/api/account/report-problem/route.ts',import.meta.url),'utf8'));
function harness({fail=false}={}) {
 const exports={},emails=[];
 const db={auth:{getUser:async()=>({data:{user:{id:'parent',email:'parent@example.test'}},error:null})},from:()=>({select(){return this},eq(){return this},maybeSingle:async()=>({data:{full_name:'Parent',account_type:'parent'}})})};
 vm.runInNewContext(code,{exports,Response,Error,process:{env:{}},require:name=>{
  if(name.endsWith('/supabase/service'))return{createSupabaseServiceClient:()=>db};
  if(name.endsWith('/help/contact'))return helpContact;
  if(name.endsWith('/email/resend'))return{escapeHtml:s=>s.replaceAll('<','&lt;').replaceAll('>','&gt;'),renderEmailShell:v=>v.body,sendEmail:async email=>{if(fail)throw Error('Delivery unavailable');emails.push(email)}};
  if(name.endsWith('/monitoring/log-error'))return{logServerError:async()=>{}};
  throw Error(name);
 }});
 return{emails,run:(body,token=true)=>exports.POST(new Request('https://app/api/account/report-problem',{method:'POST',headers:token?{authorization:'Bearer synthetic'}:{},body:JSON.stringify(body)}))};
}
test('help requests reach the owner, include a safe page/reference, and can be replied to directly',async()=>{
 const h=harness(),response=await h.run({category:'question',message:'<script>help</script>',url:'https://assiddiq.madrasa.ca/portal/classes?secret=hidden#token',reference:'error-123'});
 assert.equal(response.status,200);assert.equal(h.emails.length,1);const email=h.emails[0];
 assert.equal(email.to,'awsolim@gmail.com');assert.equal(email.replyTo,'parent@example.test');assert.match(email.subject,/Help request/);assert.match(email.text,/error-123/);
 assert.doesNotMatch(email.text,/secret|hidden|#token/);assert.doesNotMatch(email.html,/<script>/);assert.match(email.html,/&lt;script&gt;/);
});
test('unauthenticated and invalid reports send nothing; delivery failure is not reported as success',async()=>{
 const h=harness();assert.equal((await h.run({message:'help'},false)).status,401);
 for(const body of [{message:''},{message:'x'.repeat(5001)},{message:'help',category:'forged'}])assert.equal((await h.run(body)).status,400);
 assert.equal(h.emails.length,0);const failed=harness({fail:true});assert.equal((await failed.run({message:'help'})).status,500);
});
test('support page context strips query strings, fragments and unsupported protocols',()=>{
 assert.equal(helpContact.safeSupportPage('javascript:alert(1)'),null);
 assert.equal(helpContact.safeSupportPage('/portal/classes?checkout=secret'),'https://madrasa.ca/portal/classes');
});
