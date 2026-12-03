import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import {instructorDepartureLabel} from '../src/lib/programs/instructor-history.ts';
const source=await readFile(new URL('../src/app/api/programs/[programId]/instructors/[assignmentId]/route.ts',import.meta.url),'utf8');
const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const teacher='00000000-0000-0000-0000-000000000002';
function route({allowed=true,removed=true,error=null}={}){
  const calls=[],exports={};
  vm.runInNewContext(code,{exports,Response,require:name=>{
    if(name.endsWith('/programs/auth'))return{requireProgramManageAccess:async()=>allowed?{ok:true}:{ok:false,status:403,error:'Not allowed'}};
    if(name.endsWith('/supabase/service'))return{createSupabaseServiceClient:()=>({auth:{getUser:async()=>({data:{user:{id:'director'}}})},rpc:async(name,args)=>{calls.push({name,args});return{data:removed,error}}})};
    if(name.endsWith('/monitoring/log-error'))return{logServerError:async()=>{}};
    throw Error(name);
  }});
  return{calls,run:body=>exports.DELETE(new Request('https://example.test/api/remove',{method:'DELETE',headers:{authorization:'Bearer fixture','content-type':'application/json'},body:JSON.stringify(body)}),{params:Promise.resolve({programId:'class',assignmentId:'assignment'})})};
}
test('removal requires explicit confirmation and the expected instructor identity',async()=>{
  for(const body of [{},{confirmed:false,expectedTeacherId:teacher},{confirmed:true},{confirmed:true,expectedTeacherId:'invalid'}]){
    const h=route();assert.equal((await h.run(body)).status,400);assert.equal(h.calls.length,0);
  }
});
test('authorization precedes deletion and client-supplied actor identity is ignored',async()=>{
  const denied=route({allowed:false});assert.equal((await denied.run({confirmed:true,expectedTeacherId:teacher})).status,403);assert.equal(denied.calls.length,0);
  const h=route();assert.equal((await h.run({confirmed:true,expectedTeacherId:teacher,actorProfileId:'spoof'})).status,200);
  assert.equal(h.calls[0].name,'remove_program_instructor');assert.equal(h.calls[0].args.p_actor_profile_id,'director');assert.equal(h.calls[0].args.p_expected_teacher_id,teacher);
});
test('a stale invitation produces a conflict instead of removing its new instructor',async()=>{
  const h=route({error:{code:'40001',message:'Assignment changed'}});
  assert.equal((await h.run({confirmed:true,expectedTeacherId:null})).status,409);
});
test('history distinguishes attributed removal, self-resignation and uncertain legacy events',()=>{
  assert.equal(instructorDepartureLabel({departure_kind:'removed',actor_display_name:'Sheikh Mohamed'}),'Removed by Sheikh Mohamed');
  assert.equal(instructorDepartureLabel({departure_kind:'resigned'}),'Resigned');
  assert.equal(instructorDepartureLabel({}),'Left or was removed');
});
