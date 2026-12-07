import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import * as React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {profileCompletion} from './helpers/profile-completion.mjs';
const code=ts.transpileModule(await readFile(new URL('../src/components/auth/family-profile-completion.tsx',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const complete={account_type:'parent',full_name:'Parent',phone_number:'+17805551234',gender:'female',date_of_birth:'1980-01-01'};
function render(options={}) {
  const {profile=complete,required=false,error=null,loading=false,timedOutStage=null,pathname='/m/assiddiq/programs/class/apply'}=options;
  const userId=Object.hasOwn(options,'userId')?options.userId:'parent';
  const exports={};
  vm.runInNewContext(code,{exports,require:name=>{
    if(name==='react/jsx-runtime')return jsx;
    if(name==='react')return React;
    if(name.endsWith('/workspace-link'))return{default:props=>jsx.jsx('a',props)};
    if(name.endsWith('/workspace-navigation'))return{useWorkspacePathname:()=>pathname};
    if(name.endsWith('/use-session-identity'))return{useSessionIdentity:()=>userId};
    if(name.endsWith('/use-account-check-recovery'))return{useAccountCheckRecovery:()=>timedOutStage,retryAccountCheck(){}};
    if(name.endsWith('/query-cache'))return{useCachedQuery:()=>({data:profile,loading,error,refetch(){}})};
    if(name.endsWith('/supabase/client'))return{};
    if(name.endsWith('/profile-completion'))return profileCompletion;
    if(name.endsWith('/client-cache'))return{performClientLogout:async()=>{}};
    throw Error(name);
  }});
  return renderToStaticMarkup(React.createElement(exports.FamilyProfileCompletion,{slug:'assiddiq',required},jsx.jsx('p',{children:'Existing class content'})));
}
test('unfinished accounts get a completion action before the application form',()=>{
  const html=render({profile:{...complete,account_type:null,phone_number:null},required:true});
  assert.match(html,/Complete your account setup/);assert.match(html,/auth\/complete-profile\?returnTo=/);
  assert.doesNotMatch(html,/Existing class content/);
});
test('guests, complete families and staff retain their existing content',()=>{
  for(const options of [{userId:null},{},{profile:{...complete,account_type:'teacher'}}])assert.match(render({...options,required:true}),/Existing class content/);
});
test('failed profile checks never open the application form or label someone incomplete',()=>{
  const html=render({required:true,error:'Connection failed'});
  assert.match(html,/could not be checked/);assert.match(html,/Try again/);assert.match(html,/Sign out/);
  assert.doesNotMatch(html,/Existing class content|Complete your account setup/);
});
test('incomplete accounts cannot use ordinary app pages but can sign out or complete setup',()=>{
  for(const pathname of ['/m/assiddiq/programs','/m/assiddiq/portal/schedule','/m/assiddiq/portal/account']) {
    const html=render({profile:{...complete,account_type:null},required:true,pathname});
    assert.match(html,/Complete your account setup/);assert.match(html,/Complete setup/);assert.match(html,/Sign out/);
    assert.doesNotMatch(html,/Existing class content/);
  }
});
test('setup and login routes remain reachable without a completion loop',()=>{
  for(const pathname of ['/m/assiddiq/auth/complete-profile','/m/assiddiq/login']) {
    assert.match(render({profile:{...complete,account_type:null},required:true,pathname}),/Existing class content/);
  }
});
test('unresolved identity and loading profiles never expose app content',()=>{
  for(const options of [{userId:undefined,loading:true},{loading:true}]) {
    const html=render({...options,required:true,pathname:'/m/assiddiq/programs'});
    assert.match(html,/Checking your account/);
    assert.doesNotMatch(html,/Existing class content|Complete your account setup/);
  }
});
test('session and profile stalls show recovery without treating the account as a guest or incomplete',()=>{
  for(const options of [{userId:undefined,loading:true,timedOutStage:'session'},{loading:true,timedOutStage:'profile'}]){
    const html=render({...options,required:true,pathname:'/m/assiddiq/programs'});
    assert.match(html,/We couldn’t open your account/);assert.match(html,/Try again/);assert.match(html,/role="alert"/);
    assert.doesNotMatch(html,/Checking your account|Existing class content|Complete your account setup/);
  }
});
test('the app shell gates navigation and page content together',async()=>{
  const shell=await readFile(new URL('../src/components/layout/page-shell.tsx',import.meta.url),'utf8');
  const start=shell.indexOf('<FamilyProfileCompletion slug={slug} required>');
  const end=shell.indexOf('</FamilyProfileCompletion>',start);
  assert.ok(start>=0 && end>start);
  for(const component of ['<AppTopBar','<MobileBottomNav','<DesktopSidebar','<PageTransitionFrame','<InstallReminder']) {
    assert.ok(shell.indexOf(component)>start && shell.indexOf(component)<end,component);
  }
});
