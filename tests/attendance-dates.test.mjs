import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
const compile=source=>ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const schedule={};vm.runInNewContext(compile(await readFile(new URL('../src/lib/programs/schedule.ts',import.meta.url),'utf8')),{exports:schedule,Date,Map,Set});
const attendance={};vm.runInNewContext(compile(await readFile(new URL('../src/lib/programs/attendance.ts',import.meta.url),'utf8')),{exports:attendance,Date,Map,Set,URLSearchParams,require:name=>{if(name.endsWith('/programs/schedule'))return schedule;throw Error(name)}});
const session=(id,day,start='10:00:00',date=null)=>({id,day_of_week:day,start_time:start,end_time:'12:00:00',session_date:date});
test('past and future recurring dates work; one-off sessions do not repeat by weekday',()=>{
  const sessions=[session('sat','Saturday'),session('one-off','Saturday','14:00:00','2026-12-19')];
  assert.equal(attendance.attendanceSessionsForDate('2026-12-19',sessions).length,2);
  assert.equal(attendance.attendanceSessionsForDate('2027-01-02',sessions).length,1);
  assert.equal(attendance.attendanceSessionsForDate('2026-12-20',sessions).length,0);
  for(const date of ['2026-02-30','2026-13-01','bad','2026-1-2'])assert.equal(attendance.validAttendanceDate(date),false);
});
test('session selection deduplicates overlapping sections, preserves their links, and uses legacy schedules only when needed',()=>{
  const options=attendance.attendanceSessionsForDate('2026-12-19',[session('one','Saturday'),session('two','Saturday')]);
  assert.equal(options.length,1);assert.deepEqual(Array.from(options[0].sessionIds),['one','two']);
  const legacy=[{day:'Sunday',start:'09:00',end:'10:00'}];
  assert.equal(attendance.attendanceSessionsForDate('2026-12-20',[],[legacy]).length,1);
  assert.equal(attendance.attendanceSessionsForDate('2026-12-20',[session('sat','Saturday')],[legacy]).length,0);
});

const source=await readFile(new URL('../src/components/data/program-attendance.tsx',import.meta.url),'utf8');
function loader({allowed=true,failTable=null}={}){
  const read=[];
  const tables={mosques:[{id:'mosque',slug:'demo'}],programs:[{id:'class',mosque_id:'mosque',title:'Class',schedule:[]}],
    enrollments:[{id:'enrolled',program_id:'class',student_profile_id:'child',status:'active'}],program_tracks:[{id:'track',program_id:'class',is_active:true,schedule:[]}],
    program_sessions:[{...session('sat','Saturday'),program_id:'class'},{...session('sun','Sunday','11:00:00'),program_id:'class'}],
    enrollment_tracks:[{enrollment_id:'enrolled',program_track_id:'track'}],program_track_sessions:[{program_track_id:'track',program_session_id:'sat'}],
    program_attendance_records:[{id:'saved',program_id:'class',session_date:'2026-12-19',start_time:'10:00',student_profile_id:'child',status:'absent'}],
    profiles:[{id:'child',full_name:'Child'}],parent_child_links:[]};
  const db={rpc:async()=>({data:allowed}),from(table){let rows=[...(tables[table]??[])];const q={select(){return q},eq(key,value){read.push({table,key,value});rows=rows.filter(row=>row[key]===value);return q},in(key,values){rows=rows.filter(row=>values.includes(row[key]));return q},order(){return q},maybeSingle:async()=>({data:rows[0]??null,error:null}),then(resolve,reject){return Promise.resolve({data:rows,error:table===failTable?{message:'Could not read'}:null}).then(resolve,reject)}};return q}};
  const exports={};vm.runInNewContext(compile(`${source}\nexport {loadAttendanceSessionContext};`),{exports,Date,Map,Set,URLSearchParams,require:name=>{
    if(name.endsWith('/programs/schedule'))return schedule;
    if(name.endsWith('/programs/attendance'))return attendance;
    if(name.endsWith('/programs/enrollment-status'))return{isCurrentEnrollmentStatus:status=>status==='active'};
    if(name.endsWith('/supabase/client'))return{createSupabaseBrowserClient:()=>db};
    if(name.endsWith('/client-cache'))return{loadCachedSession:async()=>({user:{id:'teacher'}})};
    if(name.endsWith('/errors'))return{friendlyErrorMessage:(_e,fallback)=>fallback};
    return{};
  }});
  return{load:params=>exports.loadAttendanceSessionContext('demo','class',new URLSearchParams(params)),read};
}
test('loading a missed session uses its actual weekday and saved records, even with a stale day query',async()=>{
  const h=loader(),context=await h.load({date:'2026-12-19',day:'Sunday',start:'10:00',end:'12:00'});
  assert.equal(context.error,null);assert.equal(context.day,'Saturday');assert.equal(context.records[0].id,'saved');assert.equal(context.students.length,1);
  assert.ok(h.read.some(q=>q.table==='program_attendance_records'&&q.key==='session_date'&&q.value==='2026-12-19'));
});
test('date-only entry chooses a real session; dates without a session remain editable but cannot be saved',async()=>{
  const h=loader(),past=await h.load({date:'2026-12-19'}),future=await h.load({date:'2027-01-02'}),empty=await h.load({date:'2026-12-21'});
  assert.equal(past.start,'10:00');assert.equal(future.start,'10:00');assert.equal(empty.program.id,'class');assert.match(empty.error,/No session/);assert.equal(empty.start,'');
});
test('unauthorized staff or unreadable saved records fail closed',async()=>{
  assert.match((await loader({allowed:false}).load({date:'2026-12-19'})).error,/permission/);
  const failed=await loader({failTable:'program_attendance_records'}).load({date:'2026-12-19'});
  assert.match(failed.error,/Could not load saved attendance/);assert.equal(failed.program,null);
});
