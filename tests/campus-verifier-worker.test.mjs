import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import worker from '../deployment/campus-verifier/worker.mjs';
import {verifyCampusNetwork} from '../site/dist/campus-verification.mjs';

const env = {ALLOWED_ORIGIN:'https://test.local', ATTESTATION_SECRET:'a1'.repeat(32)};
const nonce = 'b2'.repeat(32);
function request({headers={}, body={nonce}, path='/attest', method='POST'}={}) {
  return new Request('https://verifier.example'+path, {method, headers:{Origin:env.ALLOWED_ORIGIN,
    'CF-Connecting-IP':'240c:c001:1234:abcd::5678', 'Content-Type':'application/json', ...headers},
    ...(method==='POST'?{body:JSON.stringify(body)}:{})});
}
test('signs only the edge-observed IP with a short nonce-bound token', async()=>{
  const before = Math.floor(Date.now()/1000);
  const response = await worker.fetch(request({headers:{'X-Real-IP':'8.8.8.8','X-Forwarded-For':'162.105.1.2'}}), env);
  assert.equal(response.status,200);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'),env.ALLOWED_ORIGIN);
  assert.equal(response.headers.get('Cache-Control'),'no-store');
  const {token} = await response.json(); const [encoded, mac] = token.split('.');
  assert.equal(mac,createHmac('sha256',env.ATTESTATION_SECRET).update('pku-campus-attestation-v1.'+encoded).digest('base64url'));
  const payload = JSON.parse(Buffer.from(encoded,'base64url'));
  assert.equal(payload.ip,'240c:c001:1234:abcd::5678');
  assert.equal(payload.nonce,nonce); assert.equal(payload.aud,env.ALLOWED_ORIGIN);
  assert.equal(payload.exp-payload.iat,120); assert(payload.iat>=before);
});
test('allows exact-origin CORS preflight without credentials',async()=>{
  const r=await worker.fetch(request({method:'OPTIONS',headers:{'Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'content-type'}}),env);
  assert.equal(r.status,204); assert.equal(r.headers.get('Access-Control-Allow-Credentials'),null);
});
test('rejects foreign origins, worker subrequests and client-selected addresses',async()=>{
  for (const options of [{headers:{Origin:'https://evil.example'}},{headers:{'CF-Worker':'evil.workers.dev'}},
    {headers:{'CF-Connecting-IP':'2a06:98c0:3600::103'}},{headers:{'CF-Connecting-IP':''}},
    {body:{nonce,ip:'162.105.1.2'}},{body:{nonce,verified:true}},{body:{nonce:[nonce]}}]) {
    assert([400,403].includes((await worker.fetch(request(options),env)).status));
  }
});
test('does not sign when secret is missing and rejects oversized requests',async()=>{
  assert.equal((await worker.fetch(request(),{ALLOWED_ORIGIN:env.ALLOWED_ORIGIN})).status,503);
  assert.equal((await worker.fetch(request({body:{nonce:'a'.repeat(10000)}}),env)).status,400);
  assert.equal((await worker.fetch(request({method:'GET'}),env)).status,405);
});
test('health endpoint never includes an address or token',async()=>{
  const r=await worker.fetch(request({method:'GET',path:'/health'}),env);
  assert.deepEqual(await r.json(),{service:'pku-campus-attestation-v1'});
});
test('browser flow sends only nonce to verifier and returns server-verified state',async()=>{
  const calls=[]; const endpoint='https://verifier.example/attest';
  const state={verification:{required:true,endpoint}};
  const fetcher=async(url, options)=>{
    calls.push({url,options});
    if(url==='/api/access/challenge')return Response.json({nonce,endpoint});
    if(url===endpoint)return Response.json({token:'signed-proof'});
    assert.deepEqual(JSON.parse(options.body),{token:'signed-proof'});
    return Response.json({browser_verified:true});
  };
  assert.deepEqual(await verifyCampusNetwork(state,fetcher),{browser_verified:true});
  assert.deepEqual(calls.map(c=>c.options.credentials),['same-origin','omit','same-origin']);
  assert.deepEqual(JSON.parse(calls[1].options.body),{nonce});
  assert.equal(calls[1].options.referrerPolicy,'no-referrer');
});
test('browser flow cannot treat verifier errors or changed endpoints as success',async()=>{
  const state={verification:{required:true,endpoint:'https://verifier.example/attest'}};
  await assert.rejects(verifyCampusNetwork(state,async()=>new Response('{}',{status:503})));
  await assert.rejects(verifyCampusNetwork(state,async()=>Response.json({nonce,endpoint:'https://evil.example/attest'})));
  assert.equal(await verifyCampusNetwork({verification:{required:false}},()=>{throw Error('should not fetch');}),null);
});
