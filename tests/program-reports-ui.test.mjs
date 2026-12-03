import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import * as React from 'react';
import * as jsx from 'react/jsx-runtime';
import {renderToStaticMarkup} from 'react-dom/server';
import * as config from '../src/lib/reports/program-report.ts';
import * as months from '../src/lib/finance/billing-month.ts';
const code=ts.transpileModule(await readFile(new URL('../src/components/data/program-exports.tsx',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
function render({from='finances',type='students',empty=false,error=false,access={student_records:true,applications:true,finance:true}}={}){
 const exports={};const preview={title:'Roster',rowCount:empty?0:47,columns:[{key:'student',title:'Student'},{key:'age',title:'Age'}],rows:empty?[]:[{student:'Example Student',age:9}],emptyMessage:'No matching students.'};
 const mocks={react:React,'react/jsx-runtime':jsx,'next/navigation':{useSearchParams:()=>new URLSearchParams({type,from})},
 '@/components/layout/page-title-bar':{PageTitleBar:({title,backHref,backLabel})=>React.createElement('header',null,React.createElement('a',{href:backHref},backLabel),title)},
 '@/components/data/empty-state':{EmptyState:({title})=>React.createElement('p',null,title)},
 '@/hooks/use-notification-counts':{useSessionUserId:()=> 'viewer'},'@/lib/client-cache':{},'@/lib/supabase/client':{},
 '@/lib/query-cache':{useCachedQuery:key=>key?.startsWith('program-report-access:')?{data:{program:{title:'Example class',start_date:'2026-09-01',schedule_timezone:'America/Edmonton'},access}}:{data:preview,error:error?'Connection failed':null}},
 '@/lib/finance/billing-month':months,'@/lib/reports/program-report':config,'@/lib/utils':{cn:(...v)=>v.filter(Boolean).join(' ')}};
 new Function('exports','require',code)(exports,name=>{if(name in mocks)return mocks[name];throw Error(name);});
 return renderToStaticMarkup(React.createElement(exports.ProgramExportsPage,{slug:'demo',programId:'class',mode:'teacher'}));
}
test('report center shows four concise choices, actual preview counts and a rectangular download button',()=>{
 const html=render();assert.equal((html.match(/type="radio"/g)??[]).length,4);assert.match(html,/47 records/);assert.match(html,/Example Student/);assert.match(html,/Download Excel/);assert.match(html,/finances\?view=overview/);assert.match(html,/rounded-md bg-\[#17624F\]/);assert.doesNotMatch(html,/Selected export|Billing exceptions|ready-to-use/);
});
test('no data or failed preview disables download rather than passing an empty sheet off as useful',()=>{
 assert.match(render({empty:true}),/disabled=""/);assert.match(render({empty:true}),/No matching students/);
 assert.match(render({error:true}),/disabled=""/);assert.match(render({error:true}),/Couldn’t load the report/);
});
test('report choices honor independent instructor permissions and default class navigation stays local',()=>{
 const html=render({from:'class',access:{student_records:false,applications:false,finance:true}});assert.equal((html.match(/type="radio"/g)??[]).length,2);assert.doesNotMatch(html,/Student roster|Applications/);assert.match(html,/href="\/m\/demo\/teacher\/classes"/);
});
