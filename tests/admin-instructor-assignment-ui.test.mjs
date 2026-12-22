import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import * as policy from '../src/lib/programs/instructor-assignment.ts';

const source=await readFile(new URL('../src/components/data/assign-class-instructor-dialog.tsx',import.meta.url),'utf8');
const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const nodes=tree=>!tree||typeof tree!=='object'?[]:Array.isArray(tree)?tree.flatMap(nodes):[tree,...nodes(tree.props?.children)];
const text=tree=>typeof tree==='string'?tree:Array.isArray(tree)?tree.map(text).join(''):tree?.props?text(tree.props.children):'';
function harness({failed=false}={}){
  let cursor=0;const state=[],calls=[],messages=[],exports={};
  vm.runInNewContext(code,{exports,document:{body:{}},fetch:async(url,options)=>{calls.push({url,...JSON.parse(options.body)});return {ok:!failed,json:async()=>failed?{error:'Already assigned.'}:{ok:true}}},require:name=>{
    if(name==='react/jsx-runtime')return jsx;
    if(name==='react-dom')return{createPortal:tree=>tree};
    if(name==='react')return{useRef:()=>({current:null}),useState:initial=>{const index=cursor++;if(!(index in state))state[index]=typeof initial==='function'?initial():initial;return[state[index],value=>state[index]=typeof value==='function'?value(state[index]):value]}};
    if(name.endsWith('/use-modal-behavior'))return{useModalFocusTrap:()=>{}};
    if(name.endsWith('/program-builder-shared'))return{getCurrentAccessToken:async()=>'token',invalidateProgramCaches:(slug,id)=>calls.push({slug,id})};
    if(name.endsWith('/instructor-assignment'))return policy;
    throw Error(name);
  }});
  return{calls,messages,render(){cursor=0;return exports.AssignClassInstructorDialog({slug:'demo',teacherId:'teacher',teacherName:'Teacher',programs:[{id:'class',title:'Weekend School'}],onClose(){},onAssigned:message=>messages.push(message)})}};
}
const button=(tree,label)=>nodes(tree).find(node=>node.type==='button'&&text(node)===label);
test('assignment requires choosing a class and reviewing permissions before confirmation',async()=>{
  const h=harness();let tree=h.render();assert.equal(button(tree,'Review').props.disabled,true);
  nodes(tree).find(node=>node.type==='select').props.onChange({target:{value:'class'}});tree=h.render();
  button(tree,'Review').props.onClick();tree=h.render();
  assert.match(text(tree),/Instructor · Weekend School/);assert.equal(h.calls.length,0);
  await button(tree,'Assign instructor').props.onClick();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.calls[0].teacherId,'teacher');assert.equal(h.calls[0].confirmed,true);
  for(const value of Object.values(h.calls[0].permissions))assert.equal(value,true);
  assert.equal(h.calls[1].slug,'demo');assert.equal(h.messages.length,1);
});
test('grant dependencies stay consistent and a rejected assignment leaves a visible error',async()=>{
  const h=harness({failed:true});let tree=h.render();
  const checkboxes=nodes(tree).filter(node=>node.type==='input');
  checkboxes[3].props.onChange({target:{checked:false}});tree=h.render();
  const inputs=nodes(tree).filter(node=>node.type==='input');assert.equal(inputs[3].props.checked,false);assert.equal(inputs[4].props.checked,false);
  nodes(tree).find(node=>node.type==='select').props.onChange({target:{value:'class'}});tree=h.render();button(tree,'Review').props.onClick();tree=h.render();
  button(tree,'Assign instructor').props.onClick();await new Promise(resolve=>setImmediate(resolve));tree=h.render();
  assert.match(text(nodes(tree).find(node=>node.props?.role==='alert')),/Already assigned/);assert.equal(h.messages.length,0);
});
