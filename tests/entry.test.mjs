import test from 'node:test';
import assert from 'node:assert/strict';
import { loadPublishedConfig } from '../app.js';

const base = {schemaVersion:1,service:'fireworks-team-gateway',publishedAt:'2026-11-30T01:01:00Z'};
const ready = host => ({...base,status:'READY',url:`https://${host}.trycloudflare.com/team/projects`});
const old = ready('retired-machine'), fresh = ready('verified-machine');
const sha = '5'.repeat(40);
const box = item => ({type:'file',encoding:'base64',content:Buffer.from(JSON.stringify(item)).toString('base64')});
function probe({contents,head,raw,pinned}) {
  const calls=[];
  const fetch=async (target,options)=>{
    const u=new URL(target);calls.push(u);
    assert.equal(options.cache,'no-store');assert.equal(options.credentials,'omit');
    let value;
    if(u.hostname==='api.github.com' && u.pathname.includes('/contents/'))value=contents;
    else if(u.hostname==='api.github.com' && u.pathname.endsWith('/git/ref/heads/entry-state'))value=head;
    else if(u.hostname==='raw.githubusercontent.com' && u.pathname.includes('/'+sha+'/'))value=pinned;
    else if(u.hostname==='raw.githubusercontent.com' && u.pathname.includes('/entry-state/'))value=raw;
    else throw Error('unexpected endpoint: '+u.pathname);
    return new Response(JSON.stringify(value??{}),{status:typeof value==='number'?value:200});
  };
  return {calls,fetch};
}
test('revoked official record wins over stale CDN READY, without any RAW read',async()=>{
  const t=probe({contents:box({...base,status:'OFFLINE',url:null}),raw:old});
  await assert.rejects(loadPublishedConfig(t.fetch),/SERVICE_NOT_READY/);
  assert.equal(t.calls.length,1);
});
test('current READY beats yesterday’s still-cached READY',async()=>{
  const t=probe({contents:box(fresh),raw:old});
  assert.equal((await loadPublishedConfig(t.fetch)).config.url,fresh.url);assert.equal(t.calls.length,1);
});
test('unavailable contents may load only the exact independently resolved branch commit',async()=>{
  const t=probe({contents:503,head:{ref:'refs/heads/entry-state',object:{type:'commit',sha}},pinned:fresh,raw:old});
  assert.equal((await loadPublishedConfig(t.fetch)).config.url,fresh.url);
  assert.equal(t.calls.length,3);assert.equal(t.calls.at(-1).pathname,`/KeWangFX/director-review/${sha}/current.json`);
});
test('without a current head or after branch withdrawal no mutable READY fallback',async()=>{
  for(const t of [probe({contents:503,head:503,raw:old}),probe({contents:404,raw:old}),probe({contents:503,head:{ref:'wrong',object:{type:'commit',sha}},raw:old})]){
    await assert.rejects(loadPublishedConfig(t.fetch));assert.ok(t.calls.every(u=>u.hostname==='api.github.com'));
  }
});
test('malformed authorized record fails closed; users can retry later',async()=>{
  const t=probe({contents:box({...fresh,url:'https://example.com/'}),raw:old});
  await assert.rejects(loadPublishedConfig(t.fetch),/DESTINATION_INVALID/);assert.equal(t.calls.length,1);
  assert.equal((await loadPublishedConfig(probe({contents:box(fresh)}).fetch)).config.url,fresh.url);
});
