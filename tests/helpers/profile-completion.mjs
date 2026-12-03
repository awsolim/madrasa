import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { normalizePhoneNumber } from '../../src/lib/phone.ts';
const code=ts.transpileModule(readFileSync(new URL('../../src/lib/profile-completion.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const exports={};
new Function('require','exports',code)(name=>{if(name==='./phone')return{normalizePhoneNumber};throw Error(name)},exports);
export const profileCompletion=exports;
