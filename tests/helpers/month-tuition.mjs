import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {compile,opening,coverage,serverOpening} from './opening-tuition.mjs';
import * as months from '../../src/lib/finance/billing-month.ts';
const policyCode=compile(await readFile(new URL('../../src/lib/finance/month-tuition.ts',import.meta.url),'utf8'));
export const monthTuition={};vm.runInNewContext(policyCode,{exports:monthTuition,Number,Error});
const serverCode=compile(await readFile(new URL('../../src/lib/finance/month-tuition-server.ts',import.meta.url),'utf8'));
const cycleCode=compile(await readFile(new URL('../../src/lib/finance/cycle-adjustment-server.ts',import.meta.url),'utf8'));
export function monthServer(stripe,{expire=async()=>null,refund={charge:{amount_refunded:0,disputed:false}}}={}) {
 const cycle={};vm.runInNewContext(cycleCode,{exports:cycle,Date,Intl,Error,require:name=>{
  if(name==='server-only')return{};if(name==='node:crypto')return{createHash};if(name.endsWith('/stripe/server'))return{getStripe:()=>stripe,shouldUseStripeConnect:()=>true};if(name==='./billing-month')return months;if(name==='./invoice-coverage')return coverage;throw Error(name);
 }});
 const exports={};vm.runInNewContext(serverCode,{exports,Date,Intl,Error,Map,Set,JSON,require:name=>{
  if(name==='server-only')return{};if(name==='node:crypto')return{createHash};if(name.endsWith('/stripe/server'))return{getStripe:()=>stripe};
  if(name==='./billing-month')return months;if(name==='./opening-tuition')return opening;if(name==='./opening-tuition-server')return{...serverOpening(stripe),expireApprovalCheckout:expire};
  if(name==='./cycle-adjustment-server')return cycle;if(name==='./invoice-coverage')return coverage;if(name==='./refundable-charge')return{resolveRefundableCharge:async()=>refund};throw Error(name);
 }});return exports;
}
