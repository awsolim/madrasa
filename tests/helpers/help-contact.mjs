import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {compile} from './opening-tuition.mjs';
export const helpContact={};
vm.runInNewContext(compile(await readFile(new URL('../../src/lib/help/contact.ts',import.meta.url),'utf8')),{exports:helpContact,URL});
