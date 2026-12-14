import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import vm from 'node:vm';import ts from 'typescript';import * as React from 'react';import * as jsx from 'react/jsx-runtime';import {renderToStaticMarkup} from 'react-dom/server';
import * as model from '../src/lib/finance/payment-history.ts';import * as periods from '../src/lib/finance/payment-reminder.ts';
const code=ts.transpileModule(await readFile(new URL('../src/components/data/student-payment-history.tsx',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
export function renderPaymentHistory({paid=false,processing=false}={}){
 const bill={id:'invoice',number:'CLASS-002',status:paid?'paid':'open',currency:'cad',totalCents:6277,paidCents:paid?6277:0,remainingCents:paid?0:6277,createdAt:'2026-12-13T03:59:32Z',dueAt:'2026-12-13T05:00:17Z',paidAt:paid?'2026-12-15T17:00:00Z':null,periods:[{start:'2026-12-13T03:58:31Z',end:'2027-01-01T15:00:00Z'}],coverageVerified:true,settlement:null,refundedCents:0,nextRetryAt:paid?null:'2026-12-18T17:00:20Z',lastReminderAt:'2026-12-13T18:00:00Z'};
 const detail={bill,reason:'Bank reported insufficient funds.',instruction:model.paymentResolution(bill,'Bank reported insufficient funds.',processing),processing,attempts:[{id:'failed',at:'2026-12-13T05:00:19Z',status:'failed',reason:'Bank reported insufficient funds.'}],attemptsComplete:true};
 const history={bills:[bill],complete:true,focusInvoiceId:bill.id};let n=0;const exports={};
 vm.runInNewContext(code,{exports,Intl,Date,require:name=>{if(name==='react')return{...React,useEffect(){},useState:initial=>{const i=n++;return React.useState(i===0?history:i===4?detail:initial)}};if(name==='react/jsx-runtime')return jsx;if(name.endsWith('/payment-history'))return model;if(name.endsWith('/payment-reminder'))return periods;if(name==='./durable-receipt-link')return{DurableReceiptLink:()=>React.createElement('a',{href:'#receipt'},'Receipt')};return{};}});
 return renderToStaticMarkup(React.createElement(exports.StudentPaymentHistory,{programId:'class',studentId:'child',timeZone:'America/Edmonton',receipts:[{id:'receipt',stripeInvoiceId:'invoice',amountCents:6277}],version:0,onRemind(){}}));
}
test('an expanded failed bill shows coverage, failure time, reason, next action and a bill-specific reminder',()=>{
 const html=renderPaymentHistory();assert.match(html,/Dec 12, 2026/);assert.match(html,/Jan 1, 2027/);assert.ok(html.includes(new Date('2026-12-13T05:00:19Z').toLocaleString('en-CA',{timeZone:'America/Edmonton',month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'})));assert.match(html,/Bank reported insufficient funds/);assert.match(html,/add funds or use another payment method/);assert.match(html,/Send payment reminder/);assert.match(html,/Last reminder/);assert.match(html,/Stripe retry date/);assert.equal((html.match(/>Receipt</g)||[]).length,1);
});
test('a previously failed but now paid bill keeps the attempt and removes the reminder and outstanding instructions',()=>{
 const html=renderPaymentHistory({paid:true});assert.match(html,/>Paid</);assert.match(html,/>Failed</);assert.doesNotMatch(html,/Send payment reminder|add funds|Stripe retry date/);
});
test('processing suppresses the reminder and explicitly discourages duplicate collection',()=>{
 const html=renderPaymentHistory({processing:true});assert.match(html,/Wait for confirmation/);assert.doesNotMatch(html,/Send payment reminder/);
});
