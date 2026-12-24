import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {compile} from './helpers/opening-tuition.mjs';
const code=compile(await readFile(new URL('../src/app/api/programs/[programId]/section-transition/route.ts',import.meta.url),'utf8'));
const track='00000000-0000-0000-0000-000000000001';
function harness({manage=true,finance=true}={}){
 const calls=[],exports={};
 const db={auth:{getUser:async()=>({data:{user:{id:'admin'}},error:null})},from(table){calls.push(['read',table]);return{select(){return this},eq(){return this},order(){return this},limit(){return this},in(){return this},is(){return this},not(){return this},single:async()=>({data:{id:'class',is_paid:true,title:'School'},error:null}),then:resolve=>Promise.resolve({data:[],error:null}).then(resolve)}},rpc:async(name,args)=>{calls.push([name,args]);return{data:name==='section_transition_ready'?2:null,error:null}}};
 vm.runInNewContext(code,{exports,Error,Response,Set,Date,JSON,require:n=>{
  if(n.endsWith('/supabase/service'))return{createSupabaseServiceClient:()=>db};
  if(n.endsWith('/programs/auth'))return{requireProgramManageAccess:async()=>({ok:manage,error:'Denied'})};
  if(n.endsWith('/finance/auth'))return{requireProgramFinanceAccess:async()=>({ok:finance,error:'Finance denied'})};
  if(n.endsWith('/billing-month'))return{validBillingMonth:v=>/^\d{4}-(0[1-9]|1[0-2])$/.test(v)};
  throw Error(n);
 }});
 const run=(body,token=true)=>exports[body?'POST':'GET'](new Request('https://app/api/transition',{method:body?'POST':'GET',headers:token?{authorization:'Bearer synthetic'}:{},...(body?{body:JSON.stringify(body)}:{})}),{params:Promise.resolve({programId:'class'})});
 return{calls,run};
}
test('transition rosters and configuration require director/admin and finance permissions',async()=>{
 const anonymous=harness();assert.notEqual((await anonymous.run(null,false)).status,200);assert.equal(anonymous.calls.length,0);
 const denied=harness({manage:false});assert.notEqual((await denied.run()).status,200);assert.equal(denied.calls.length,0);
 const noFinance=harness({finance:false});assert.notEqual((await noFinance.run()).status,200);assert.equal(noFinance.calls.some(c=>c[1]==='enrollments'),false);
});
test('saving setup requires explicit review and derives actor and class from authenticated context',async()=>{
 const h=harness();assert.notEqual((await h.run({action:'configure',trackId:track,month:'2027-02',priceCents:10000})).status,200);
 assert.equal(h.calls.some(c=>c[0]==='configure_section_transition'),false);
 const response=await h.run({action:'configure',confirmed:true,trackId:track,month:'2027-02',priceCents:10000,actor:'forged',programId:'other'});
 assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'private, no-store');
 const args=h.calls.find(c=>c[0]==='configure_section_transition')[1];assert.equal(args.p_actor,'admin');assert.equal(args.p_program,'class');
 assert.equal(h.calls.some(c=>/schedule_change|notify/.test(c[0])),false);
});
