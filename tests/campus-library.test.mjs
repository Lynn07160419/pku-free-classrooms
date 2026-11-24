import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyCampusNetwork} from '../site/dist/campus-verification.mjs';

const endpoint='https://thesis.lib.pku.edu.cn/md/ip/ipPermission';
const permission={flag:true,code:200,data:{allowOpenfile:true}};
const state={mode:'public',library_verification:{endpoint,required:true}};
const saved={mode:'public',allowed:true,browser_verified:true,on_campus:false,
  library_verification:{endpoint,required:false}};
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});

test('anonymous browser posts to library without credentials then saves its report',async()=>{
  const calls=[];
  const result=await verifyCampusNetwork(state,async(url,options)=>{
    calls.push(url);
    if(url===endpoint){
      assert.equal(options.method,'POST');assert.equal(options.mode,'cors');
      assert.equal(options.credentials,'omit');assert.equal(options.body,'');
      assert.equal(options.referrerPolicy,'no-referrer');assert.equal(options.headers,undefined);
      return json(permission);
    }
    assert.equal(url,'/api/access/library-verify');
    assert.equal(options.credentials,'same-origin');
    assert.deepEqual(JSON.parse(options.body),{result:permission});
    return json(saved);
  });
  assert.deepEqual(calls,[endpoint,'/api/access/library-verify']);
  assert.deepEqual(result,saved);
});

test('unreadable, denied, failed or malformed responses never create a grant',async()=>{
  for(const response of [json({flag:true,code:200,data:{allowSearch:true}}),json({...permission,flag:'true'}),
    json({...permission,code:'200'}),json(permission,403),new Response('not json'),
    {ok:true,type:'opaque',json:()=>{throw Error('must not read');}}]){
    const calls=[];
    await assert.rejects(verifyCampusNetwork(state,async url=>{calls.push(url);return response;}));
    assert.deepEqual(calls,[endpoint]);
  }
  await assert.rejects(verifyCampusNetwork(state,async()=>{throw Error('network timeout');}));
});

test('library backend failure does not become successful verification',async()=>{
  await assert.rejects(verifyCampusNetwork(state,async url=>url===endpoint?json(permission):json({error:'disabled'},404)));
});

test('disabled, completed and strict modes do not contact the library',async()=>{
  for(const s of [null,{mode:'public'},saved,{...state,mode:'strict'},
    {...state,library_verification:{endpoint,required:false}}])
    assert.equal(await verifyCampusNetwork(s,async()=>{assert.fail('unexpected request');}),null);
});

test('successful signed network verification takes priority',async()=>{
  const signed={...saved,on_campus:true};
  const urls=[];
  const result=await verifyCampusNetwork({...state,verification:{endpoint:'https://witness.test/attest',required:true}},async url=>{
    urls.push(url);
    if(url==='/api/access/challenge')return json({endpoint:'https://witness.test/attest',nonce:'test'});
    if(url==='https://witness.test/attest')return json({token:'signed'});
    if(url==='/api/access/verify')return json(signed);
    assert.fail('unexpected library request');
  });
  assert.deepEqual(result,signed);
  assert.equal(urls.length,3);
});

test('failed or unmatched signed verification falls back to library permissions',async()=>{
  for(const failure of [true,false]){
    const urls=[];
    const result=await verifyCampusNetwork({...state,verification:{endpoint:'https://witness.test/attest',required:true}},async url=>{
      urls.push(url);
      if(url==='/api/access/challenge'){
        if(failure)throw Error('witness unavailable');
        return json({endpoint:'https://witness.test/attest',nonce:'test'});
      }
      if(url==='https://witness.test/attest')return json({token:'signed'});
      if(url==='/api/access/verify')return json({...state,browser_verified:false,on_campus:false});
      if(url===endpoint)return json(permission);
      if(url==='/api/access/library-verify')return json(saved);
      assert.fail('unexpected request');
    });
    assert.deepEqual(result,saved);
    assert.deepEqual(urls.slice(-2),[endpoint,'/api/access/library-verify']);
  }
});

test('a mode change during signed verification prevents stale library fallback',async()=>{
  const strict={...state,mode:'strict',library_verification:{endpoint,required:false}};
  const result=await verifyCampusNetwork({...state,verification:{endpoint:'https://witness.test/attest',required:true}},async url=>{
    if(url==='/api/access/challenge')return json({endpoint:'https://witness.test/attest',nonce:'test'});
    if(url==='https://witness.test/attest')return json({token:'signed'});
    if(url==='/api/access/verify')return json(strict);
    assert.fail('library was disabled while verification ran');
  });
  assert.deepEqual(result,strict);
});
