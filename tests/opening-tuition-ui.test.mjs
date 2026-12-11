import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import {opening,compile} from './helpers/opening-tuition.mjs';
import {billingMonth} from '../src/lib/finance/billing-month.ts';
const source=await readFile(new URL('../src/components/data/application-review.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('review.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const extracted=ast.statements.filter(n=>ts.isFunctionDeclaration(n)&&['ApplicationDecisionModal','requestEffectivePriceCents'].includes(n.name?.text)).map(n=>n.getText(ast)).join('\n');
const code=ts.transpileModule(extracted,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
function nodes(tree){if(!tree||typeof tree!=='object')return[];if(Array.isArray(tree))return tree.flatMap(nodes);return[tree,...nodes(tree.props?.children)]}
function text(tree){return typeof tree==='string'?tree:Array.isArray(tree)?tree.map(text).join(''):tree?.props?text(tree.props.children):''}
const button=(tree,label)=>nodes(tree).find(n=>n.type==='button'&&text(n).trim()===label);
function fixture(){
 let cursor=0;const state=[],submitted=[],exports={};
 vm.runInNewContext(code,{exports,Date,Error,document:{body:{}},require:name=>{if(name==='react/jsx-runtime')return jsx;throw Error(name)},
 useState:initial=>{const i=cursor++;if(!(i in state))state[i]=typeof initial==='function'?initial():initial;return[state[i],value=>{state[i]=value}]},
 useRef:()=>({current:null}),useModalFocusTrap(){},createPortal:tree=>tree,cn:(...items)=>items.filter(Boolean).join(' '),billingMonth,...opening,
 programPaymentOptions:()=>[{type:'monthly'}],paymentTypeLabel:()=> 'Monthly',annualDealText:()=>'',ConfirmModal:()=>null,
 });
 const target={action:'approved',request:{id:'request',payment_type:'monthly',student:{full_name:'Student'},program:{title:'Class',is_paid:true,is_ongoing:true,price_monthly_cents:10000,monthly_billing_anchor:'first_of_month',schedule_timezone:'UTC'}}};
 return{submitted,render(){cursor=0;return exports.ApplicationDecisionModal({target,onClose(){},onSubmit:value=>submitted.push(structuredClone(value))})},change(label,value){const field=nodes(this.render()).find(n=>n.props?.['aria-label']===label);assert.ok(field,label);field.props.onChange({target:{value}})}};
}
test('approval defaults to an explicit full first month beside the recurring monthly price',()=>{
 const h=fixture();assert.equal(nodes(h.render()).filter(n=>n.props?.['aria-label']==='First month owed').length,1);
 assert.equal(nodes(h.render()).find(n=>n.props?.['aria-label']==='Opening month tuition').props.value,'100');
 button(h.render(),'Confirm').props.onClick();assert.equal(h.submitted[0].openingTuition.amountCents,10000);assert.equal(h.submitted[0].priceMonthlyCents,10000);
});
test('teacher sets a separate first-month amount without changing the recurring price',()=>{
 const h=fixture();
 h.change('First month owed',billingMonth(new Date(),'UTC'));h.change('Opening month tuition','75');
 button(h.render(),'Confirm').props.onClick();assert.equal(h.submitted[0].openingTuition.amountCents,7500);assert.equal(h.submitted[0].priceMonthlyCents,10000);
});
test('a $0 first month waives that month while retaining the recurring subscription',()=>{
 const h=fixture();h.change('Opening month tuition','0');
 button(h.render(),'Confirm').props.onClick();assert.equal(h.submitted[0].openingTuition.settlement,'waiver');assert.equal(h.submitted[0].paymentBypassed,false);assert.equal(h.submitted[0].priceMonthlyCents,10000);
});

const routeCode=compile(await readFile(new URL('../src/app/api/programs/[programId]/applications/[requestId]/payment-terms/route.ts',import.meta.url),'utf8'));
test('opening tuition readback requires staff access and never returns Stripe or other family fields',async()=>{
 for(const allowed of [false,true]) {
  const exports={},reads=[];
  const db={auth:{getUser:async()=>({data:{user:{id:'staff'}},error:null})},from:table=>({select(value){reads.push(value);return this},eq(){return this},async maybeSingle(){return{data:table==='enrollment_requests'?{payment_terms_id:'terms'}:{opening_tuition:{month:'2026-12',amountCents:10000,settlement:'due'}},error:null}}})};
  vm.runInNewContext(routeCode,{exports,Response,Error,require:name=>name.endsWith('/programs/auth')?{requireProgramApplicationDecisionAccess:async()=>allowed?{ok:true}:{ok:false,error:'Denied',status:403}}:{createSupabaseServiceClient:()=>db}});
  const response=await exports.GET(new Request('https://demo.madrasa.ca/api/programs/program/applications/request/payment-terms',{headers:{authorization:'Bearer synthetic'}}),{params:Promise.resolve({programId:'program',requestId:'request'})});
  assert.equal(response.status,allowed?200:403);if(!allowed)assert.equal(reads.length,0);else{assert.deepEqual(Object.keys(await response.json()),['openingTuition']);assert.ok(reads.every(s=>!s.includes('stripe')));assert.equal(response.headers.get('cache-control'),'private, no-store')}
 }
});
