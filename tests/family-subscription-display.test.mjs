import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as React from 'react';
import * as jsx from 'react/jsx-runtime';
import {renderToStaticMarkup} from 'react-dom/server';
const source=await readFile(new URL('../src/components/data/family-class-payments.tsx',import.meta.url),'utf8');
const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
function render(entry){
 const exports={};let state=0;
 vm.runInNewContext(code,{exports,Date,Intl,URL,require:name=>{
  if(name==='react')return{...React,useState:initial=>React.useState(state++===0?{title:'Al Tarteel',timeZone:'America/Edmonton',entries:[{id:'sub',name:'Student',canUpdate:true,bills:[],...entry}]}:initial)};
  if(name==='react/jsx-runtime')return jsx;
  if(name==='next/navigation')return{useSearchParams:()=>new URLSearchParams()};
  if(name.endsWith('/client-cache'))return{};
  if(name.endsWith('/payment-reminder'))return{paymentPeriod:()=> 'December 2026'};
  throw Error(name);
 }});
 return renderToStaticMarkup(React.createElement(exports.FamilyClassPayments,{programId:'class'}));
}
test('paid and deferred calendar-aligned registrations show Active and their next date without a free-trial claim',()=>{
 for(const label of ['Up to date','First payment upcoming']){
  const html=render({status:'trialing',check:{group:'current',label,bills:[],nextPaymentAt:'2027-01-01T15:00:00Z'}});
  assert.match(html,/Subscription: Active/);
  assert.match(html,/Next payment: Jan 1, 2027/);
  assert.doesNotMatch(html,/Trial|not charged|Subscription: First payment/);
 }
});
test('active lifecycle does not conceal a separate overdue invoice or payment verification failure',()=>{
 const html=render({status:'trialing',bills:[{id:'invoice',currency:'cad',amountCents:10000}],check:{group:'attention'}});
 assert.match(html,/Subscription: Active/);assert.match(html,/100\.00 unpaid/);assert.match(html,/Pay outstanding balance/);
 const failure=render({status:'trialing',error:true});
 assert.match(failure,/Payment details unavailable/);assert.doesNotMatch(failure,/Subscription: Active/);
});
