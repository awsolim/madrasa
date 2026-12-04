import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import * as paths from '../src/lib/navigation-paths.ts';
const compile=source=>ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const source=await readFile(new URL('../src/components/layout/workspace-navigation.tsx',import.meta.url),'utf8');
const originCode=compile(await readFile(new URL('../src/lib/navigation-origin.ts',import.meta.url),'utf8'));
// Exercise the installed Next version's actual History API wrapper: passing its
// internal marker bypasses query synchronization even though the URL changes.
const nextSource=ts.createSourceFile('app-router.js',await readFile(new URL('../node_modules/next/dist/client/components/app-router.js',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
let wrapper;
function find(node){if(ts.isFunctionExpression(node)&&node.name?.text==='replaceState')wrapper=node.getText(nextSource);ts.forEachChild(node,find);}
find(nextSource);
test('replacing a student deep link updates Next search params while retaining its return origin',()=>{
 const url=new URL('https://demo.madrasa.ca/admin/programs/11111111-1111-1111-1111-111111111111/finances?studentId=student');
 const origin={href:'/m/demo/admin/masjid?notifications=recent',viewer:'admin'};
 const restores=[],exports={},origins={};
 const window={location:url,history:{state:{__NA:true,__PRIVATE_NEXTJS_INTERNALS_TREE:{fixture:true},madrasaNavigationOrigin:origin}},dispatchEvent(){},sessionStorage:{getItem(){return null;}}};
 const context={window,URL,Date,Event:class{},process:{env:{}},originalReplaceState:(data,_unused,value)=>{window.history.state=data;window.location=new URL(value,window.location);},copyNextJsInternalHistoryState:data=>({...data,__NA:true,__PRIVATE_NEXTJS_INTERNALS_TREE:window.history.state.__PRIVATE_NEXTJS_INTERNALS_TREE}),applyUrlFromHistoryPushReplace:value=>restores.push(value)};
 window.history.replaceState=vm.runInNewContext(`(${wrapper})`,context);
 vm.runInNewContext(originCode,{...context,exports:origins,require:()=>paths});
 vm.runInNewContext(compile(source),{...context,exports,require:name=>{
  if(name==='react/jsx-runtime')return jsx;
  if(name==='react')return{createContext:()=>({Provider:'provider'}),useCallback:fn=>fn,useMemo:fn=>fn(),useEffect(){},useSyncExternalStore:(_subscribe,snapshot)=>snapshot()};
  if(name==='next/navigation')return{usePathname:()=>url.pathname,useSearchParams:()=>url.searchParams};
  if(name.endsWith('/navigation-paths'))return paths;
  if(name.endsWith('/navigation-origin'))return origins;
  if(name.endsWith('/client-cache'))return{getCachedSessionSnapshot:()=>({user:{id:'admin'}})};
  if(name.endsWith('/support-view/portal-runtime'))return{supportPortalRuntime:()=>null};
  throw Error(name);
 }});
 const wrapperElement=exports.WorkspaceNavigationProvider({slug:'demo',section:'admin',children:null});
 const provider=wrapperElement.type(wrapperElement.props);
 const clean='/m/demo/admin/programs/11111111-1111-1111-1111-111111111111/finances';
 assert.equal(provider.props.value.navigate(clean,true,false),true);
 assert.equal(window.location.search,'');
 assert.equal(restores.length,1,'Next must receive the replacement URL, not keep studentId');
 assert.equal(window.history.state.madrasaNavigationOrigin.href,origin.href);
 assert.equal(window.history.state.__NA,true,'Next restores its own internal history marker');
});
