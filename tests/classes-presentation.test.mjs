import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
const source=await readFile(new URL('../src/components/data/supabase-public-sections.tsx',import.meta.url),'utf8');
const names=new Set(['TeacherClassesData','AdminClassesData','TeacherClassCard','StudentHomeData','TeacherHomeData']);
const ast=ts.createSourceFile('classes.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const extracted=ast.statements.filter(n=>ts.isFunctionDeclaration(n)&&names.has(n.name?.text)).map(n=>n.getText(ast)).join('\n');
const code=ts.transpileModule(extracted+'\n'+[...names].map(name=>`exports.${name}=${name};`).join('\n'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const nodes=tree=>!tree||typeof tree!=='object'?[]:Array.isArray(tree)?tree.flatMap(nodes):[tree,...nodes(tree.props?.children)];
const text=tree=>typeof tree==='string'?tree:Array.isArray(tree)?tree.map(text).join(''):tree?.props?text(tree.props.children):'';
function harness(){
 let cursor=0;const state=[],exports={};const programs=[{id:'active',title:'Current class',publication_status:'published'},{id:'archived',title:'Archived class',publication_status:'archived'}];
 const stub=()=>null;
 const globals={exports,require:name=>{if(name==='react/jsx-runtime')return jsx;throw Error(name)},useState:initial=>{const i=cursor++;if(!(i in state))state[i]=typeof initial==='function'?initial():initial;return[state[i],v=>{state[i]=typeof v==='function'?v(state[i]):v}]},useEffect(){},useRefreshOnReturn(){},usePathname:()=>'/m/assiddiq/teacher/classes',useRouter:()=>({replace(){}}),useSearchParams:()=>({get:()=>null}),
 useTeacherPrograms:()=>({programs,allPrograms:programs,roleByProgramId:{active:'director'},permissionsByProgramId:{},programCounts:{},canCreateClass:true,loading:false,currentUserId:'teacher',refetch(){}}),
 useStudentPrograms:()=>({programs:[],enrolledProgramIds:[],programTracksByProgramId:{},loading:false,enrollmentLoading:false}),
 cn:(...values)=>values.filter(Boolean).join(' '),formatAgeRange:()=> 'All ages',formatGender:()=> 'All students',isClosedClass:()=>false,toProgramStatusFields:()=>({}),getProgramStatusBadges:()=>[],publicProgramHref:(_slug,p)=>'/programs/'+p.id,attendanceHistoryHref:()=>'/attendance',encodeURIComponent,
 EditorToast:stub,TeacherWorkspaceTools:stub,TeacherOtherClassCard:stub,AdminMosqueSwitcher:stub,EmptyState:stub,HomeSectionTitle:stub,HomeUpcomingRows:stub,QuietPageLoadingState:stub,TransitionLink:stub,Link:stub,ProgramHero:stub,AudienceDetails:stub,TeacherActionLink:stub,TeacherActionButton:stub,ClassLifecycleDialog:stub,ConfirmInstructorResignModal:stub,
 ExternalLinkIcon:stub,StudentsIcon:stub,ClipboardIcon:stub,FinanceIcon:stub,InstructorManageIcon:stub,MegaphoneIcon:stub,AttendanceIcon:stub,EditClassIcon:stub,ClassSettingsIcon:stub,XIcon:stub};
 vm.runInNewContext(code,globals);
 return{render(name,props={slug:'assiddiq'}){cursor=0;return exports[name](props)}};
}
test('teacher and admin Archived controls share the Add class toolbar and toggle its contents',()=>{
 for(const name of ['TeacherClassesData','AdminClassesData']){
  const h=harness();let tree=h.render(name),items=nodes(tree);
  const tools=items.find(n=>n.props?.mode==='create');const archive=tools?.props.archiveAction;assert.equal(text(archive),'Archived classes');
  const cards=items.filter(n=>n.props?.program && n.props?.role);assert.equal(cards.length,1);assert.equal(cards[0].props.program.id,'active');
  assert.ok(items.indexOf(tools)>items.indexOf(cards[0]));assert.match(archive.props.className,/rounded-md/);
  archive.props.onClick();tree=h.render(name);items=nodes(tree);assert.equal(items.find(n=>n.props?.program&&n.props?.role).props.program.id,'archived');
 }
});
test('Class settings is an explicit action only for the existing lifecycle audience',()=>{
 const program={id:'class',title:'Al Tarteel',publication_status:'published'};
 const h=harness();let tree=h.render('TeacherClassCard',{program,mosqueSlug:'assiddiq',role:'director'});
 const settings=nodes(tree).find(n=>n.props?.label==='Class settings');assert.ok(settings);
 assert.doesNotMatch(text(tree),/Director|Instructor|Admin Control/);
 settings.props.onClick();tree=h.render('TeacherClassCard',{program,mosqueSlug:'assiddiq',role:'director'});assert.ok(nodes(tree).find(n=>n.props?.programId==='class'&&n.props?.onUpdated));
 assert.equal(nodes(harness().render('TeacherClassCard',{program,mosqueSlug:'assiddiq',role:'instructor',permissions:{can_edit_class:true}})).some(n=>n.props?.label==='Class settings'),false);
 assert.equal(nodes(harness().render('TeacherClassCard',{program:{...program,publication_status:'archived'},mosqueSlug:'assiddiq',role:'director'})).some(n=>n.props?.label==='Class settings'),false);
});
test('schedule screens no longer fetch or render an extra inbox notification box',()=>{
 for(const name of ['StudentHomeData','TeacherHomeData']){
  const tree=harness().render(name);assert.doesNotMatch(text(tree),/Your inbox|Action Required|Attention/);
 }
});
test('Reports is a class action for directors and instructors with report permissions',()=>{
 const program={id:'class',title:'Example',publication_status:'published'};
 for(const props of [{role:'director'},{role:'instructor',permissions:{can_manage_finances:true}},{role:'instructor',permissions:{can_view_applications:true}},{role:'instructor',permissions:{can_view_student_records:true}}]){
  const tree=harness().render('TeacherClassCard',{program,mosqueSlug:'assiddiq',...props});const action=nodes(tree).find(node=>node.props?.label==='Reports');assert.ok(action);assert.equal(action.props.href,'/m/assiddiq/teacher/classes/class/exports');
 }
 assert.equal(nodes(harness().render('TeacherClassCard',{program,mosqueSlug:'assiddiq',role:'instructor',permissions:{}})).some(node=>node.props?.label==='Reports'),false);
});
