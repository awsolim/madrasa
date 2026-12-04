import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
test('support view renders the real shared portal screens instead of alternate screen implementations',async()=>{
 const screens=await readFile(new URL('../src/components/data/support-portal-screens.tsx',import.meta.url),'utf8');
 for(const name of ['PortalProgramDetailPage','PortalScheduleOptionsPage','PortalWithdrawalRequestPage','PublicProgramDetailPage','ProgramApplyPage','FamilyPaymentsPage','AppChrome'])assert.match(screens,new RegExp(name));
 const parent=await readFile(new URL('../src/components/data/admin-support-view.tsx',import.meta.url),'utf8');
 assert.match(parent,/<iframe/);assert.match(parent,/sandbox="allow-scripts allow-same-origin"/);
 assert.doesNotMatch(parent,/function ApplicationView|function ProfileDetails|setTab\(/);
 assert.match(parent,/event\.source !== frame\.current\?\.contentWindow/);
 assert.match(parent,/session\?\.user\.id !== viewerId/);
 assert.doesNotMatch(parent,/postMessage\([^;]*access_token/);
});
test('isolated portal loads screen modules after read-only transport and memory storage are installed',async()=>{
 const frame=await readFile(new URL('../src/components/data/support-portal-frame.tsx',import.meta.url),'utf8');
 const load=frame.indexOf('await import(');
 assert.ok(frame.indexOf('installSupportPortal({')<load);
 assert.ok(frame.indexOf('Object.defineProperty(window,"localStorage"')<load);
 assert.ok(frame.indexOf('window.fetch =')<load);
 assert.match(frame,/event\.source !== window\.parent/);
 assert.match(frame,/method === "GET" && payments/);
 assert.match(frame,/status: 403/);
});
