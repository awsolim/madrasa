import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import vm from 'node:vm';import ts from 'typescript';import * as React from 'react';import * as jsx from 'react/jsx-runtime';import {renderToStaticMarkup} from 'react-dom/server';
import * as status from '../src/lib/programs/enrollment-status.ts';
const code=ts.transpileModule(await readFile(new URL('../src/components/data/student-record-file.tsx',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
function render({payments=false,owed=false,loaded=true,former=false,tab='actions',child=false}={}){
 let n=0;const exports={};const standing={check:{group:owed?'attention':'current',bills:owed?[{id:'invoice'}]:[]},subscription:{id:'sub',status:'active',cancelAtPeriodEnd:false,paused:false}};
 vm.runInNewContext(code,{exports,document:{body:{}},Date,Intl,require:name=>{
  if(name==='react')return{...React,useEffect(){},useState:initial=>{const index=n++;return React.useState(index===0?tab:index===12?payments:index===14?standing:index===15?loaded:initial)}};
  if(name==='react/jsx-runtime')return jsx;if(name==='react-dom')return{createPortal:node=>node};
  if(name.endsWith('/enrollment-status'))return status;if(name.endsWith('/workspace-navigation'))return{useWorkspacePathname:()=>'/m/demo/teacher/classes/class/finances'};
  if(name.endsWith('/utils'))return{cn:(...v)=>v.filter(Boolean).join(' ')};
  return new Proxy({},{get:()=>()=>null});
 }});
 return renderToStaticMarkup(React.createElement(exports.FinanceDetailsDrawer,{row:{enrollment:{id:'enrollment',student_profile_id:'student',status:former?'withdrawn':'active'},subscription:{stripe_subscription_id:'sub',status:'active'},student:{full_name:'Student',account_type:child?'child':'student'},parent:child?{full_name:'Parent',phone_number:'123',email:'parent@example.test'}:null},program:{id:'class',title:'Quran',publication_status:'published',lifecycle_status:'active'},canViewFinances:true,canManageEnrollments:true,onClose(){},onAction(){}}));
}
test('main actions offer a single payment entry and combined end-enrollment, with reminder only for verified debt',()=>{
 for(const options of [{},{loaded:false},{owed:true}]){const html=render(options);assert.match(html,/>Manage payments</);assert.match(html,/>End enrollment</);assert.doesNotMatch(html,/>End subscription<|>Remove from class<|>Adjust month<|>Refund a payment</);assert.equal(html.includes('>Send payment reminder<'),Boolean(options.owed))}
});
test('payment management retains distinct month, future-plan and refund controls; former students cannot be enrolled by a future plan change',()=>{
 const html=render({payments:true});assert.match(html,/>Adjust month</);assert.match(html,/>Change payment plan</);assert.match(html,/>Refund a payment</);assert.match(html,/All actions/);
 const former=render({payments:true,former:true});assert.doesNotMatch(former,/>Change payment plan</);
});
test('Info clearly separates child, parent and enrollment information, while adult students have no empty parent section',()=>{
 const child=render({tab:'overview',child:true});for(const text of ['Student information','Child student','Parent information','Enrollment information'])assert.ok(child.includes(text));
 const adult=render({tab:'overview'});assert.match(adult,/Adult student/);assert.doesNotMatch(adult,/Parent information/);
});
