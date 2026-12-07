import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import vm from 'node:vm';
const code=ts.transpileModule(await readFile(new URL('../src/hooks/use-account-check-recovery.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function fixture({support=false,sessionError=false}={}){
 const slots=[],effects=new Map(),timers=new Map(),reports=[];let cursor=0,queued,dirty=false,now=0,nextTimer=0,reloads=0,sessionReads=0;
 const exports={};
 vm.runInNewContext(code,{exports,window:{setTimeout:(callback,delay)=>{timers.set(++nextTimer,{callback,at:now+delay});return nextTimer},clearTimeout:id=>timers.delete(id),location:{reload:()=>{reloads++}}},require:name=>{
  if(name==='react')return{
   useRef:value=>{const i=cursor++;return slots[i]??= {current:value}},
   useState:initial=>{const i=cursor++;if(!(i in slots))slots[i]=initial;return[slots[i],value=>{const next=typeof value==='function'?value(slots[i]):value;if(next!==slots[i]){slots[i]=next;dirty=true}}]},
   useEffect:(callback,deps)=>{const i=cursor++,old=effects.get(i);if(!old||deps.some((d,n)=>!Object.is(d,old.deps[n])))queued.set(i,{callback,deps})},
  };
  if(name.endsWith('/report-client-error'))return{reportClientError:(message,extra)=>reports.push({message,...extra})};
  if(name.endsWith('/support-view/portal-runtime'))return{supportPortalRuntime:()=>support?{}:null};
  if(name.endsWith('/client-cache'))return{loadCachedSession:()=>{sessionReads++;return sessionError?Promise.reject(Error('Network failed')):new Promise(()=>{})}};
  throw Error(name);
 }});
 const render=(pending,stage='session',error=null)=>{
  let result;
  do{dirty=false;cursor=0;queued=new Map();result=exports.useAccountCheckRecovery(pending,stage,error)}while(dirty);
  for(const [i,value]of queued){effects.get(i)?.cleanup?.();effects.set(i,{...value,cleanup:value.callback()})}
  return result;
 };
 return{render,reports,timers,retry:()=>exports.retryAccountCheck(),get reloads(){return reloads},get sessionReads(){return sessionReads},unmount:()=>{for(const e of effects.values())e.cleanup?.()},advance:ms=>{now+=ms;for(const[id,timer]of timers)if(timer.at<=now){timers.delete(id);timer.callback()}}};
}
test('an unresolved session reaches a recoverable state at the deadline and logs its stage',()=>{
 const h=fixture();assert.equal(h.render(true),null);h.advance(14999);assert.equal(h.render(true),null);h.advance(1);
 assert.equal(h.render(true),'session');assert.equal(h.reports[0].kind,'account-check:session');
});
test('moving from session to profile does not restart the overall deadline',()=>{
 const h=fixture();h.render(true);h.advance(10000);h.render(true,'profile');h.advance(5000);
 assert.equal(h.render(true,'profile'),'profile');assert.equal(h.reports[0].kind,'account-check:profile');
});
test('success, sign-out and unmount clear timers; late callbacks cannot fail a later check',()=>{
 const h=fixture();h.render(true);const old=[...h.timers.values()][0].callback;
 assert.equal(h.render(false),null);h.advance(20000);old();assert.equal(h.reports.length,0);
 h.render(true,'profile');assert.equal(h.render(true,'profile'),null);h.unmount();h.advance(20000);assert.equal(h.reports.length,0);
});
test('late successful data clears the timeout and a subsequent account check has a fresh deadline',()=>{
 const h=fixture();h.render(true);h.advance(15000);assert.equal(h.render(true),'session');
 assert.equal(h.render(false,'profile'),null);assert.equal(h.render(true,'profile'),null);h.advance(14999);assert.equal(h.render(true,'profile'),null);
});
test('retry reloads the document to escape stuck SDK and shared-cache state',()=>{
 const h=fixture();h.render(true);h.advance(15000);h.retry();assert.equal(h.reloads,1);
});
test('read-only account viewing does not send telemetry writes',()=>{
 const h=fixture({support:true});h.render(true);h.advance(15000);assert.equal(h.render(true),'session');h.render(false,'profile','Failure');assert.equal(h.reports.length,0);
});
test('a rejected profile request reports the profile stage without waiting for timeout',()=>{
 const h=fixture();h.render(false,'profile','Network failed');assert.equal(h.timers.size,0);assert.equal(h.reports[0].kind,'account-check:profile');
});
test('an unresolved gate initiates the shared session read and immediately recovers from its rejection',async()=>{
 const h=fixture({sessionError:true});h.render(true);assert.equal(h.sessionReads,1);await Promise.resolve();
 assert.equal(h.render(true),'session');assert.equal(h.timers.size,0);assert.match(h.reports[0].message,/failed during session loading/);
});
test('an old session rejection cannot fail a gate that already resolved to another identity',async()=>{
 const h=fixture({sessionError:true});h.render(true);h.render(false,'profile');await Promise.resolve();
 assert.equal(h.render(false,'profile'),null);assert.equal(h.reports.length,0);
});
