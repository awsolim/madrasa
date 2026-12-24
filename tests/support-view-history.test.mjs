import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const source = readFileSync(new URL('../src/lib/support-view/history.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
function harness() {
  const exports = {}, values = new Map(); let sequence = 0;
  const window = { location: { href: 'https://app.test/admin/students/person/view' }, sessionStorage: { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) }, history: { state: { __NA: true }, replaceState(state) { this.state = state; } } };
  vm.runInNewContext(code, { exports, window, crypto: { randomUUID: () => `visit-${++sequence}` }, Set, JSON });
  return { window, ...exports };
}
test('closing an account visit prevents iframe/browser history from reopening it', () => {
  const h = harness(), first = h.supportViewVisit('admin:masjid:member', '/m/masjid/admin/students');
  assert.equal(first.closed, false);
  const oldEntry = structuredClone(h.window.history.state);
  h.closeSupportViewVisit(first.id);
  h.window.history.state = oldEntry;
  const revisited = h.supportViewVisit('admin:masjid:member', '/m/masjid/admin/students');
  assert.equal(revisited.closed, true);
  assert.equal(revisited.returnHref, '/m/masjid/admin/students');
  assert.equal(h.window.history.state.__NA, true);
});
test('a deliberate new account visit remains possible after the previous one was closed', () => {
  const h = harness(), first = h.supportViewVisit('admin:masjid:member', '/m/masjid/admin/students');
  h.closeSupportViewVisit(first.id);
  h.window.history.state = { madrasaNavigationOrigin: { href: '/m/masjid/admin/students', viewer: 'admin' } };
  const next = h.supportViewVisit('admin:masjid:member', '/m/masjid/admin/students');
  assert.notEqual(next.id, first.id); assert.equal(next.closed, false);
});
