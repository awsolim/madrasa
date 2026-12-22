import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
const code=ts.transpileModule(await readFile(new URL('../src/lib/support-view/access.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const target='11111111-1111-1111-1111-111111111111';
const uuid={};vm.runInNewContext(ts.transpileModule(await readFile(new URL('../src/lib/support-view/uuid.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:uuid});
function fixture({signed=true,admin=true,active=true,tenant=true,account='parent',member=true,queryError=false,childLinked=false}={}){
 const queries=[],exports={};
 const db={auth:{getUser:async()=>({data:{user:signed?{id:'admin'}:null},error:null})},rpc:async()=>({data:admin&&active,error:queryError?Error('timeout'):null}),from(table){
  const filters={};const q={select(){return q},eq(key,value){filters[key]=value;return q},in(key,value){filters[key]=value;return q},limit(){return q},maybeSingle:async()=>result(),then(yes,no){return Promise.resolve(result()).then(yes,no)}};
  function result(){queries.push({table,filters});return{error:queryError?Error('timeout'):null,data:table==='parent_child_links'?(childLinked?[{id:'link'}]:[]):table==='mosques'?{id:'mosque',name:'Demo',slug:'demo'}:table==='profiles'?{id:target,account_type:account,full_name:'Parent'}:filters.profile_id==='admin'?(admin&&active&&filters.role==='admin'&&filters.status==='active'?{id:'membership'}:null):(tenant&&member?[{role:account}]:[])}}
  return q;
 }};
 vm.runInNewContext(code,{exports,Error,require:name=>name==='./uuid'?uuid:{}});
 return{queries,run:(token=true,id=target)=>exports.authorizeSupportView(db,new Request('https://madrasa.ca/api',{headers:token?{authorization:'Bearer fixture'}:{}}),'demo',id)};
}
test('support viewing requires a verified signed-in active admin before reading any target data',async()=>{
 for(const options of [{signed:false},{admin:false},{active:false}]){
  const h=fixture(options);await assert.rejects(h.run(),error=>[401,403].includes(error.status));
  assert.equal(h.queries.some(query=>query.table==='profiles'),false);
 }
 const h=fixture();await assert.rejects(h.run(false),error=>error.status===401);assert.equal(h.queries.length,0);
});
test('target must be a parent/student with a current membership in the same masjid',async()=>{
 for(const options of [{tenant:false},{member:false},{childLinked:true},{account:'admin'},{account:'child'}])await assert.rejects(fixture(options).run(),error=>error.status===403);
 for(const account of ['parent','student','teacher']){
  const h=fixture({account}),context=await h.run();assert.equal(context.actorId,'admin');assert.equal(context.profile.id,target);
  assert.ok(h.queries.filter(query=>query.table==='mosque_memberships').every(query=>query.filters.mosque_id==='mosque'&&query.filters.status==='active'));
 }
});
test('forged profile identifiers and failed authorization queries cannot grant access',async()=>{
 await assert.rejects(fixture().run(true,'student,role.eq.admin'),error=>error.status===400);
 await assert.rejects(fixture({queryError:true}).run(),/Could not verify/);
});
