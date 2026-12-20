import test from 'node:test';import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';import vm from 'node:vm';import {compile} from './helpers/opening-tuition.mjs';
const exports={};vm.runInNewContext(compile(await readFile(new URL('../src/lib/finance/invoice-enrollment.ts',import.meta.url),'utf8')),{exports,Error,require:()=>({})});
function fixture({mismatch=false,current=false,invoiceTerms=false}={}){
 const writes=[];const db={from:table=>{const filters={};return{select(){return this},eq(k,v){filters[k]=v;return this},in(){return this},order(){return this},limit(){return this},async maybeSingle(){return{data:table==='program_payment_terms'?{id:'old_terms',program_id:'class',student_profile_id:'student',parent_profile_id:'parent',stripe_customer_id:'old_customer'}:filters.stripe_subscription_id&&!current?null:{id:'roster',program_id:'class',student_profile_id:'student',payment_terms_id:'new_terms',stripe_subscription_id:'new_sub',status:'active'},error:null}},update(){writes.push(table);return this}}}};
 const invoice={customer:mismatch?'wrong_customer':'old_customer',parent:{subscription_details:{metadata:{program_id:'class',student_profile_id:'student',...(invoiceTerms?{payment_terms_id:'old_terms'}:{})}}}};
 return{writes,run:()=>exports.invoiceEnrollment(db,invoice,'old_sub')};
}
test('earlier invoices keep their original agreement while referring to the retained class roster',async()=>{const h=fixture(),result=await h.run();assert.equal(result.historical,true);assert.equal(result.row.payment_terms_id,'old_terms');assert.equal(result.row.id,'roster');assert.equal(h.writes.length,0)});
test('a historical invoice cannot be attributed to another payer',async()=>{await assert.rejects(fixture({mismatch:true}).run(),/ownership needs review/)});
test('the current subscription stays on the normal webhook path',async()=>{const result=await fixture({current:true}).run();assert.equal(result.historical,false);assert.equal(result.row.payment_terms_id,'new_terms')});

test('an older invoice on the same continuing subscription retains its original price agreement',async()=>{const result=await fixture({current:true,invoiceTerms:true}).run();assert.equal(result.historical,true);assert.equal(result.row.payment_terms_id,'old_terms')});
