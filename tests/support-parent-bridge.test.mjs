import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
const compile = source => ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const uuid = {};
vm.runInNewContext(compile(await readFile(new URL('../src/lib/support-view/uuid.ts',import.meta.url),'utf8')),{exports:uuid});
const code=compile((await readFile(new URL('../src/components/data/admin-support-view.tsx',import.meta.url),'utf8'))+'\nexport { SupportFrame };');
const programId='6cb4630d-5d08-4f36-9b5b-35b59e8e8620';
function fixture(onResult,initialOrigin=null) {
 const effects=[],listeners=new Map(),requests=[],messages=[],exports={};
 const child={postMessage:(body,origin)=>{messages.push({body,origin});onResult?.(body,origin);}};
 let ref=0,origin=initialOrigin,escape;
 const navigation=[];
 vm.runInNewContext(code,{exports,Response,URL,Error,encodeURIComponent,document:{body:{}},
  window:{location:{origin:'https://demo.madrasa.ca'},addEventListener:(name,callback)=>listeners.set(name,callback),removeEventListener:name=>listeners.delete(name)},
  fetch:async(url,options)=>{requests.push({url,options});return{ok:true,status:200,json:async()=>({title:'Quran Class',entries:[]})};},
  require:name=>{
   if(name==='react/jsx-runtime')return jsx;
   if(name==='react')return{useEffect:fn=>effects.push(fn),useState:value=>[typeof value==='function'?value():value,()=>{}],useRef:()=>({current:ref++===0?{contentWindow:child,getAttribute:()=>null}:null})};
   if(name==='react-dom')return{createPortal:tree=>tree};
   if(name.endsWith('/use-notification-counts'))return{useSessionUserId:()=> 'admin'};
   if(name.endsWith('/use-modal-behavior'))return{useHideMobileChromeWhileMounted(){},useModalFocusTrap:(_ref,_active,close)=>{escape=close;}};
   if(name.endsWith('/client-cache'))return{loadCachedSession:async()=>({user:{id:'admin'},access_token:'admin-only-token'})};
   if(name.endsWith('/workspace-navigation'))return{useWorkspaceRouter:()=>({back:()=>navigation.push(['back']),replace:href=>navigation.push(['replace',href])}),useWorkspacePathname:()=>'/m/demo/admin/students/parent/view'};
   if(name.endsWith('/navigation-origin'))return{previousNavigationOrigin:()=>origin};
   if(name.endsWith('/support-view/uuid'))return uuid;
   if(name.endsWith('/support-view/history'))return{supportViewVisit:(_scope,returnHref)=>({id:'visit',closed:false,returnHref}),closeSupportViewVisit(){}};
   throw Error(name);
  }
 });
 const tree=exports.SupportFrame({slug:'demo',profileId:'parent',viewerId:'admin'});effects.forEach(effect=>effect());
 const findButton=node=>Array.isArray(node)?node.map(findButton).find(Boolean):node?.type==='button'?node:findButton(node?.props?.children??[]);
 return{requests,messages,navigation,close:()=>findButton(tree).props.onClick(),escape:()=>escape(),setOrigin:value=>{origin=value},send:async(data,extra={})=>{listeners.get('message')({origin:'https://demo.madrasa.ca',source:child,data:{type:'madrasa:support-read',requestId:'payment-request',...data},...extra});await new Promise(resolve=>setImmediate(resolve));}};
}
test('close exits directly to the original admin page without stepping through iframe history',()=>{
 const origin='/m/demo/admin/masjid?notifications=recent',h=fixture(undefined,origin);
 h.setOrigin('/m/demo/admin/students/another/view');h.close();
 assert.deepEqual(h.navigation,[['replace',origin]]);
});
test('Escape closes directly too; late navigation metadata is respected',()=>{
 const h=fixture();h.setOrigin('/m/demo/admin/programs/class/finances?studentId=parent');h.escape();
 assert.deepEqual(h.navigation,[['replace','/m/demo/admin/programs/class/finances?studentId=parent']]);
});
test('deep links and another account viewer fall back to Members',()=>{
 for(const origin of [null,'/m/demo/admin/students/another/view','/m/other/admin/students','/m/demo/portal/classes']){
  const h=fixture(undefined,origin);h.close();assert.deepEqual(h.navigation,[['replace','/m/demo/admin/students']]);
 }
});
test('canonical production UUIDs are accepted and malformed IDs are rejected',()=>{
 assert.equal(uuid.supportUuid(programId),true);
 assert.equal(uuid.supportUuid('11111111-1111-1111-1111-111111111111'),true);
 for(const value of ['6cb4630d-5d08-4f36-35b59e8e8620','../admin','not-a-class'])assert.equal(uuid.supportUuid(value),false);
});
test('actual parent bridge forwards a valid Payments request and returns its result without sending credentials to the frame',async()=>{
 const h=fixture();await h.send({portal:false,programId});
 assert.equal(h.requests.length,1,'valid class IDs must reach the authorized read endpoint');
 assert.match(h.requests[0].url,new RegExp(`programId=${programId}`));
 assert.equal(h.requests[0].options.headers.Authorization,'Bearer admin-only-token');
 assert.equal(h.messages.length,1);assert.equal(h.messages[0].body.requestId,'payment-request');assert.equal(h.messages[0].body.status,200);
 assert.doesNotMatch(JSON.stringify(h.messages),/admin-only-token|access_token/);
});
test('wrong-origin and unrelated frames cannot use the parent bridge',async()=>{
 for(const extra of [{origin:'https://other.test'},{source:{}}]){
  const h=fixture();await h.send({portal:false,programId},extra);assert.equal(h.requests.length,0);assert.equal(h.messages.length,0);
 }
});
test('invalid payment requests receive an immediate error instead of waiting for a viewer timeout',async()=>{
 for(const data of [{portal:false,programId:'invalid'},{portal:'invalid',programId}]){
  const h=fixture();await h.send(data);
  assert.equal(h.requests.length,0);assert.equal(h.messages.length,1);assert.equal(h.messages[0].body.status,400);
  assert.equal(h.messages[0].body.requestId,'payment-request');
 }
});
test('real child request helper and real parent handler complete the payment round trip',async()=>{
 const callbacks=new Map(),childExports={};let parent;
 const h=fixture((data,origin)=>callbacks.get('message')?.({source:parent,origin,data}));
 parent={postMessage:data=>{void h.send(data);}};
 const childCode=compile(await readFile(new URL('../src/components/data/support-portal-frame.tsx',import.meta.url),'utf8'));
 vm.runInNewContext(childCode,{exports:childExports,Response,Error,setTimeout,clearTimeout,crypto:{randomUUID:()=> 'round-trip-payment'},
  window:{parent,location:{origin:'https://demo.madrasa.ca'},addEventListener:(name,callback)=>callbacks.set(name,callback),removeEventListener:name=>callbacks.delete(name)},require:()=>({})});
 const response=await childExports.readSupportParent(false,programId);
 assert.equal(response.status,200);assert.equal((await response.json()).title,'Quran Class');
 assert.equal(h.requests.length,1);assert.equal(callbacks.size,0,'reply listener must be removed after success');
});
