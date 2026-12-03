import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
const code=ts.transpileModule(await readFile(new URL('../src/components/data/cycle-adjustment-dialog.tsx',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const choice={key:'invoice:one',target:'invoice',month:'2026-12',amountCents:10000,currency:'cad',fingerprint:'verified'};
const nodes=tree=>!tree||typeof tree!=='object'?[]:Array.isArray(tree)?tree.flatMap(nodes):[tree,...nodes(tree.props?.children)];
const text=tree=>typeof tree==='string'?tree:Array.isArray(tree)?tree.map(text).join(''):tree?.props?text(tree.props.children):'';
const button=(tree,label)=>nodes(tree).find(n=>n.type==='button'&&text(n)===label);
function harness(target='invoice'){
  let cursor=0;const state=[{choices:[{...choice,target}],previous:[],warnings:[]},choice.key,'waiver','Approved exception','2026-12-02',false,false,null,false],calls=[];
  const exports={};vm.runInNewContext(code,{exports,document:{body:{}},Intl,Date,fetch:async(_url,options)=>{calls.push(JSON.parse(options.body));return{ok:true,json:async()=>({status:'applied'})};},require:name=>{
    if(name==='react')return{useEffect(){},useRef:()=>({current:null}),useState:()=>{const i=cursor++;return[state[i],value=>state[i]=typeof value==='function'?value(state[i]):value]}};
    if(name==='react/jsx-runtime')return jsx;if(name==='react-dom')return{createPortal:element=>element};
    if(name.endsWith('/use-modal-behavior'))return{useModalFocusTrap(){},useHideMobileChromeWhileMounted(){}};
    if(name.endsWith('/client-cache'))return{loadCachedSession:async()=>({access_token:'fixture'})};
    if(name.endsWith('/query-cache'))return{invalidatePrivateSnapshots(){},invalidateQueryPrefix(){}};throw Error(name);
  }});
  return{calls,render(){cursor=0;return exports.CycleAdjustmentDialog({programId:'class',studentId:'student',studentName:'Example Student',timeZone:'America/Edmonton',onClose(){},onSaved(){}})}};
}
test('review shows the exact month and amount before a separate confirmation can send a mutation',async()=>{
  const h=harness();let tree=h.render();assert.match(text(tree),/December 2026/);assert.equal(h.calls.length,0);
  button(tree,'Review change').props.onClick();tree=h.render();assert.match(text(tree),/Waive \$100\.00/);assert.match(text(tree),/Future payments continue normally/);assert.equal(h.calls.length,0);
  button(tree,'Confirm change').props.onClick();await new Promise(resolve=>setImmediate(resolve));assert.equal(h.calls.length,1);assert.equal(h.calls[0].confirmed,true);assert.equal(h.calls[0].fingerprint,'verified');assert.match(text(h.render()),/Change saved/);
});
test('an opening waiver preserves the enrollment requirement and offers no external-payment option',()=>{
  const h=harness('opening');const tree=h.render();assert.doesNotMatch(text(tree),/Record e-transfer/);button(tree,'Review change').props.onClick();assert.match(text(h.render()),/family must complete Checkout and save a payment method/);
});
test('the adjustment portal sits above the student drawer instead of opening behind it',async()=>{
 const tree=harness().render();const overlay=nodes(tree).find(node=>node.props?.className?.includes('fixed inset-0'));
 const drawerSource=await readFile(new URL('../src/components/data/student-record-file.tsx',import.meta.url),'utf8');
 const drawerZ=Number(drawerSource.match(/fixed inset-0 z-\[(\d+)\] flex justify-end/)[1]);
 const adjustmentZ=Number(overlay.props.className.match(/z-\[(\d+)\]/)[1]);
 assert.ok(adjustmentZ>=drawerZ);assert.equal(nodes(tree).find(node=>node.props?.role==='dialog').props.tabIndex,-1);
});
