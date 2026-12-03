import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
const code=ts.transpileModule(await readFile(new URL('../src/app/api/programs/[programId]/finance/cycle-adjustments/route.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const id=n=>`00000000-0000-0000-0000-${String(n).padStart(12,'0')}`;
const choice={key:'invoice:in_one',target:'invoice',month:'2026-12',amountCents:10000,currency:'cad',periodStart:'2026-12-01T15:00:00Z',periodEnd:'2027-01-01T15:00:00Z',subscriptionId:'sub_one',invoiceId:'in_one',requestId:null,fingerprint:'server-fingerprint'};
function harness({user=true,permitted=true,target='invoice',existing=null}={}){
  const calls=[],inserts=[],filters=[];
  const db={auth:{getUser:async()=>({data:{user:user?{id:id(1)}:null}})},from:()=>({insert(value){inserts.push(value);return this;},select(){return this;},eq(k,v){filters.push([k,v]);return this;},async single(){return{data:existing??{id:id(5),...inserts[0],status:'processing'}};}})};
  const exports={};vm.runInNewContext(code,{exports,Response,Date,require:name=>{
    if(name.endsWith('/supabase/service'))return{createSupabaseServiceClient:()=>db};
    if(name.endsWith('/finance/auth'))return{requireProgramFinanceAccess:async()=>permitted?{ok:true}:{ok:false,status:403,error:'Finance access required'}};
    if(name.endsWith('/finance/cycle-adjustment-server'))return{previewCycleAdjustments:async(...args)=>{calls.push(['preview',args]);return{choices:[{...choice,target}],previous:[],warnings:[],accountId:'acct_school'};},applyCycleAdjustment:async(_db,record)=>calls.push(['apply',record])};
    if(name.endsWith('/monitoring/log-error'))return{logServerError:async()=>{}};throw Error(name);
  }});
  return{calls,inserts,filters,run:(body,auth=true)=>exports.POST(new Request('https://demo.madrasa.ca/api/test',{method:'POST',headers:auth?{authorization:'Bearer fixture'}:{},body:JSON.stringify({studentProfileId:id(2),...body})}),{params:Promise.resolve({programId:id(3)})})};
}
test('authentication and explicit finance authorization precede all previews and writes',async()=>{
  for(const [options,auth,status] of [[{},false,401],[{user:false},true,401],[{permitted:false},true,403]]){const h=harness(options);assert.equal((await h.run({action:'preview'},auth)).status,status);assert.equal(h.calls.length,0);assert.equal(h.inserts.length,0);}
});
test('a stale or browser-invented amount cannot become a payment exception',async()=>{
  const h=harness();const response=await h.run({action:'confirm',confirmed:true,kind:'waiver',reason:'Approved by director',key:choice.key,fingerprint:'old',amountCents:1});assert.equal(response.status,409);assert.equal(h.inserts.length,0);
});
test('confirmation uses server-owned invoice, amount, account and actor and requires a reason',async()=>{
  const h=harness();const body={action:'confirm',confirmed:true,kind:'waiver',reason:'Approved by director',key:choice.key,fingerprint:choice.fingerprint,amountCents:1,stripe_account_id:'acct_attacker'};
  assert.equal((await h.run({...body,confirmed:false})).status,400);assert.equal((await h.run({...body,reason:''})).status,400);
  assert.equal((await h.run(body)).status,200);assert.equal(h.inserts[0].amount_cents,10000);assert.equal(h.inserts[0].stripe_account_id,'acct_school');assert.equal(h.inserts[0].actor_profile_id,id(1));assert.equal(h.calls.at(-1)[0],'apply');
});
test('external receipts require an actual receipt date and cannot target a future or opening payment',async()=>{
  const body={action:'confirm',confirmed:true,kind:'external',reason:'E-transfer verified',key:choice.key,fingerprint:choice.fingerprint};
  assert.equal((await harness().run(body)).status,400);
  assert.equal((await harness().run({...body,receivedOn:'2026-02-31'})).status,400);
  for(const target of ['next','opening']){const h=harness({target});assert.equal((await h.run({...body,receivedOn:'2026-01-01'})).status,409);assert.equal(h.inserts.length,0);}
});
test('rechecking a pending operation reuses its stored terms and scopes lookup to this student and class',async()=>{
  const existing={id:id(5),target:'invoice',status:'processing',amount_cents:10000,kind:'waiver'};const h=harness({existing});
  assert.equal((await h.run({action:'confirm',confirmed:true,operationId:id(5),amountCents:1})).status,200);
  assert.equal(h.inserts.length,0);assert.equal(h.calls[0][1].amount_cents,10000);assert.deepEqual(h.filters,[['id',id(5)],['program_id',id(3)],['student_profile_id',id(2)]]);
});
