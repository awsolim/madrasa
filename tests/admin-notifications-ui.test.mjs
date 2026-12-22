import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import {mergeAdminNotifications} from '../src/lib/notifications/admin.ts';
import {workspacePath} from '../src/lib/navigation-paths.ts';
const code=ts.transpileModule(await readFile(new URL('../src/components/data/admin-notifications.tsx',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const nodes=tree=>!tree||typeof tree!=='object'?[]:Array.isArray(tree)?tree.flatMap(nodes):[tree,...nodes(tree.props?.children)];
const text=tree=>typeof tree==='string'?tree:Array.isArray(tree)?tree.map(text).join(''):tree?.props?text(tree.props.children):'';
const item={key:'admin:application:example',kind:'application',programId:'class',requestId:'request',title:'Example Student',classTitle:'Quran class',message:'Application needs review',createdAt:'2026-12-03T02:00:00Z',needsAction:true,destination:'/admin/programs/class/applications?requestId=request',unread:true};
function harness({active=true,hidden=false,readFails=false,counts={attentionCount:1},markAllFails=false,query='',nextPath='/m/demo/admin/masjid'}={}){
  let cursor=0;const state=[],effects=[],calls=[],routes=[],exports={};let observer;
  const element={dataset:{notificationKey:item.key}};
  function Overlay(){};function Link(){};
  vm.runInNewContext(code,{exports,Date,Intl,Set,Map,URLSearchParams,document:{visibilityState:hidden?'hidden':'visible'},window:{dispatchEvent(){}},Event:class{},setTimeout:fn=>{fn();return 1;},clearTimeout(){},IntersectionObserver:class{constructor(callback){observer=callback;}observe(){}disconnect(){}},require:name=>{
    if(name==='next/navigation')return{usePathname:()=>nextPath,useSearchParams:()=>({get:key=>new URLSearchParams(query).get(key),toString:()=>query})};
    if(name.endsWith('/navigation-paths'))return{workspacePath};
    if(name==='react/jsx-runtime')return jsx;
    if(name==='react')return{useState:initial=>{const i=cursor++;if(!(i in state))state[i]=initial;return[state[i],value=>state[i]=typeof value==='function'?value(state[i]):value];},useRef:initial=>({current:initial instanceof Set?initial:{querySelectorAll:()=>[element]}}),useMemo:fn=>fn(),useCallback:fn=>fn,useEffect:fn=>effects.push(fn)};
    if(name.endsWith('/application-review'))return{ApplicationReviewOverlay:Overlay};
    if(name.endsWith('/transition-link'))return{TransitionLink:Link};
    if(name.endsWith('/workspace-navigation'))return{useWorkspacePathname:()=>active?'/m/demo/admin/masjid':'/m/demo/admin/programs',useWorkspaceRouter:()=>({replace:href=>{routes.push(href);query=href.split('?')[1]||'';}})};
    if(name.endsWith('/use-notification-counts'))return{useSessionUserId:()=> 'admin',useAdminNotificationCounts:()=>counts};
    if(name.endsWith('/use-refresh-on-return'))return{useRefreshOnReturn(){}};
    if(name.endsWith('/use-notification-read-on-leave'))return{useNotificationReadOnLeave(){}};
    if(name.endsWith('/notifications/inbox'))return{markNotificationsSeen:async(user,keys)=>{calls.push([user,keys]);return !readFails;}};
    if(name.endsWith('/notifications/admin'))return{mergeAdminNotifications};
    if(name.endsWith('/query-cache'))return{invalidateQueryPrefix:prefix=>calls.push(['invalidate',prefix]),useCachedQuery:()=>({data:{items:[item],hasMore:false,nextCursor:null},refetch:async()=>{}})};
    if(name.endsWith('/supabase/client'))return{createSupabaseBrowserClient:()=>({rpc:async(name,args)=>{calls.push([name,args]);return{error:markAllFails?new Error('Unavailable'):null};}})};if(name.endsWith('/utils'))return{cn:(...values)=>values.filter(Boolean).join(' ')};throw Error(name);
  }});
  function expand(tree){if(!tree||typeof tree!=='object')return tree;if(Array.isArray(tree))return tree.map(expand);if(typeof tree.type==='function'&&tree.type!==Overlay&&tree.type!==Link)return expand(tree.type(tree.props));return{...tree,props:{...tree.props,children:expand(tree.props?.children)}};}
  return{calls,routes,Overlay,render(){cursor=0;return expand(exports.AdminNotifications({slug:'demo'}));},runEffects(){effects.splice(0).forEach(fn=>fn());},expose(){observer?.([{target:element,isIntersecting:true,intersectionRatio:1}]);}};
}
test('visible items stay unread; clicking marks read and opens application review',async()=>{
  const h=harness();let tree=h.render();assert.match(text(tree),/Needs attention/);assert.match(text(tree),/Example Student/);h.runEffects();h.expose();await new Promise(r=>setImmediate(r));
  assert.equal(nodes(tree).some(node=>node.type==='button'&&text(node)==='Refresh'),false);
  assert.equal(h.calls.length,0);assert.ok(nodes(tree).some(n=>n.props?.['aria-label']==='Unread'));
  tree=h.render();assert.match(text(tree),/Application needs review/);
  nodes(tree).find(n=>n.type==='button'&&text(n).includes('Example Student')).props.onClick();
  assert.equal(h.calls[0][0],'admin');assert.equal(h.calls[0][1][0],item.key);
  const modal=nodes(h.render()).find(n=>n.type===h.Overlay);assert.equal(modal.props.mode,'admin');assert.equal(modal.props.requestId,'request');
});
test('cached inactive tabs and background browser tabs never mark notifications seen',()=>{
  for(const options of [{active:false},{hidden:true}]){const h=harness(options);h.render();h.runEffects();h.expose();assert.equal(h.calls.length,0);}
});
test('failed read persistence retains an unread indicator and offers retry',async()=>{
  const h=harness({readFails:true});const initial=h.render();h.runEffects();nodes(initial).find(n=>n.type==='button'&&text(n).includes('Example Student')).props.onClick();await new Promise(r=>setImmediate(r));const tree=h.render();assert.match(text(tree),/Couldn’t save read status/);assert.ok(nodes(tree).some(n=>n.props?.['aria-label']==='Unread'));
});
test('pagination merging preserves distinct events and replaces duplicate rows',()=>{
  const merged=mergeAdminNotifications([item],[{...item,unread:false},{...item,key:'second'}]);assert.equal(merged.length,2);assert.equal(merged[0].unread,false);
});
test('Recent activity selection survives returning to its source URL',()=>{
  const h=harness({query:'notifications=recent',counts:{loaded:true,attentionUnreadCount:4,recentUnreadCount:1,attentionCount:4}});
  assert.equal(nodes(h.render()).find(n=>n.type==='button'&&text(n).includes('Recent activity')).props['aria-pressed'],true);
  nodes(h.render()).find(n=>n.type==='button'&&text(n).includes('Needs attention')).props.onClick();
  assert.equal(nodes(h.render()).find(n=>n.type==='button'&&text(n).includes('Needs attention')).props['aria-pressed'],true);
});
test('unread activity opens its own view and both view badges explain the total',()=>{
  const h=harness({counts:{loaded:true,unreadCount:12,attentionCount:3,attentionUnreadCount:0,recentUnreadCount:12}});
  h.render();h.runEffects();const tree=h.render();
  assert.equal(nodes(tree).find(n=>n.type==='button'&&text(n).includes('Recent activity')).props['aria-pressed'],true);
  assert.ok(nodes(tree).some(n=>n.props?.['aria-label']==='12 unread'));
  assert.ok(nodes(tree).some(n=>text(n)==='Mark all read'));
});
test('mark all read targets this masjid and refreshes cached feed only after success',async()=>{
  for(const markAllFails of [false,true]){
    const h=harness({markAllFails,counts:{loaded:true,unreadCount:12,attentionCount:3,attentionUnreadCount:1,recentUnreadCount:11}});
    nodes(h.render()).find(n=>n.type==='button'&&text(n)==='Mark all read').props.onClick();
    await new Promise(r=>setImmediate(r));
    assert.equal(h.calls[0][0],'mark_admin_notifications_read');assert.equal(h.calls[0][1].p_slug,'demo');
    assert.equal(h.calls.some(c=>c[0]==='invalidate'),!markAllFails);
    assert.equal(text(h.render()).includes('Couldn’t mark notifications read'),markAllFails);
  }
});
test('cached Masjid notifications never navigate back while a Masjid action opens a Next-managed page',()=>{
  for(const nextPath of ['/m/demo/admin/students','/m/demo/admin/masjid/information','/m/demo/admin/masjid/usage','/m/demo/admin/finances','/admin/students']){
    // Next has rendered the destination before the browser-location subscriber
    // has caught up. Its query no longer contains the feed selection.
    const h=harness({nextPath,counts:{loaded:true,attentionCount:1,attentionUnreadCount:1}});
    h.render();h.runEffects();assert.equal(h.routes.length,0,`${nextPath} must not be replaced by Masjid`);
  }
});
test('an active Masjid page still preserves its default notification view on both URL forms',()=>{
  for(const nextPath of ['/m/demo/admin/masjid','/admin/masjid']){
    const h=harness({nextPath,counts:{loaded:true,attentionCount:1,attentionUnreadCount:1}});
    h.render();h.runEffects();assert.equal(h.routes[0],'/m/demo/admin/masjid?notifications=attention');
  }
});
