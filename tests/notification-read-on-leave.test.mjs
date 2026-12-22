import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import {createNotificationReadVisit} from '../src/lib/notifications/read-on-leave.ts';
const code=ts.transpileModule(await readFile(new URL('../src/hooks/use-notification-read-on-leave.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const tick=()=>new Promise(resolve=>queueMicrotask(resolve));

function harness(){
 const calls=[],plans=[],effects=[],observers=[],documentListeners=new Map(),windowListeners=new Map();
 let cursor=0,visit;const root={current:{querySelectorAll:()=>[first,below]}},first={dataset:{notificationKey:'first'}},below={dataset:{notificationKey:'below-fold'}};
 const document={visibilityState:'visible',addEventListener:(event,fn)=>{const listeners=documentListeners.get(event)||new Set();listeners.add(fn);documentListeners.set(event,listeners);},removeEventListener:(event,fn)=>documentListeners.get(event)?.delete(fn)};
 const window={addEventListener:(event,fn)=>{const listeners=windowListeners.get(event)||new Set();listeners.add(fn);windowListeners.set(event,listeners);},removeEventListener:(event,fn)=>windowListeners.get(event)?.delete(fn)};
 const exports={};vm.runInNewContext(code,{exports,document,window,Set,IntersectionObserver:class{constructor(callback){this.callback=callback;this.connected=true;observers.push(this);}observe(){this.connected=true;}disconnect(){this.connected=false;}},require:name=>{
  if(name==='react')return{useMemo:fn=>visit??=fn(),useEffect:(fn,deps)=>plans[cursor++]={fn,deps}};
  if(name.endsWith('/notifications/read-on-leave'))return{createNotificationReadVisit};throw Error(name);
 }});
 const onLeave=keys=>calls.push([...keys]);
 return{calls,render(active=true,paused=false,content='loaded'){
  cursor=0;exports.useNotificationReadOnLeave({active,paused,root,content,onLeave});
  plans.forEach((p,i)=>{const old=effects[i];if(!old||p.deps.some((d,n)=>d!==old.deps[n])){old?.cleanup?.();effects[i]={...p,cleanup:p.fn()};}});
 },expose(which='first'){const observer=observers.findLast(o=>o.connected);observer?.callback([{target:which==='first'?first:below,isIntersecting:true,intersectionRatio:1}]);},strictRehearsal(){effects.forEach(e=>e.cleanup?.());effects.forEach(e=>e.cleanup=e.fn());},hide(){document.visibilityState='hidden';documentListeners.get('visibilitychange')?.forEach(fn=>fn());},show(){document.visibilityState='visible';documentListeners.get('visibilitychange')?.forEach(fn=>fn());},pageHide(){windowListeners.get('pagehide')?.forEach(fn=>fn());},unmount(){effects.forEach(e=>e.cleanup?.());}};
}
test('displayed notifications remain unread until leaving the cached main page',()=>{
 const h=harness();h.render();h.expose();assert.equal(h.calls.length,0);h.render(false);assert.deepEqual(h.calls,[['first']]);
});
test('switching notification tabs flushes the old mounted list, not offscreen loaded rows',async()=>{
 const h=harness();h.render();h.expose();h.unmount();await tick();assert.deepEqual(h.calls,[['first']]);
});
test('inactive cached pages and background rendering cannot create read exposure',()=>{
 const h=harness();h.render(false);h.expose();h.unmount();assert.equal(h.calls.length,0);
 const background=harness();background.hide();background.render();background.expose();background.unmount();assert.equal(background.calls.length,0);
});
test('Strict Mode cleanup/reconnect does not consume unread state',async()=>{
 const h=harness();h.render();h.expose();h.strictRehearsal();await tick();assert.equal(h.calls.length,0);h.render(false);assert.deepEqual(h.calls,[['first']]);
});
test('backgrounding flushes one visit and foregrounding starts a new exposure visit',()=>{
 const h=harness();h.render();h.expose();h.hide();assert.deepEqual(h.calls,[['first']]);h.hide();assert.equal(h.calls.length,1);h.show();h.expose('second');assert.equal(h.calls.length,1);h.pageHide();assert.deepEqual(h.calls,[['first'],['below-fold']]);
});
test('feed refreshes retain prior exposure without marking newly loaded rows read',()=>{
 const h=harness();h.render();h.expose();h.render(true,false,'refreshed');assert.equal(h.calls.length,0);h.render(false);assert.deepEqual(h.calls,[['first']]);
});
test('an application overlay pauses exposure, preserving the view until navigation',()=>{
 const h=harness();h.render();h.expose();h.render(true,true);h.expose('second');assert.equal(h.calls.length,0);h.render(false);assert.deepEqual(h.calls,[['first']]);
});
test('different notification filters have independent exposure queues',()=>{
 const calls=[],a=createNotificationReadVisit(keys=>calls.push(['attention',...keys])),b=createNotificationReadVisit(keys=>calls.push(['recent',...keys]));
 a.connect(true);a.displayed('a');a.leave();b.connect(true);b.displayed('b');assert.deepEqual(calls,[['attention','a']]);b.leave();assert.deepEqual(calls,[['attention','a'],['recent','b']]);
});
