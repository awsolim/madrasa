import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as months from '../../src/lib/finance/billing-month.ts';
import * as anchor from '../../src/lib/stripe/billing-anchor.ts';
import {createHash,randomUUID} from 'node:crypto';
export const compile=source=>ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
export const opening={};
vm.runInNewContext(compile(await readFile(new URL('../../src/lib/finance/opening-tuition.ts',import.meta.url),'utf8')),{exports:opening,Date,Intl,Number,JSON,Error,require:()=>months});
for(const key of Object.keys(opening)){const original=opening[key];if(typeof original==='function')opening[key]=(...args)=>structuredClone(original(...args));}
export const coverage={};
vm.runInNewContext(compile(await readFile(new URL('../../src/lib/finance/invoice-coverage.ts',import.meta.url),'utf8')),{exports:coverage,require:name=>name.endsWith("billing-month")?months:opening});
const rawCoverage=coverage.invoiceBillingCoverage;coverage.invoiceBillingCoverage=(...args)=>structuredClone(rawCoverage(...args));
const serverCode=compile(await readFile(new URL('../../src/lib/finance/opening-tuition-server.ts',import.meta.url),'utf8'));
export function serverOpening(stripe={},now){
 class Clock extends Date{constructor(...args){super(...(args.length?args:[now??Date.now()]))}static now(){return now?new Date(now).getTime():Date.now()}}
 const exports={};vm.runInNewContext(serverCode,{exports,Date:Clock,Intl,JSON,Error,require:name=>{
  if(name==='server-only')return{};if(name==='node:crypto')return{createHash,randomUUID};
  if(name.endsWith('/stripe/server'))return{getStripe:()=>stripe,shouldUseStripeConnect:()=>false};
  if(name.endsWith('/billing-month'))return months;if(name.endsWith('/opening-tuition'))return opening;
  if(name.endsWith('/stripe/billing-anchor'))return anchor;throw Error(name);
 }});return exports;
}
