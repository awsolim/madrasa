import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import {instructorDepartureLabel} from '../src/lib/programs/instructor-history.ts';
const source=await readFile(new URL('../src/components/data/supabase-public-sections.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('staff.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const names=new Set(['ProgramTeacherStaffTools','InstructorPermissionEditor','instructorPermissions']);
const extracted=ast.statements.filter(node=>(ts.isFunctionDeclaration(node)&&names.has(node.name?.text)) || (ts.isVariableStatement(node)&&node.declarationList.declarations.some(d=>d.name.getText(ast)==='defaultInstructorPermissions'))).map(node=>node.getText(ast)).join('\n');
const code=ts.transpileModule(extracted+'\nexports.Staff=ProgramTeacherStaffTools;exports.Editor=InstructorPermissionEditor;', {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const permissions={can_view_student_records:false,can_manage_enrollments:false,can_view_applications:false,can_decide_applications:false,can_edit_class:false,can_manage_finances:false,can_announce:false};
const teacher='00000000-0000-0000-0000-000000000002';
const assignment={id:'assignment',program_id:'class',teacher_profile_id:teacher,role:'instructor',profile:{id:teacher,full_name:'Omar Khafagy'},...permissions};
function nodes(tree){if(!tree || typeof tree!=='object')return[];if(Array.isArray(tree))return tree.flatMap(nodes);return[tree,...nodes(tree.props?.children)]}
function text(tree){return typeof tree==='string'?tree:Array.isArray(tree)?tree.map(text).join(''):tree?.props?text(tree.props.children):''}
const button=(tree,label)=>nodes(tree).find(node=>node.type==='button'&&text(node).trim()===label);
function harness(){
  let cursor=0;const state=[],calls=[],inserts=[],exports={};
  const snapshot={isDirector:true,assignments:[assignment],profiles:[assignment.profile],inactiveEvents:[]};
  function ConfirmStub(){};
  vm.runInNewContext(code,{exports,document:{body:{}},window:{setTimeout(){}},navigator:{clipboard:{writeText:async()=>{}}},
    require:name=>{if(name==='react/jsx-runtime')return jsx;throw Error(name)},
    useState:initial=>{const i=cursor++;if(!(i in state))state[i]=typeof initial==='function'?initial():initial;return[state[i],value=>{state[i]=typeof value==='function'?value(state[i]):value}]},
    useRef:()=>({current:null}),useModalFocusTrap(){},createPortal:element=>element,
    createSupabaseBrowserClient:()=>({from:()=>({insert:async value=>{inserts.push(value);return{error:null}}}),rpc:async()=>({data:snapshot})}),
    getCurrentAccessToken:async()=> 'fixture',fetch:async(url,options)=>{calls.push({url,options});return{ok:true}},
    generateInviteCode:()=> 'ABCDEFGH',friendlyErrorMessage:error=>error.message,cn:(...values)=>values.filter(Boolean).join(' '),instructorDepartureLabel,formatFinanceDate:value=>value,
    EditorToast:()=>null,CheckIcon:()=>null,CopyIcon:()=>null,XIcon:()=>null,MiniEmpty:()=>null,ConfirmModal:ConfirmStub,
  });
  return{calls,inserts,modal:tree=>nodes(tree).find(node=>node.type===ConfirmStub),staff(){cursor=0;return exports.Staff({program:{id:'class',title:'Al Tarteel'},initialSnapshot:snapshot})},editor(props){cursor=0;return exports.Editor(props)}};
}
test('Remove only opens a named confirmation; Cancel sends nothing; confirming sends the expected identity',async()=>{
  const h=harness();button(h.staff(),'Remove').props.onClick();
  assert.equal(h.calls.length,0);
  let modal=h.modal(h.staff());assert.equal(modal.props.title,'Remove Omar Khafagy?');
  modal.props.onCancel();assert.equal(h.modal(h.staff()),undefined);assert.equal(h.calls.length,0);
  button(h.staff(),'Remove').props.onClick();modal=h.modal(h.staff());await modal.props.onConfirm();
  assert.equal(h.calls.length,1);const body=JSON.parse(h.calls[0].options.body);
  assert.equal(body.confirmed,true);assert.equal(body.expectedTeacherId,teacher);
});
test('invitation creation starts with no extra permissions and generates only after review',async()=>{
  const h=harness();let received;
  const props={creation:true,assignment:{id:'new',...permissions},instructorName:'Al Tarteel',onSave:async value=>{received=value;return true}};
  button(h.editor(props),'New invitation').props.onClick();let tree=h.editor(props);
  const checks=nodes(tree).filter(node=>node.type==='input'&&node.props.type==='checkbox');
  assert.equal(checks.length,7);assert.ok(checks.every(node=>!node.props.checked));assert.equal(received,undefined);
  checks[3].props.onChange({target:{checked:true}});tree=h.editor(props);
  await button(tree,'Generate code').props.onClick();
  assert.equal(received.can_decide_applications,true);assert.equal(received.can_view_applications,true);assert.equal(received.can_manage_finances,false);
});
test('reviewed invitation permissions are saved on the code assignment itself',async()=>{
  const h=harness();const invitation=nodes(h.staff()).find(node=>node.props?.creation);
  assert.ok(invitation);await invitation.props.onSave({...permissions,can_view_student_records:true});
  assert.equal(h.inserts.length,1);assert.equal(h.inserts[0].invite_code,'ABCDEFGH');assert.equal(h.inserts[0].teacher_profile_id,null);
  assert.equal(h.inserts[0].can_view_student_records,true);assert.equal(h.inserts[0].can_manage_finances,false);assert.equal(h.inserts[0].can_announce,false);
});
