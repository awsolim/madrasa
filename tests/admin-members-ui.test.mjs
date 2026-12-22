import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import {isCurrentEnrollmentStatus} from '../src/lib/programs/enrollment-status.ts';
import {isClosedClass} from '../src/lib/programs/lifecycle-policy.ts';
const source=ts.createSourceFile('sections.tsx',await readFile(new URL('../src/components/data/supabase-public-sections.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const directory={};vm.runInNewContext(ts.transpileModule(await readFile(new URL('../src/lib/admin-member-directory.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:directory,Set,Map,Date,require:()=>({isCurrentEnrollmentStatus})});
const component=source.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='AdminMembersData');
const code=ts.transpileModule(component.getText(source),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const nodes=tree=>!tree||typeof tree!=='object'?[]:Array.isArray(tree)?tree.flatMap(nodes):[tree,...nodes(tree.props?.children)];
const text=tree=>typeof tree==='string'?tree:Array.isArray(tree)?tree.map(text).join(''):tree?.props?text(tree.props.children):'';
export function memberHarness(){
 let cursor=0,effects=[];const state=[],exports={};function MemberRow(){};function Empty(){};
 const snapshot={mosqueId:'mosque',memberships:[{id:'membership',profile_id:'parent',role:'parent',status:'active'}],programs:[{id:'class',title:'Al Tarteel'}],teacherAssignments:[],enrollments:[{id:'e-nasro',program_id:'class',student_profile_id:'nasro',status:'active'},{id:'e-child',program_id:'class',student_profile_id:'child',status:'active'}],enrollmentTracks:[],tracks:[],links:[{parent_profile_id:'parent',child_profile_id:'child'}],profiles:[{id:'nasro',full_name:'Nasro Mahadalle',account_type:null,created_at:'2026-01-01',updated_at:'2026-01-01'},{id:'parent',full_name:'Mahad Farah',account_type:'parent',email:'parent@example.test'},{id:'child',full_name:'Zakaria Farah',account_type:'child'}]};
 vm.runInNewContext(code,{exports,Map,Set,Date,Object,...directory,isClosedClass,AssignClassInstructorDialog:()=>null,require:()=>jsx,
  useState:initial=>{const index=cursor++;if(!(index in state))state[index]=initial;return[state[index],value=>state[index]=typeof value==='function'?value(state[index]):value]},useEffect:fn=>effects.push(fn),
  createSupabaseBrowserClient:()=>({rpc:async name=>({data:name==='get_admin_members_snapshot'?snapshot:{members:[]},error:null})}),
  friendlyErrorMessage:()=> 'Unavailable',cn:(...values)=>values.filter(Boolean).join(' '),DirectorySkeleton:()=>null,EditorToast:()=>null,MiniEmpty:Empty,AdminMemberRow:MemberRow,AdminTeacherPermissionModal:()=>null,
 });
 return{MemberRow,render(){cursor=0;effects=[];return exports.AdminMembersData({slug:'demo'})},async load(){effects.forEach(fn=>fn());effects=[];await new Promise(resolve=>setImmediate(resolve));},rows:tree=>nodes(tree).filter(node=>node.type===MemberRow).map(node=>node.props.member)};
}
test('enrolled people without membership, including Nasro, appear in All and can be searched',async()=>{
 const h=memberHarness();h.render();await h.load();let tree=h.render();
 assert.equal(h.rows(tree).length,3);assert.equal(nodes(tree).find(node=>node.type==='button'&&text(node)==='All').props['aria-pressed'],true);
 nodes(tree).find(node=>node.props?.['aria-label']==='Search members').props.onChange({target:{value:'nasro'}});tree=h.render();
 const rows=h.rows(tree);assert.equal(rows.length,1);assert.equal(rows[0].profile.full_name,'Nasro Mahadalle');assert.equal(rows[0].status,'linked');assert.equal(rows[0].profile.account_type,null);
});
test('searching a child finds the family, filters narrow results, and Clear filters restores All',async()=>{
 const h=memberHarness();h.render();await h.load();let tree=h.render();
 nodes(tree).find(node=>node.props?.['aria-label']==='Search members').props.onChange({target:{value:'zakaria'}});tree=h.render();
 assert.equal(h.rows(tree).length,2);
 nodes(tree).find(node=>node.type==='button'&&text(node)==='Parents').props.onClick();tree=h.render();assert.equal(h.rows(tree)[0].profile.full_name,'Mahad Farah');
 nodes(tree).find(node=>node.props?.['aria-label']==='Filter members by class').props.onChange({target:{value:'class'}});tree=h.render();assert.equal(h.rows(tree).length,1);
 nodes(tree).find(node=>node.type==='button'&&text(node)==='Clear filters').props.onClick();tree=h.render();assert.equal(h.rows(tree).length,3);
 assert.equal(nodes(tree).find(node=>node.props?.['aria-label']==='Search members').props.value,'');
});
