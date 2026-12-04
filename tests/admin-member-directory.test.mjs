import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import {isCurrentEnrollmentStatus} from '../src/lib/programs/enrollment-status.ts';
const exports={};vm.runInNewContext(ts.transpileModule(await readFile(new URL('../src/lib/admin-member-directory.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports,Set,Map,Date,require:()=>({isCurrentEnrollmentStatus})});
const {filterAdminMembers}=exports;
const program={id:'class',title:'Al Tarteel Quran Program'};
const child={id:'child',full_name:'Zakaria Farah',account_type:'child'};
const parent={id:'parent',full_name:'Mahad Farah',email:'mahad@example.test',phone_number:'+1 (780) 555-1212',account_type:'parent'};
const members=[{profile_id:'nasro',role:'student',profile:{id:'nasro',full_name:'Nasro Mahadalle',account_type:null},enrollmentContexts:[{enrollment:{status:'active'},program}]},{profile_id:'parent',role:'parent',profile:parent,childProfiles:[child]},{profile_id:'child',role:'student',profile:child,parentProfile:parent,enrollmentContexts:[{enrollment:{status:'active'},program}]},{profile_id:'teacher',role:'teacher',profile:{id:'teacher',full_name:'Sheikh Mohamed',account_type:'teacher'},teacherClassContexts:[{program}]}];
function search(options={}){return filterAdminMembers(members,{role:'all',search:'',classId:'all',activity:'all',activityById:{},...options});}
test('All searches across roles by partial name, email, formatted phone and family name',()=>{
 assert.equal(search({search:'nasro'})[0].profile_id,'nasro');
 for(const query of ['mahad@example.test','7805551212','Mahad Farah','zakaria']){
  const ids=Array.from(search({search:query}),member=>member.profile_id);assert.ok(ids.includes('parent'),query);assert.ok(ids.includes('child'),query);
 }
 assert.equal(search({search:'SHEIKH moh'})[0].profile_id,'teacher');
});
test('class filter includes the parent of an enrolled child and assigned staff',()=>{
 assert.deepEqual(Array.from(search({classId:'class'}),row=>row.profile_id).sort(),['child','nasro','parent','teacher']);
 assert.equal(search({classId:'missing'}).length,0);
 assert.equal(search({classId:'class',role:'parent'})[0].profile_id,'parent');
});
test('search and type filters combine without treating a missing activity record as exclusion',()=>{
 assert.equal(search({role:'student',search:'Nasro'}).length,1);
 assert.equal(search({role:'parent',search:'Nasro'}).length,0);
 assert.equal(search({search:'Nasro',activity:'accounts'}).length,0);
 assert.equal(search({search:'Nasro',activity:'accounts',activityById:{nasro:{hasAccount:true,lastActiveAt:null}}}).length,1);
});
test('All lists a person once while role-specific views retain their role actions',()=>{
 const multi=[...members,{...members[1],role:'teacher',teacherClassContexts:[{program}]}];
 const options={role:'all',search:'',classId:'all',activity:'all',activityById:{}};
 assert.equal(filterAdminMembers(multi,options).filter(row=>row.profile_id==='parent').length,1);
 assert.equal(filterAdminMembers(multi,{...options,role:'teacher'}).find(row=>row.profile_id==='parent').role,'teacher');
});
test('names are sorted alphabetically and accents do not prevent a search match',()=>{
 const rows=filterAdminMembers([...members,{profile_id:'accent',role:'student',profile:{id:'accent',full_name:'Ámina Soliman'}}],{role:'all',search:'amina',classId:'all',activity:'all',activityById:{}});
 assert.equal(rows[0].profile_id,'accent');
 assert.equal(search()[0].profile_id,'parent');
});
