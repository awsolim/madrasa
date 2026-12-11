import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import {billingMonthOptions} from '../src/lib/finance/billing-month.ts';
const source=await readFile(new URL('../src/components/data/month-tuition-dialog.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('month.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const body=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='MonthTuitionDialog').getText(ast);
const code=ts.transpileModule(body,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
function nodes(tree){if(!tree||typeof tree!=='object')return[];if(Array.isArray(tree))return tree.flatMap(nodes);return[tree,...nodes(tree.props?.children)]}
function text(tree){return typeof tree==='string'?tree:Array.isArray(tree)?tree.map(text).join(''):tree?.props?text(tree.props.children):''}
const button=(tree,label)=>nodes(tree).find(n=>n.type==='button'&&text(n).trim()===label);
async function harness(extra={}){
 let cursor=0;const states=[],effects=new Set(),calls=[],exports={};
 const preview={source:'subscription',month:'2026-12',firstMonth:'2026-11',currentMonth:'2026-12',tuitionCents:2000,paidCents:2000,monthlyCents:10000,studentName:'Zakaria',programTitle:'Al Tarteel',fingerprint:'preview',needsExactAgreement:false,...extra};
 vm.runInNewContext(code,{exports,Intl,Date,Number,Error,document:{body:{}},window:{setTimeout:fn=>{fn();return 0},clearTimeout(){}},
  require:name=>{if(name==='react/jsx-runtime')return jsx;throw Error(name)},
  useState(initial){const i=cursor++;if(!(i in states))states[i]=typeof initial==='function'?initial():initial;return[states[i],value=>{states[i]=typeof value==='function'?value(states[i]):value}]},
  useRef(initial){const i=cursor++;if(!(i in states))states[i]={current:initial};return states[i]},useCallback:fn=>fn,
  useEffect(fn){const i=cursor++;if(!effects.has(i)){effects.add(i);fn()}},useModalFocusTrap(){},useHideMobileChromeWhileMounted(){},
  createPortal:tree=>tree,billingMonthOptions,CycleAdjustmentDialog:()=>null,invalidatePrivateSnapshots(){},invalidateQueryPrefix(){},
  call:async(_program,payload)=>{calls.push(payload);return payload.action==='preview'?preview:{status:payload.action==='cancel'?'cancelled':'applied'}},
 });
 const h={calls,render(){cursor=0;return exports.MonthTuitionDialog({programId:'class',studentId:'student',studentName:'Zakaria',timeZone:'UTC',onClose(){},onSaved(){}})},amount(value){nodes(this.render()).find(n=>n.props?.['aria-label']==='Revised monthly tuition').props.onChange({target:{value}})}};
 h.render();await new Promise(setImmediate);return h;
}
test('a tuition increase displays paid money and remaining balance, and requires review before submission',async()=>{
 const h=await harness();h.amount('100');assert.match(text(h.render()),/Already paid\$20.00/);assert.match(text(h.render()),/Remaining to pay\$80.00/);
 button(h.render(),'Review change').props.onClick();assert.equal(h.calls.filter(c=>c.action==='confirm').length,0);assert.match(text(h.render()),/never charged automatically/);
 await button(h.render(),'Confirm change').props.onClick();const sent=h.calls.find(c=>c.action==='confirm');assert.equal(sent.amountCents,10000);assert.equal(sent.confirmed,true);assert.equal(sent.fingerprint,'preview');
});
test('the teacher cannot submit a silent refund or a too-small additional online charge',async()=>{
 const h=await harness();h.amount('10');assert.match(text(h.render()),/Refund a payment/);assert.equal(button(h.render(),'Review change').props.disabled,true);
 h.amount('20.25');assert.equal(button(h.render(),'Review change').props.disabled,true);assert.match(text(h.render()),/at least \$0.50/);
});
test('cancelling an interrupted change requires its own explicit confirmation',async()=>{
 const h=await harness({pendingOperationId:'operation'});button(h.render(),'Cancel unfinished change').props.onClick();assert.equal(h.calls.some(c=>c.action==='cancel'),false);assert.match(text(h.render()),/Completed credits will remain recorded/);
 await button(h.render(),'Confirm cancellation').props.onClick();const sent=h.calls.find(c=>c.action==='cancel');assert.equal(sent.confirmed,true);assert.equal(sent.operationId,'operation');
});
