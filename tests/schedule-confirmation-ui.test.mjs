import * as transitionMessage from '../src/lib/programs/transition-message.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import {sectionPolicy} from './helpers/section-transition.mjs';
const code=ts.transpileModule(await readFile(new URL('../src/components/data/schedule-change.tsx',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const nodes=t=>!t||typeof t!=='object'?[]:Array.isArray(t)?t.flatMap(nodes):[t,...nodes(t.props?.children)];
const text=t=>typeof t==='string'?t:Array.isArray(t)?t.map(text).join(''):t?.props?text(t.props.children):'';
const button=(t,label)=>nodes(t).find(n=>n.type==='button'&&text(n)===label);
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function harness({family=false,expired=false}={}){
 let cursor=0;const slots=[],effects=[],calls=[],exports={};
 const change={attendanceOnAcceptance:true,attendanceAppliedAt:null,billingStartsAt:'2099-01-01T09:00:00Z',id:'change',status:'awaiting_acceptance',programId:'class',studentId:'child',programTitle:'Weekend School',studentName:'Child',fromNames:['Saturday'],toNames:['Saturday and Sunday'],amountCents:10000,oldAmountCents:5000,paymentType:'monthly',priceChanged:true,timeZone:'UTC',transitionMonth:expired?'2026-01':'2099-01',transitionDeadlineMonth:'2099-02',effectiveAt:expired?'2026-01-01T09:00:00Z':'2099-01-01T09:00:00Z',acceptBefore:expired?'2026-01-01T00:00:00Z':'2099-01-01T00:00:00Z',contact:{email:'awsolim@gmail.com',phone:'+17806559057',phoneLabel:'780-655-9057'}};
 vm.runInNewContext(code,{exports,Date,Intl,Error,AbortSignal,crypto:{randomUUID:()=> 'new-change'},document:{body:{}},window:{dispatchEvent(){}},Event:class{},fetch:async(url,options)=>{const body=options.body?JSON.parse(options.body):null;calls.push({url,body});return{ok:true,json:async()=>body||family?{change:{...change,status:body?'scheduled':change.status},warning:null}:{preview:{enrollmentId:'enrollment',tracks:[{id:'both',name:'Saturday and Sunday'}],currentTracks:['sat'],amountCents:5000,priceEditable:true,renewalAt:'2099-01-01T09:00:00Z',timeZone:'UTC',paymentType:'monthly',snapshot:{version:1},transitionMonth:'2099-02',transitionPriceCents:10000,billingStartsAt:'2099-01-01T09:00:00Z'}}}},require:n=>{
  if(n==='react/jsx-runtime')return jsx;if(n==='react-dom')return{createPortal:t=>t};
  if(n==='react')return{useState:initial=>{const i=cursor++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;return[slots[i],v=>slots[i]=typeof v==='function'?v(slots[i]):v]},useRef:initial=>{const i=cursor++;return slots[i]??={current:initial}},useEffect:(fn,deps)=>{const i=cursor++;if(!slots[i]||deps.some((d,j)=>d!==slots[i][j])){slots[i]=deps;effects.push(fn)}}};
  if(n.endsWith('/section-transition'))return sectionPolicy;
 if(n.endsWith('/transition-message'))return transitionMessage;
  if(n.endsWith('/workspace-link'))return{default:()=>null};
  if(n.endsWith('/client-cache'))return{loadCachedSession:async()=>({access_token:'synthetic'})};
  if(n.endsWith('/query-cache'))return{invalidatePrivateSnapshots(){},invalidateQueryPrefix(){}};
  if(n.endsWith('/use-modal-behavior'))return{useModalFocusTrap(){},useHideMobileChromeWhileMounted(){}};
  if(n.endsWith('/portal-runtime'))return{supportPortalRuntime:()=>null};
  if(n.endsWith('/portal-client'))return{SUPPORT_READ_ONLY:'Read only'};
  if(n.endsWith('/workspace-navigation'))return{useWorkspaceRouter:()=>({back(){},replace(){}}),useWorkspacePathname:()=>'/m/demo/portal/schedule-changes/change'};
  if(n.endsWith('/navigation-origin'))return{previousNavigationOrigin:()=>null};
  if(n.endsWith('/help-contact-dialog'))return{HelpContactDialog:()=>null};
  throw Error(n);
 }});
 return{calls,render(){cursor=0;const t=family?exports.FamilyScheduleChange({slug:'demo',changeId:'change'}):exports.ScheduleChangeDialog({programId:'class',studentId:'child',onClose(){},onSaved(){}});effects.splice(0).forEach(e=>e());return t}};
}
async function ready(h){h.render();await flush();return h.render()}
test('admin reviews immediate attendance and an individual price without choosing an attendance delay',async()=>{
 const h=harness();let t=await ready(h);
 assert.equal(nodes(t).some(n=>n.type==='select'),false);assert.match(text(t),/immediately on confirmation/);
 nodes(t).find(n=>n.type==='input'&&n.props.inputMode==='decimal').props.onChange({target:{value:'75'}});
 t=h.render();button(t,'Review').props.onClick();t=h.render();assert.equal(h.calls.filter(c=>c.body).length,0);
 button(t,'Send for acceptance').props.onClick();await flush();const body=h.calls.find(c=>c.body).body;
 assert.equal(body.startMonth,undefined);assert.equal(body.amountCents,7500);assert.equal(body.effectiveAt,'2099-01-01T09:00:00Z');
});
test('family confirmation presents the student, schedule, price, start and direct class contacts',async()=>{
 const h=harness({family:true});let t=await ready(h);
 assert.match(text(t),/One-day attendance is ending/);assert.match(text(t),/Weekend School/);assert.match(text(t),/does not charge you now/);assert.match(text(t),/one-day-a-week attendance/i);assert.match(text(t),/Do not continue/);assert.match(text(t),/cancellation of future billing/);
 assert.ok(nodes(t).some(n=>n.type==='a'&&n.props.href.startsWith('mailto:awsolim@gmail.com')));
 assert.ok(nodes(t).some(n=>n.type==='a'&&n.props.href==='tel:+17806559057'));
 button(t,'Confirm and continue').props.onClick();await flush();assert.equal(h.calls.find(c=>c.body).body.action,'accept');
});
test('an expired January request stays expired and cannot silently become a February agreement',async()=>{
 const h=harness({family:true,expired:true}),t=await ready(h);
 assert.equal(button(t,'Confirm and continue').props.disabled,true);assert.match(text(t),/Response deadline passed/);assert.equal(h.calls.filter(c=>c.body).length,0);
});
