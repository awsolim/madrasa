import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as policy from '../src/lib/programs/instructor-assignment.ts';
const code=ts.transpileModule(await readFile(new URL('../src/app/api/programs/[programId]/instructors/route.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const teacher='00000000-0000-0000-0000-000000000002';
function harness({authenticated=true,error=null,notificationFails=false}={}){
  const calls=[],exports={},emails=[];
  const db={auth:{getUser:async()=>({data:{user:authenticated?{id:'admin'}:null}})},rpc:async(name,args)=>{calls.push({name,args});return{data:{assignmentId:'assignment',eventId:'event',title:'Weekend School',mosqueId:'mosque'},error}},from:()=>({select:()=>({eq:()=>({single:async()=>({data:{slug:'demo'}})})})})};
  vm.runInNewContext(code,{exports,Response,require:name=>{
    if(name.endsWith('/supabase/service'))return{createSupabaseServiceClient:()=>db};
    if(name.endsWith('/instructor-assignment'))return policy;
    if(name.endsWith('/email/notifications'))return{sendProfileNotificationEmails:async(_db,recipients,email)=>{emails.push({recipients,email});return{failed:notificationFails?1:0}}};
    if(name.endsWith('/email/resend'))return{getTenantAppUrl:(slug,path)=>`https://${slug}.example.test${path}`};
    if(name.endsWith('/push/send-push'))return{sendPushNotification:async()=>({})};
    if(name.endsWith('/monitoring/log-error'))return{logServerError:async()=>{}};
    throw Error(name);
  }});
  return{calls,emails,run:body=>exports.POST(new Request('https://example.test/api/assign',{method:'POST',headers:{authorization:'Bearer token'},body:JSON.stringify(body)}),{params:Promise.resolve({programId:'class'})})};
}
const body=()=>({teacherId:teacher,confirmed:true,permissions:policy.assignmentPermissions(true),actorId:'spoof'});
test('assignment authenticates the actor and requires explicit valid confirmation',async()=>{
  const unauth=harness({authenticated:false});assert.equal((await unauth.run(body())).status,401);assert.equal(unauth.calls.length,0);
  for(const input of [{...body(),confirmed:false},{...body(),permissions:{}},{...body(),teacherId:'invalid'}]){const h=harness();assert.equal((await h.run(input)).status,400);assert.equal(h.calls.length,0)}
  const h=harness();assert.equal((await h.run(body())).status,200);assert.equal(h.calls[0].args.p_actor_id,'admin');
  assert.equal(h.emails[0].recipients[0],teacher);assert.match(h.emails[0].email.action.href,/teacher\/classes\/class$/);
});
test('authorization and duplicates are surfaced without notifications, delivery failure never claims the grant failed',async()=>{
  for(const [code,status] of [['42501',403],['23505',409]]){const h=harness({error:{code,message:'Rejected'}});assert.equal((await h.run(body())).status,status);assert.equal(h.emails.length,0)}
  const h=harness({notificationFails:true});const response=await h.run(body());assert.equal(response.status,200);assert.match((await response.json()).warning,/Access granted/);assert.equal(h.calls.length,1);
});
