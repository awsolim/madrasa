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
function render({profile=complete,userId='parent',required=false,error=null,loading=false}={}) {
  const exports={};
  vm.runInNewContext(code,{exports,require:name=>{
    if(name==='react/jsx-runtime')return jsx;
    if(name.endsWith('/workspace-link'))return{default:props=>jsx.jsx('a',props)};
    if(name.endsWith('/workspace-navigation'))return{useWorkspacePathname:()=>'/m/assiddiq/programs/class/apply'};
    if(name.endsWith('/use-session-identity'))return{useSessionIdentity:()=>userId};
    if(name.endsWith('/query-cache'))return{useCachedQuery:()=>({data:profile,loading,error,refetch(){}})};
    if(name.endsWith('/supabase/client'))return{};
    if(name.endsWith('/profile-completion'))return profileCompletion;
    throw Error(name);
  }});
  return renderToStaticMarkup(React.createElement(exports.FamilyProfileCompletion,{slug:'assiddiq',required},jsx.jsx('p',{children:'Existing class content'})));
}
test('unfinished accounts get a completion action before the application form',()=>{
  const html=render({profile:{...complete,account_type:null,phone_number:null},required:true});
  assert.match(html,/Finish your profile/);assert.match(html,/auth\/complete-profile\?returnTo=/);
  assert.doesNotMatch(html,/Existing class content/);
});
test('guests, complete families and staff retain their existing content',()=>{
  for(const options of [{userId:null},{},{profile:{...complete,account_type:'teacher'}}])assert.match(render({...options,required:true}),/Existing class content/);
});
test('failed profile checks never open the application form or label someone incomplete',()=>{
  const html=render({required:true,error:'Connection failed'});
  assert.match(html,/could not be checked/);assert.match(html,/Try again/);
  assert.doesNotMatch(html,/Existing class content|Finish your profile/);
});
