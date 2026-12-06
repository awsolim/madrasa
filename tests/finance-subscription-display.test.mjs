import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
const source=await readFile(new URL('../src/components/data/student-record-file.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('student.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const names=new Set(['checkedSubscriptionStatus','financeSubscriptionStatus','financePaymentStatus','hasCurrentPaymentBypass','hasActiveRecurringSubscription','financeStatus']);
const definitions=ast.statements.filter(node=>ts.isFunctionDeclaration(node)&&names.has(node.name?.text)).map(node=>node.getText(ast)).join('\n');
const code=ts.transpileModule(definitions+'\nexports.check=checkedSubscriptionStatus;exports.payment=financePaymentStatus;',{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const exports={};new Function('exports',code)(exports);
const row={enrollment:{status:'active'},subscription:{stripe_subscription_id:'sub_current',status:'past_due'}};
const standing={check:{label:'Paid externally',group:'current'},subscription:{id:'sub_current',status:'active',cancelAtPeriodEnd:false,paused:false}};
test('a new checkout is setup pending even when a legacy row retains an old canceled subscription ID',()=>{
 const pending={...row,subscription:{...row.subscription,status:'checkout_started'}};
 assert.equal(exports.check(pending,{...standing,subscription:{...standing.subscription,status:'canceled'}},true,null),'Setup pending');
});
test('a paid-external invoice can display fresh Active lifecycle instead of a stale cached Past due label',()=>{
 assert.equal(exports.check(row,standing,true,null),'Active');assert.equal(row.subscription.status,'past_due','display refresh does not mutate cached data or Stripe');
 assert.equal(exports.check(row,{...standing,subscription:{...standing.subscription,status:'past_due'}},true,null),'Past due');
});
test('loading, failed checks and a different historical subscription cannot masquerade as a verified current subscription',()=>{
 assert.equal(exports.check(row,standing,false,null),'Checking…');assert.equal(exports.check(row,standing,true,'Connection failed'),'Not verified');
 assert.equal(exports.check(row,{...standing,subscription:{...standing.subscription,id:'sub_old'}},true,null),'Not verified');assert.equal(exports.check(row,null,true,null),'Not verified');
});
test('calendar-aligned subscriptions display Active without claiming their opening month was unpaid',()=>{
 const live={...standing,subscription:{...standing.subscription,status:'trialing'}};
 assert.equal(exports.check(row,live,true,null),'Active');
 assert.equal(exports.payment({...row,subscription:{...row.subscription,status:'trialing'}},{is_paid:true}),'Subscription active');
 assert.equal(exports.check({...row,subscription:{status:'trialing'}},null,true,null),'Active');
 assert.equal(row.subscription.status,'past_due');
});
test('a scheduled opening period still respects a paused or ending subscription',()=>{
 for(const [flags,label] of [[{paused:true},'Paused'],[{cancelAtPeriodEnd:true},'Ending']]){
  assert.equal(exports.check(row,{...standing,subscription:{...standing.subscription,status:'trialing',...flags}},true,null),label);
 }
});
