import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import ExcelJS from 'exceljs';
import * as config from '../src/lib/reports/program-report.ts';
import * as months from '../src/lib/finance/billing-month.ts';
async function moduleAt(path,mocks){const exports={};const code=ts.transpileModule(await readFile(new URL(path,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;new Function("exports","require",code)(exports,name=>{if(name in mocks)return mocks[name];throw Error(name);});return exports;}
const loader=await moduleAt('../src/lib/reports/load-program-report.ts',{'./program-report':config,'@/lib/finance/billing-month':months});
const workbook=await moduleAt('../src/lib/reports/workbook.ts',{'./program-report':config,exceljs:{default:ExcelJS}});
const program={id:'class',title:'Example class',mosque_id:'mosque',is_paid:true,schedule_timezone:'America/Edmonton'};
const data={
  profiles:[{id:'child',full_name:'Child',date_of_birth:'2018-06-01',age:null,gender:'male'},{id:'adult',full_name:'=SUM(A1:A5)',email:'adult@example.test',phone_number:'0012345678',date_of_birth:'1990-01-01'},{id:'parent',full_name:'Parent',email:'parent@example.test',phone_number:'+17805550123'}],
  enrollments:[{id:'en1',program_id:'class',student_profile_id:'child',status:'active',created_at:'2026-09-01T18:00:00Z',program_track_id:'new'},{id:'en2',program_id:'class',student_profile_id:'adult',status:'withdrawn',created_at:'2026-09-02T18:00:00Z'}],
  enrollment_requests:[{id:'r1',program_id:'class',student_profile_id:'child',parent_profile_id:'parent',status:'approved',requested_at:'2026-08-01T18:00:00Z',reviewed_at:'2026-08-02T18:00:00Z',admission_completed_at:'2026-09-01T18:00:00Z',program_track_id:'old'}, {id:'r2',program_id:'class',student_profile_id:'adult',status:'approved',requested_at:'2026-10-01T18:00:00Z',admission_completed_at:null}],
  program_tracks:[{id:'new',program_id:'class',name:'Current track'},{id:'old',program_id:'class',name:'Previous track'}],
  enrollment_tracks:[{enrollment_id:'en1',program_track_id:'new'}],enrollment_request_tracks:[{enrollment_request_id:'r1',program_track_id:'old'}],
  parent_child_links:[{id:'link',mosque_id:'mosque',child_profile_id:'child',parent_profile_id:'parent'}],
  program_payments:[{id:'p1',program_id:'class',student_profile_id:'child',parent_profile_id:'parent',paid_at:'2026-11-01T18:00:00Z',amount_cents:10000,currency:'cad',receipt_url:'https://pay.stripe.com/receipt'},{id:'p2',program_id:'class',student_profile_id:'child',paid_at:'2026-11-03T18:00:00Z',amount_cents:-2000,currency:'cad'},{id:'p3',program_id:'class',student_profile_id:'adult',paid_at:'2026-10-03T18:00:00Z',amount_cents:5000,currency:'usd'}],
  program_payment_terms:[{id:'t1',program_id:'class',enrollment_id:'en1',student_profile_id:'child',status:'active',payment_type:'monthly',amount_cents:10000,currency:'cad',created_at:'2026-09-01'}],
  program_subscriptions:[{id:'sub1',program_id:'class',student_profile_id:'child',status:'active',amount_cents:10000,currency:'cad',payment_type:'monthly',updated_at:'2026-11-01',current_period_end:'2026-12-01T18:00:00Z'}],
};
function db(failTable){return{from(table){let rows=[...(data[table]??[])],range;const q={select(){return q},eq(key,value){rows=rows.filter(row=>row[key]===value);return q},in(key,values){rows=rows.filter(row=>values.includes(row[key]));return q},gte(key,value){rows=rows.filter(row=>row[key]>=value);return q},lt(key,value){rows=rows.filter(row=>row[key]<value);return q},order(key,{ascending=true}={}){if(key==='id'&&['enrollment_tracks','enrollment_request_tracks'].includes(table))throw Error('No id on join table');rows.sort((a,b)=>String(a[key]??'').localeCompare(String(b[key]??''))*(ascending?1:-1));return q},range(a,b){range=[a,b];return q},then(resolve){return Promise.resolve({data:failTable===table?null:range?rows.slice(range[0],range[1]+1):rows,error:failTable===table?{message:'Unavailable'}:null}).then(resolve)}};return q}};}
const filters={scope:'active',stage:'all',month:null};
test('roster calculates age from birth dates, keeps family contacts and prioritizes enrollment tracks',async()=>{
 const report=await loader.loadProgramReport(db(),program,'students',filters);assert.equal(report.rows.length,1);const row=report.rows[0];assert.equal(row.parent,'Parent');assert.equal(row.phone,'+17805550123');assert.equal(row.tracks,'Current track');assert.equal(typeof row.age,'number');assert.ok(row.age>0);
 assert.equal(config.reportAge('2018-06-01',null,'2026-05-31'),7);assert.equal(config.reportAge('2018-06-01',null,'2026-06-01'),8);
 const all=await loader.loadProgramReport(db(),program,'students',{...filters,scope:'all'});assert.equal(all.rows.length,2);assert.equal(all.rows.find(row=>row.student.startsWith('=')).phone,'0012345678');
});
test('applications distinguish accepted but unfinished enrollment from completed enrollment',async()=>{
 const report=await loader.loadProgramReport(db(),program,'applications',{...filters,stage:'awaiting'});assert.equal(report.rows.length,1);assert.equal(report.rows[0].status,'Awaiting enrollment');
 const completed=await loader.loadProgramReport(db(),program,'applications',{...filters,stage:'enrolled'});assert.equal(completed.rows.length,1);assert.equal(completed.rows[0].status,'Enrolled');
});
test('payment report filters by local calendar month and preserves signed numeric amounts and currencies',async()=>{
 const report=await loader.loadProgramReport(db(),program,'payment_history',{...filters,month:'2026-11'});assert.equal(report.rows.length,2);assert.equal(report.rows.reduce((sum,row)=>sum+row.amount,0),80);assert.ok(report.rows.some(row=>row.type==='Refund'));assert.ok(report.rows.every(row=>row.currency==='CAD'));
 const plans=await loader.loadProgramReport(db(),program,'finance_summary',filters);assert.equal(plans.rows[0].amount,100);assert.equal(plans.rows[0].status,'active');assert.match(plans.note,/Use Billing/);
});
test('query errors never create empty successful reports, and pagination reads beyond the first response',async()=>{
 await assert.rejects(loader.loadProgramReport(db('profiles'),program,'students',filters),/Could not load/);
 await assert.rejects(loader.loadProgramReport(db('program_payments'),program,'payment_history',filters),/Could not load/);
 const source=Array.from({length:1001},(_,id)=>({id})),calls=[];const result=await loader.readReportPages(async(a,b)=>{calls.push([a,b]);return{data:source.slice(a,b+1),error:null}},'fixture');assert.equal(result.length,1001);assert.equal(calls.length,3);
});
test('saved workbook contains useful typed cells, scoped metadata, frozen filters and per-currency totals',async()=>{
 const report=await loader.loadProgramReport(db(),program,'payment_history',filters);const bytes=await workbook.buildReportWorkbook(report,program.title,new Date('2026-12-03T18:00:00Z'));const saved=new ExcelJS.Workbook();await saved.xlsx.load(bytes);const sheet=saved.worksheets[0];
 assert.equal(saved.creator,'Madrasa');assert.match(sheet.getCell('A3').value,/3 records/);assert.match(sheet.getCell('A4').value,/America\/Edmonton/);assert.equal(sheet.views[0].ySplit,6);assert.ok(sheet.autoFilter);assert.ok(sheet.getCell('A7').value instanceof Date);assert.equal(typeof sheet.getCell('E7').value,'number');
 const values=sheet.getColumn(1).values;assert.ok(values.includes('Net total (CAD)'));assert.ok(values.includes('Net total (USD)'));
 for(const [currency,total] of [['CAD',80],['USD',50]]){const row=values.indexOf(`Net total (${currency})`);assert.match(sheet.getCell(row,5).formula,/SUMIF/);assert.equal(sheet.getCell(row,5).result,total);}
 assert.equal(sheet.getCell('G7').value.text,'View receipt');assert.equal(sheet.columnCount,7,'empty tax metadata column omitted');
 const roster=await loader.loadProgramReport(db(),program,'students',{...filters,scope:'all'});const book=new ExcelJS.Workbook();await book.xlsx.load(await workbook.buildReportWorkbook(roster,program.title));const first=book.worksheets[0].getRow(7);assert.equal(first.getCell(1).value,'=SUM(A1:A5)');assert.equal(first.getCell(1).type,ExcelJS.ValueType.String);assert.equal(first.getCell(8).value,'0012345678');
});
test('empty workbook explains its absence and navigation returns to the source without open redirects',async()=>{
 const report=await loader.loadProgramReport(db(),program,'payment_history',{...filters,month:'2026-01'});const book=new ExcelJS.Workbook();await book.xlsx.load(await workbook.buildReportWorkbook(report,program.title));assert.match(book.worksheets[0].getCell('A7').value,/No recorded payments/);
 assert.equal(config.reportBackTarget('demo','class','teacher','finances').href,'/m/demo/teacher/classes/class/finances?view=overview');
 assert.equal(config.reportBackTarget('demo','class','admin','https://evil.test').href,'/m/demo/admin/programs');
 assert.equal(config.programReports.length,4);assert.equal(config.programReports.some(report=>report.id==='finance_exceptions'),false);
});
