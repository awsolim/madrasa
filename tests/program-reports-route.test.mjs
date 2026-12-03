import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import * as config from '../src/lib/reports/program-report.ts';
import {validBillingMonth} from '../src/lib/finance/billing-month.ts';
const code=ts.transpileModule(await readFile(new URL('../src/app/api/programs/[programId]/exports/route.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function harness({signedIn=true,finance=true,students=true,applications=true,loadFails=false}={}){
 const calls=[],exports={};
 const db={auth:{getUser:async()=>({data:{user:signedIn?{id:'viewer'}:null},error:null})},from:()=>({select(){return this},eq(){return this},maybeSingle:async()=>({data:{id:'class',title:'Test Class'},error:null})}),rpc:async()=>({data:applications,error:null})};
 const access=ok=>ok?{ok:true}:{ok:false,status:403,error:'Access denied'};
 const mocks={
  '@/lib/finance/auth':{requireProgramFinanceAccess:async()=>access(finance)},
  '@/lib/programs/auth':{requireProgramStudentRecordAccess:async()=>access(students)},
  '@/lib/finance/audit':{recordFinanceAuditEvent:async(_db,event)=>calls.push(['audit',event])},
  '@/lib/supabase/service':{createSupabaseServiceClient:()=>db},
  '@/lib/monitoring/log-error':{logServerError:async()=>{}},
  '@/lib/finance/billing-month':{validBillingMonth},
  '@/lib/reports/program-report':config,
  '@/lib/reports/load-program-report':{loadProgramReport:async(_db,_program,type,filters)=>{calls.push(['load',type,filters]);if(loadFails)throw Error('Unavailable');return{title:'Student roster',scope:'Active',note:'Fixture',columns:[{key:'student',title:'Student'}],rows:[{student:'Example'}],emptyMessage:'No students'};}},
  '@/lib/reports/workbook':{reportTimeZone:'America/Edmonton',buildReportWorkbook:async()=>new Uint8Array([1,2,3])},
 };
 new Function('exports','require',code)(exports,name=>{if(name in mocks)return mocks[name];throw Error(name)});
 return{calls,run:(query='',token=true)=>exports.GET(new Request('https://demo.test/api/programs/class/exports?'+query,{headers:token?{authorization:'Bearer signed-token'}:{}}),{params:Promise.resolve({programId:'class'})})};
}
test('every report and its preview verify the corresponding permission before loading data',async()=>{
 for(const [type,options] of [['students',{students:false}],['applications',{applications:false}],['finance_summary',{finance:false}],['payment_history',{finance:false}]]){
  for(const preview of ['', '&format=preview']){const h=harness(options);assert.equal((await h.run(`type=${type}${preview}`)).status,403);assert.equal(h.calls.length,0);}
 }
 const h=harness();assert.equal((await h.run('',false)).status,401);assert.equal(h.calls.length,0);
 assert.equal((await harness({signedIn:false}).run()).status,401);
});
test('preview returns record counts and sample rows without download auditing or caching',async()=>{
 const h=harness();const response=await h.run('type=students&format=preview');assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'private, no-store');const preview=await response.json();assert.equal(preview.rowCount,1);assert.equal(preview.rows[0].student,'Example');assert.equal(h.calls.some(call=>call[0]==='audit'),false);
});
test('download preserves report filters, supplies a descriptive filename and audits the completed export',async()=>{
 const h=harness();const response=await h.run('type=payment_history&month=2026-11');assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/spreadsheetml/);assert.match(response.headers.get('content-disposition'),/test-class-student-roster-2026-11.xlsx/);assert.equal(h.calls[0][2].month,'2026-11');assert.equal(h.calls[1][1].metadata.rows,1);
});
test('invalid filters and obsolete exception reports never produce misleading sheets; failed reads return errors',async()=>{
 for(const query of ['type=other','type=finance_exceptions','scope=other','stage=other','month=2026-99']){const h=harness();assert.equal((await h.run(query)).status,400);assert.equal(h.calls.length,0);}
 const h=harness({loadFails:true});const response=await h.run();assert.equal(response.status,503);assert.match((await response.json()).error,/complete report/);assert.equal(h.calls.some(call=>call[0]==='audit'),false);
});
