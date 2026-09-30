import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {remoteConfig,uploadSnapshot} from '../extension/remote-upload.mjs';
const settings={enabled:true,url:'https://39.96.206.228:9443/',token:'test-'+'a'.repeat(40)};
const snapshot=JSON.parse(fs.readFileSync('tests/fixtures/2026-09-28_100728/snapshot.json'));
test('only the user server over HTTPS can receive the upload key',()=>{
 assert.equal(remoteConfig(settings).url,'https://39.96.206.228:9443');
 assert.equal(remoteConfig({enabled:false}),null);
 for(const url of ['http://39.96.206.228','https://example.com','https://user:pass@39.96.206.228','https://39.96.206.228/path','https://39.96.206.228/?key=foo'])assert.throws(()=>remoteConfig({...settings,url}));
});
test('uploads only classroom fields and never sends browser cookies',async()=>{
 const extra=structuredClone(snapshot);extra.cookies='never-send';extra.queries[0].rows[0].password='never-send';
 await uploadSnapshot(settings,extra,async(url,options)=>{
  assert.equal(url,'https://39.96.206.228:9443/api/mobile/upload');
  assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');
  assert.equal(options.headers.Authorization,'Bearer '+settings.token);
  assert(!options.body.includes('never-send'));
  assert.equal(JSON.parse(options.body).queries.length,30);
  return {ok:true,status:200,json:async()=>({ok:true})};
 });
});
test('newer server snapshot is success; unauthorized or network errors are actionable',async()=>{
 const value=await uploadSnapshot(settings,snapshot,async()=>({ok:false,status:409,json:async()=>({already_newer:true})}));assert(value.skipped);
 await assert.rejects(uploadSnapshot(settings,snapshot,async()=>({ok:false,status:401,json:async()=>({error:'同步密钥无效'})})),/密钥/);
 await assert.rejects(uploadSnapshot(settings,snapshot,async()=>{throw Error('offline');}),/HTTPS/);
});
