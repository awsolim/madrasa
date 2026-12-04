import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import { getProgramPrimaryCta, getApplicationButtonState, toProgramStatusFields } from '../src/lib/programs/status.ts';
const source=ts.createSourceFile('sections.tsx',await readFile(new URL('../src/components/data/supabase-public-sections.tsx',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const compile = text => ts.transpileModule(text,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const functions=['ProgramApplyData','ChildEnrollmentSelector'].map(name=>source.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name).getText(source)).join('\n');
const code=compile(functions+'\nexport { ChildEnrollmentSelector };');
const nodes=tree=>!tree||typeof tree!=='object'?[]:Array.isArray(tree)?tree.flatMap(nodes):[tree,...nodes(tree.props?.children)];
const text=tree=>typeof tree==='string'?tree:Array.isArray(tree)?tree.map(text).join(''):tree?.props?text(tree.props.children):'';
const program={id:'program',title:'Quran Class',publication_status:'published',application_status:'accepting',lifecycle_status:'active',is_ongoing:true,is_paid:false};
function harness({accountType='parent',enrolled=true,requestStatus=null,statuses={},selected=[],save=false}={}) {
 const exports={},self={id:'parent',full_name:'Example Parent'},children=[{id:'child-one',full_name:'First Child'},{id:'child-two',full_name:'Second Child'}];
 const states=[{id:'masjid',slug:'demo'},program,[],{},accountType,self,children,statuses,requestStatus,enrolled,[],'monthly',selected,false,null,false,null,{user:{id:'parent'}}];let cursor=0;const writes=[],destinations=[];
 function ChildSelector(){}function Section(){}
 vm.runInNewContext(code,{exports,Date,Object,Boolean,Set,Map,require:()=>jsx,
  useState:initial=>{const index=cursor++;if(!(index in states))states[index]=typeof initial==='function'?initial():initial;return[states[index],value=>states[index]=typeof value==='function'?value(states[index]):value];},useEffect(){},useRef:()=>({current:false}),
  useRouter:()=>({replace:value=>destinations.push(value)}),useCachedQuery:()=>({data:undefined,loading:false}),getCachedSessionSnapshot:()=>states[17],
  getApplicationButtonState,toProgramStatusFields,programOfferedPaymentTypes:()=>['monthly'],trackPriceLine:()=>null,mosqueSlugLabel:()=> 'Demo',
  isProfileEligibleForProgram:()=>({eligible:true,reason:null}),DetailSection:Section,Link:()=>null,CheckIcon:()=>null,cn:(...values)=>values.filter(Boolean).join(' '),
  validateTrackSelection:()=>({valid:true}),createSupabaseBrowserClient:()=>({from(table){
   if(!save)throw Error('A protected application was incorrectly resubmitted');
   const q={upsert(payload){writes.push({table,payload});return q;},select:async()=>({data:writes[0].payload.map(row=>({id:`request-${row.student_profile_id}`,student_profile_id:row.student_profile_id})),error:null}),update:()=>q,in:async()=>({error:null})};return q;
  }}),replaceEnrollmentRequestTracks:async()=>null,queueEnrollmentRequestSubmittedEmails(){},invalidateQuery(){},invalidateQueryPrefix(){},window:{dispatchEvent(){}},Event:class{},
 });
 return{exports,states,writes,destinations,render(){cursor=0;return exports.ProgramApplyData({slug:'demo',programId:'program'});},select(props){return exports.ChildEnrollmentSelector({program,childrenProfiles:children,statuses,selfProfileId:'parent',selectedChildIds:[],onToggle(){},...props});}};
}
const cta={fields:{publicationStatus:'published',applicationStatus:'accepting',lifecycleStatus:'active'},isSignedIn:true,isEnrolled:true,requestStatus:null,paymentDue:false,capacityFull:false,waitlistAllowed:false,applyHref:'/apply',viewEnrollmentHref:'/classes',completePaymentHref:'/payment',loginHref:'/login'};
test('an enrolled parent can open the class application for another family member',()=>{
 assert.equal(getProgramPrimaryCta({...cta,accountType:'parent'}).href,'/apply');
 assert.equal(getProgramPrimaryCta({...cta,accountType:'student'}).href,'/classes');
});
test('the actual application form keeps child selection available despite the parent own enrollment or pending application',()=>{
 for(const options of [{enrolled:true},{enrolled:false,requestStatus:'pending'},{enrolled:false,requestStatus:'waitlisted'}]){
  const h=harness(options),tree=h.render();
  assert.ok(nodes(tree).some(node=>node.type==='button'&&text(node)==='Submit Application'));
  assert.doesNotMatch(text(tree),/You're already enrolled|Your application is pending|You're on the waitlist/);
  const selector=nodes(tree).find(node=>node.props?.childrenProfiles);assert.equal(selector.props.childrenProfiles.length,3);
 }
});
test('individual students retain their own duplicate application and enrollment guards',()=>{
 const h=harness({accountType:'student'});assert.match(text(h.render()),/already enrolled/);
 const pending=harness({accountType:'student',enrolled:false,requestStatus:'pending'});assert.match(text(pending.render()),/pending review/);
});
test('existing enrolled, pending, approved and waitlisted children remain locked individually while a second child is available',()=>{
 for(const status of [{enrolled:true},{requestStatus:'pending'},{requestStatus:'approved'},{requestStatus:'waitlisted'}]){
  const h=harness({statuses:{'child-one':{enrolled:false,requestStatus:null,...status}}});const buttons=nodes(h.select()).filter(n=>n.type==='button');
  assert.equal(Boolean(buttons[0].props.disabled),true,JSON.stringify(status));assert.equal(Boolean(buttons[1].props.disabled),false);
 }
});
test('approved child applications cannot be resubmitted while waiting for checkout',async()=>{
 const h=harness({statuses:{'child-one':{enrolled:false,requestStatus:'approved'}},selected:['child-one']});
 const button=nodes(h.render()).find(node=>node.type==='button'&&text(node)==='Submit Application');
 await button.props.onClick();assert.match(h.states[14],/Select at least one eligible student/);
});
test('a parent can submit separate applications for two children despite their own legacy enrollment',async()=>{
 const h=harness({selected:['child-one','child-two'],save:true});
 await nodes(h.render()).find(node=>node.type==='button'&&text(node)==='Submit Application').props.onClick();
 assert.equal(h.writes.length,1);assert.equal(h.writes[0].payload.length,2);
 for(const row of h.writes[0].payload){assert.equal(row.parent_profile_id,'parent');assert.notEqual(row.student_profile_id,'parent');assert.equal(row.status,'pending');}
 assert.equal(h.destinations[0],'/m/demo/portal/classes?tab=applications&submitted=2');
});
test('an enrolled first child does not block a second child or produce a duplicate application',async()=>{
 const h=harness({statuses:{'child-one':{enrolled:true,requestStatus:null}},selected:['child-one','child-two'],save:true});
 await nodes(h.render()).find(node=>node.type==='button'&&text(node)==='Submit Application').props.onClick();
 assert.equal(h.writes[0].payload.length,1);assert.equal(h.writes[0].payload[0].student_profile_id,'child-two');
});
