import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as React from 'react';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import * as monthHelpers from '../src/lib/finance/billing-month.ts';
import {simpleBillingStatus} from '../src/lib/finance/simple-billing-status.ts';
import * as enrollmentStatus from '../src/lib/programs/enrollment-status.ts';
const recorded = {};
vm.runInNewContext(ts.transpileModule(await fs.readFile(new URL('../src/lib/finance/recorded-billing-month.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, { exports: recorded, Date, require: () => monthHelpers });
const code = ts.transpileModule(await fs.readFile(new URL('../src/components/data/billing-roster.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
function render({ cohort = 'current', filter = 'all', checks = {}, error = null, data = true, applicants = [], additionalRows = [], checkedAt = '2026-11-27T18:00:00Z', selectedMonth = checkedAt.slice(0, 7), responseMonth = selectedMonth } = {}) {
  let state = 0;
  const exports = {};
  class ClockDate extends Date { constructor(...args) { super(...(args.length ? args : [checkedAt])); } static now() { return Date.parse(checkedAt); } }
  vm.runInNewContext(code, { exports, Date: ClockDate, Intl, require: name => {
    if (name === 'react') return { ...React, useState: initial => React.useState(state++ === 0 ? selectedMonth : initial === 'all' ? filter : initial === 'current' ? cohort : initial) };
    if (name === 'react/jsx-runtime') return jsx;
    if (name.endsWith('/billing-month')) return monthHelpers;
    if (name.endsWith('/recorded-billing-month')) return recorded;
    if (name.endsWith('/client-cache')) return { getCachedSessionSnapshot: () => ({ user: { id: 'viewer' } }) };
    if (name.endsWith('/query-cache')) return { useCachedQuery: key => { assert.ok(key.endsWith(':' + selectedMonth)); return { data: data ? { checks, checkedAt, month: responseMonth } : undefined, error, refetch: async () => {} }; } };
    if (name.endsWith('/use-refresh-on-return')) return { useRefreshOnReturn() {} };
    if (name.endsWith('/payment-reminder-dialog')) return { PaymentReminderDialog: () => null };
    if(name.endsWith('/simple-billing-status'))return{simpleBillingStatus};
    if(name.endsWith('/enrollment-status'))return enrollmentStatus;
    if (name.endsWith('/utils')) return { cn: (...items) => items.filter(Boolean).join(' ') };
    throw new Error(name);
  } });
  const row = (id, stripe = true) => ({ enrollment: { id, student_profile_id: id, status: 'active', created_at: '2026-09-01T18:00:00Z' }, student: { full_name: id === 'owing' ? 'A Student With A Long Name' : id }, parent: { full_name: 'Parent Name' }, subscription: stripe ? { stripe_subscription_id: `sub_${id}`, payment_type: 'monthly', amount_cents: 10000, currency: 'cad' } : null, paymentTerms: stripe ? { payment_type: 'monthly', amount_cents: 10000, currency: 'cad' } : { payment_type: 'waived', created_at: '2026-09-01T18:00:00Z' } });
  return renderToStaticMarkup(React.createElement(exports.BillingRoster, { program: { id: 'class', is_paid: true, start_date: '2026-09-01', monthly_billing_anchor: 'first_of_month', schedule_timezone: 'America/Resolute' }, rows: [row('owing'), row('paid'), row('unknown'), row('waived', false), ...additionalRows], applicants, onOpenApplication() {}, onOpenStudent() {}, onRefreshRows: async () => {} }));
}
const checks = {
  owing: { group: 'attention', label: 'Payment outstanding', explanation: '', bills: [{ id: 'in_due', amountCents: 3500, currency: 'cad', dueAt: '2026-11-01T15:00:00Z', periodStart: '2026-11-01T15:00:00Z', periodEnd: '2026-12-01T15:00:00Z' }] },
  paid: { group: 'current', label: 'Up to date', explanation: 'Current bill settled', bills: [], settledPeriod: { start: '2026-11-01T15:00:00Z', end: '2026-12-01T15:00:00Z', kind: 'paid', interval: 'month' } },
};
test('cold loading and connection failure never claim everyone has paid', () => {
  const loading = render({ data: false });
  assert.match(loading, /Checking payments/);
  assert.match(loading, /animate-spin/);
  assert.match(loading, /aria-busy="true"/);
  assert.doesNotMatch(loading, /No unpaid bills found/);
  const failure = render({ data: false, error: 'connection failed' });
  assert.match(failure, /Couldn’t refresh payments/);
  assert.doesNotMatch(failure, /No unpaid bills found in the checked records/);
});
test('dropdown offers class months and switching does not display another month’s cached balances', () => {
  const html = render({ checks, selectedMonth: '2026-10', responseMonth: '2026-11' });
  assert.match(html, /aria-label="Billing month"/);
  assert.match(html, /value="2026-09"/);
  assert.match(html, /value="2026-10" selected/);
  assert.match(html, /animate-spin/);
  assert.doesNotMatch(html, /\$35\.00 unpaid/);
});
test('finance reminder action remains available when the only actionable recipients await enrollment',()=>{
 const html=render({filter:'all',checks:{paid:checks.paid},applicants:[{request:{id:'approved'},student:{full_name:'Accepted Student'},parent:{full_name:'Parent'}}]});
 assert.match(html,/Send payment reminders/);assert.match(html,/Not enrolled/);assert.doesNotMatch(html,/\$35\.00 unpaid/);
});
test('billing has one colored list, with all students, statuses, reminders and month selection',()=>{
 const html=render({checks,applicants:[{request:{id:'approved'},student:{full_name:'Accepted Applicant'}}]});
 assert.doesNotMatch(html,/Billing view|Simple list|Detailed/);assert.match(html,/Student payment list/);assert.match(html,/A Student With A Long Name/);assert.match(html,/>paid</);assert.match(html,/>unknown</);
 assert.match(html,/>Payment overdue</);assert.match(html,/>Paid</);assert.match(html,/>Waived</);assert.match(html,/>Could not verify</);assert.match(html,/>Enrollment incomplete</);
 assert.match(html,/border-\[#C43A31\]/);assert.match(html,/border-\[#21834C\]/);assert.match(html,/border-\[#B58122\]/);
 assert.match(html,/Send payment reminders/);assert.match(html,/Billing month/);
 assert.doesNotMatch(html,/Parent:|\$35\.00|Payment standing/);
});
test('simple view does not turn a failed check into unpaid or paid evidence',()=>{
 const html=render({checks:{},data:false,error:'Connection failed'});
 assert.match(html,/Couldn’t refresh payments/);assert.match(html,/>Could not verify</);
 assert.doesNotMatch(html,/>Payment overdue</);assert.doesNotMatch(html,/>Paid</);
});
test('simple status preserves waivers, annual coverage and uncertain evidence',()=>{
 const base={group:'current',bills:[],checkedAt:'',explanation:''};
 assert.equal(simpleBillingStatus({...base,label:'Waived'}).label,'Waived');
 assert.equal(simpleBillingStatus({...base,label:'Paid externally'}).label,'Paid externally');
 for(const label of ['Nothing due — bill adjusted','Free'])assert.equal(simpleBillingStatus({...base,label}).label,'No payment due');
 for(const label of ['Paid in full','Covered by annual payment'])assert.equal(simpleBillingStatus({...base,label}).label,'Paid');
 assert.equal(simpleBillingStatus({...base,label:'Next payment upcoming'}).label,'Not due yet');
 assert.equal(simpleBillingStatus({...base,label:'Unknown result'}).label,'Could not verify');
 assert.equal(simpleBillingStatus({...base,group:'review',label:'Could not verify'}).label,'Could not verify');
});
test('simple header counts match the row colors and preserve uncertainty and awaiting enrollment',()=>{
 const html=render({checks,applicants:[{request:{id:'approved'},student:{full_name:'Accepted Applicant'}}]});
 assert.match(html,/aria-label="Monthly payment totals"/);
 assert.match(html,/>2<\/strong> In order/);assert.match(html,/>1<\/strong> Overdue/);assert.match(html,/>1<\/strong> Check/);assert.match(html,/>1<\/strong> Not enrolled/);
 assert.match(html,/aria-label="Billing month"[^>]*rounded-md border/);
 assert.doesNotMatch(render({data:false}),/Monthly payment totals/);
});
test('simple count filters split paid, unpaid, uncertain and unenrolled students without changing totals',()=>{
 const applicants=[{request:{id:'approved'},student:{full_name:'Accepted Applicant'}}];
 const expected={all:['A Student With A Long Name','paid','unknown','waived','Accepted Applicant'],paid:['paid','waived'],unpaid:['A Student With A Long Name'],check:['unknown'],applicants:['Accepted Applicant']};
 for(const [filter,names] of Object.entries(expected)){
  const html=render({checks,applicants,filter});
  const list=html.slice(html.indexOf('aria-label="Student payment list"'));
  for(const name of expected.all) assert.equal(list.includes(`>${name}</span>`),names.includes(name),`${filter}: ${name}`);
  assert.match(html,/>5<\/strong> All/);
  assert.match(html,/>2<\/strong> In order/);
  assert.match(html,/>1<\/strong> Overdue/);
  assert.equal((html.match(/aria-pressed="true"/g)||[]).length,1);
  assert.equal(html.includes('aria-label="Send payment reminders"'),['all','unpaid','applicants'].includes(filter));
 }
});
test('an empty selected count filter gives a clear empty state in a historical month',()=>{
 const html=render({checks,filter:'applicants',selectedMonth:'2026-10',applicants:[{request:{id:'approved'},student:{full_name:'Accepted Applicant'}}]});
 assert.match(html,/>0<\/strong> Not enrolled/);
 assert.match(html,/No students in this list/);
 assert.doesNotMatch(html,/Accepted Applicant/);
});

const withdrawn = {
  enrollment: {id:'former-enrollment',student_profile_id:'former',status:'withdrawn',created_at:'2026-09-01T18:00:00Z'},
  student: {full_name:'Former Student'}, subscription:{stripe_subscription_id:'sub_former',status:'canceled'},paymentTerms:null,
};
test('a withdrawn registration with no outstanding balance is excluded from current rows and counts',()=>{
  const html=render({checks:{...checks,former:{group:'current',label:'Billing ended',bills:[],applicable:false}},additionalRows:[withdrawn],applicants:[{request:{id:'child-approved'},student:{full_name:'Accepted Daughter'}}]});
  assert.doesNotMatch(html,/Former Student/);
  assert.match(html,/>5<\/strong> All/);
  assert.match(html,/Accepted Daughter/);
  assert.match(html,/Enrollment incomplete/);
});
test('former balances and uncertainty mark the selector without entering current rows or counts',()=>{
  for(const check of [checks.owing,undefined]){
    const html=render({checks:{...checks,...(check?{former:check}:{})},additionalRows:[withdrawn]});
    assert.doesNotMatch(html,/Former Student/);
    assert.match(html,/>4<\/strong> All/);
    assert.match(html,/1 former student needs attention/);
    assert.match(html,/1 needs attention/);
    const former=render({cohort:'former',checks:{...checks,...(check?{former:check}:{})},additionalRows:[withdrawn]});
    assert.match(former,/Former Student/);assert.match(former,/>1<\/strong> All/);
    assert.match(former,/All balances/);assert.doesNotMatch(former,/aria-label="Billing month"/);
    assert.match(former,check?/>Payment overdue</:/>Could not verify</);
  }
});
test('closed non-Stripe registrations leave the current roster but historical month records remain available',()=>{
  const local={...withdrawn,subscription:null};
  assert.doesNotMatch(render({checks,additionalRows:[local]}),/Former Student/);
  const historical=render({cohort:'former',selectedMonth:'2026-10',checks:{former:checks.paid},additionalRows:[withdrawn]});
  assert.match(historical,/Former Student/);
  assert.match(historical,/>Settled</);assert.doesNotMatch(historical,/need attention/);
});

test('former settled records remain findable and applicant counts stay in the current cohort',()=>{
 const html=render({cohort:'former',checks:{former:{group:'current',label:'Billing ended',bills:[]}},additionalRows:[withdrawn],applicants:[{request:{id:'accepted'},student:{full_name:'New Applicant'}}]});
 assert.match(html,/Former Student/);assert.match(html,/>Settled</);assert.doesNotMatch(html,/New Applicant|need attention/);
 assert.match(html,/>1<\/strong> All/);assert.match(html,/>1<\/strong> In order/);
});
test('an active enrollment whose billing ended explains the mismatch rather than claiming a failed lookup',()=>{
 const html=render({checks:{paid:{group:'current',label:'Outside billing period',bills:[],applicable:false}}});
 assert.match(html,/>Billing stopped</);
});
