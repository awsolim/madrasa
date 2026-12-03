import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import vm from 'node:vm';
import * as React from 'react';
import * as jsx from 'react/jsx-runtime';
import {renderToStaticMarkup} from 'react-dom/server';
const code=ts.transpileModule(await readFile(new URL('../src/components/data/payment-reminder-dialog.tsx',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
test('enrollment preview identifies incomplete registration without inventing a zero-dollar invoice',()=>{
 const entry={kind:'enrollment',invoiceId:'enrollment:request',studentName:'Student Name',recipientName:'Parent Name',email:'parent@example.test',subject:'Complete enrollment: Al Tarteel',message:'Open Classes → Applications and finish Start Subscription.',eligible:true,amountCents:0,currency:'cad'};
 let state=0;const exports={};
 vm.runInNewContext(code,{exports,Intl,Date,document:{body:{}},require:name=>{
  if(name==='react')return{...React,useState:initial=>React.useState(state++===0?[entry]:initial)};
  if(name==='react/jsx-runtime')return jsx;
  if(name==='react-dom')return{createPortal:element=>element};
  if(name.endsWith('/client-cache'))return{};
  if(name.endsWith('/use-modal-behavior'))return{useHideMobileChromeWhileMounted(){},useModalFocusTrap(){}};
  throw Error(name);
 }});
 const html=renderToStaticMarkup(React.createElement(exports.PaymentReminderDialog,{programId:'class',studentIds:[],requestIds:['request'],timeZone:'UTC',onClose(){},onSent(){}}));
 assert.match(html,/Awaiting enrollment/);assert.match(html,/parent@example.test/);assert.match(html,/Start Subscription/);
 assert.match(html,/Complete enrollment/);assert.match(html,/account used to apply/);
 assert.doesNotMatch(html,/\$0\.00|Resolve payment|Stripe’s secure payment page/);
});
