import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';

const source=await readFile(new URL('../src/components/data/invite-back-dialog.tsx',import.meta.url),'utf8');
const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const nodes=t=>!t||typeof t!=='object'?[]:Array.isArray(t)?t.flatMap(nodes):[t,...nodes(t.props?.children)];
const text=t=>typeof t==='string'?t:typeof t==='number'?String(t):Array.isArray(t)?t.map(text).join(''):t?.props?text(t.props.children):'';
const button=(t,label)=>nodes(t).find(n=>n.type==='button'&&text(n)===label);
const input=(t,label)=>nodes(t).find(n=>n.type==='label'&&text(n).startsWith(label))?.props.children;
const control=(t,label)=>nodes(input(t,label)).find(n=>n.type==='input');
const flush=()=>new Promise(resolve=>setImmediate(resolve));

function harness({overlap=false,pending=false}={}){
 let cursor=0,checks=0;const slots=[],effects=[],calls=[],exports={};
 const MonthTuitionDialog=()=>null;
 vm.runInNewContext(code,{exports,Date,Intl,Error,AbortSignal,crypto:{randomUUID:()=> 'new-invitation'},document:{body:{}},fetch:async(_url,options)=>{
  const body=JSON.parse(options.body);calls.push(body);
  if(body.action==='preview'){
   if(pending&&checks++===0)return{ok:false,json:async()=>({code:'pending_tuition_change',month:'2026-12',error:'Finish or cancel the December 2026 tuition change.'})};
   return{ok:true,json:async()=>({fingerprint:'fresh',studentName:'Fadwa',month:'2026-12',timeZone:'UTC',monthlyCents:10000,isPaid:true,supportedMonthly:true,tracks:[{id:'both',name:'Both days'}],balanceCents:overlap?10000:0,coverage:overlap?[{id:'old',status:'open',paidCents:0,refundedCents:0,start:'2026-12-01',end:'2027-01-01'}]:[]})};
  }
  return{ok:true,json:async()=>({registrationUrl:'https://app/registration/new',notificationWarning:null})};
 },require:name=>{
  if(name==='react/jsx-runtime')return jsx;
  if(name==='react-dom')return{createPortal:t=>t};
  if(name==='react')return{
   useState:initial=>{const i=cursor++;if(!(i in slots))slots[i]=initial;return[slots[i],v=>{slots[i]=typeof v==='function'?v(slots[i]):v}]},
   useRef:initial=>{const i=cursor++;return slots[i]??=( {current:initial})},
   useEffect:(effect,deps)=>{const i=cursor++;if(!slots[i]||deps.some((d,j)=>d!==slots[i][j])){slots[i]=deps;effects.push(effect)}},
  };
  if(name.endsWith('/client-cache'))return{loadCachedSession:async()=>({access_token:'synthetic'})};
  if(name.endsWith('/use-modal-behavior'))return{useHideMobileChromeWhileMounted(){},useModalFocusTrap(){}};
  if(name.endsWith('/query-cache'))return{invalidatePrivateSnapshots(){},invalidateQueryPrefix(){}};
  if(name.endsWith('/payment-reminder'))return{paymentPeriod:()=> 'December 2026'};
  if(name.endsWith('/month-tuition-dialog'))return{MonthTuitionDialog};
  throw Error(name);
 }});
 return{calls,MonthTuitionDialog,render(){cursor=0;const t=exports.InviteBackDialog({programId:'class',studentId:'fadwa',onClose(){},onSent(){}});effects.splice(0).forEach(e=>e());return t}};
}
async function ready(h){h.render();await flush();return h.render()}
async function send(h){let t=h.render();button(t,'Review').props.onClick();t=h.render();button(t,'Send invitation').props.onClick();await flush();return h.calls.find(c=>c.action==='confirm')}

test('return-month tuition follows the new monthly price unless explicitly overridden',async()=>{
 const h=harness();let t=await ready(h);
 control(t,'Monthly tuition ($)').props.onChange({target:{value:'200'}});t=h.render();
 assert.match(text(t),/\$200\.00/);
 assert.equal((await send(h)).firstMonthCents,20000);
 const custom=harness();t=await ready(custom);
 control(t,'Different amount for').props.onChange({target:{checked:true}});t=custom.render();
 control(t,'December 2026 tuition ($)').props.onChange({target:{value:'0'}});
 const sent=await send(custom);assert.equal(sent.monthlyCents,10000);assert.equal(sent.firstMonthCents,0);
});

test('existing return-month coverage requires review and prevents a duplicate initial bill',async()=>{
 const h=harness({overlap:true});let t=await ready(h);
 assert.equal(control(t,'Different amount for'),undefined);assert.equal(button(t,'Review').props.disabled,true);
 control(t,'Monthly tuition ($)').props.onChange({target:{value:'200'}});
 control(t,'I reviewed the existing coverage.').props.onChange({target:{checked:true}});
 const sent=await send(h);assert.equal(sent.firstMonthCents,0);assert.equal(sent.monthlyCents,20000);assert.equal(sent.coverageReviewed,true);
});

test('cancelling an unfinished change reloads the invitation without sending or applying old terms',async()=>{
 const h=harness({pending:true});let t=await ready(h);
 button(t,'Review unfinished tuition change').props.onClick();t=h.render();
 assert.equal(t.type,h.MonthTuitionDialog);t.props.onSaved();t.props.onCancelled();
 h.render();await flush();t=h.render();
 assert.match(text(t),/Unfinished change cancelled/);assert.match(text(t),/Monthly tuition/);
 assert.deepEqual(h.calls.map(c=>c.action),['preview','preview']);
 assert.equal(button(t,'Review').props.disabled,false);
});
