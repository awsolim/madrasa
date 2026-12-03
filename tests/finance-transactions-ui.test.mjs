import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import {billingMonth,billingMonthOptions,validBillingMonth} from '../src/lib/finance/billing-month.ts';
const source=await readFile(new URL('../src/components/data/program-finances-data.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('finance.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const definitions=ast.statements.filter(node=>ts.isFunctionDeclaration(node)&&['ProgramFinanceTransactions','SearchIcon'].includes(node.name?.text)).map(node=>node.getText(ast)).join('\n');
const code=ts.transpileModule(definitions+'\nexports.render=ProgramFinanceTransactions;',{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const nodes=tree=>!tree||typeof tree!=='object'?[]:Array.isArray(tree)?tree.flatMap(nodes):[tree,...nodes(tree.props?.children)];
const text=tree=>typeof tree==='string'?tree:typeof tree==='number'?String(tree):Array.isArray(tree)?tree.map(text).join(''):tree?.props?text(tree.props.children):'';
const entry={id:'payment',studentProfileId:'student',studentName:'Example Student',parentName:null,amountCents:10000,currency:'cad',paidAt:'2026-12-01T18:00:00Z'};
function harness({data={month:null,total:135,entries:[entry,{...entry,id:'refund',amountCents:-2000}]},error=null}={}){
 let cursor=0,load;const state=[],calls=[],exports={};
 vm.runInNewContext(code,{exports,Date,Intl,billingMonth,billingMonthOptions,validBillingMonth,useState:initial=>{const i=cursor++;if(!(i in state))state[i]=typeof initial==='function'?initial():initial;return[state[i],value=>{state[i]=typeof value==='function'?value(state[i]):value}]},useEffect(){},getCachedSessionSnapshot:()=>({user:{id:'viewer'}}),useCachedQuery:(key,fn)=>{calls.push(['key',key]);load=fn;return{data,error,refetch:async()=>{}}},createSupabaseBrowserClient:()=>({rpc:async(name,params)=>{calls.push([name,params]);return{data,error:null}}}),invalidateQueryPrefix(){},cn:(...v)=>v.filter(Boolean).join(' '),DurableReceiptLink:()=>null,require:name=>{if(name==='react/jsx-runtime')return jsx;throw Error(name)}});
 return{calls,load:()=>load(),render(){cursor=0;return exports.render({program:{id:'class',start_date:'2026-09-01',schedule_timezone:'America/Edmonton'},onOpenStudent(){}})}};
}
test('transaction header shows the actual range and total with compact month/search controls',async()=>{
 const h=harness();let tree=h.render();assert.match(text(tree),/1–2 of 135 records/);assert.ok(nodes(tree).some(node=>node.props?.['aria-label']==='Transaction month'));assert.match(text(tree),/All months/);assert.match(text(tree),/Refund/);
 nodes(tree).find(node=>node.type==='button'&&text(node)==='Next').props.onClick();tree=h.render();assert.match(text(tree),/51–52 of 135 records/);
 nodes(tree).find(node=>node.props?.['aria-label']==='Transaction month').props.onChange({target:{value:'2026-11'}});tree=h.render();assert.doesNotMatch(text(tree),/Example Student/);assert.match(text(tree),/Loading transactions/);
 await h.load();const call=h.calls.find(call=>call[0]==='get_program_finance_transactions');assert.equal(call[1].p_month,'2026-11-01');assert.equal(call[1].p_offset,0);assert.equal(call[1].p_program_id,'class');assert.ok(h.calls.some(call=>call[0]==='key'&&call[1].includes(':2026-11:')));
});
test('empty and failed requests state their outcome without reusing another month’s transaction count',()=>{
 assert.match(text(harness({data:{month:null,total:0,entries:[]}}).render()),/0 records/);
 assert.match(text(harness({data:null,error:'Connection failed'}).render()),/Records unavailable/);
});
