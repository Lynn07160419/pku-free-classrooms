// External verifiers receive no account information or course data.
// Library permissions are an explicitly accepted browser report, not a signature.
const libraryEndpoint='https://thesis.lib.pku.edu.cn/md/ip/ipPermission';

async function verifySignedNetwork(state, fetcher) {
  const signal = AbortSignal.timeout(8000);
  const post = async (url, body, credentials) => {
    const response = await fetcher(url, {method:'POST', credentials, cache:'no-store', signal,
      referrerPolicy:'no-referrer', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)});
    if (!response.ok) throw Error('校园网验证暂时未完成');
    return response.json();
  };
  const challenge = await post('/api/access/challenge', {}, 'same-origin');
  if (challenge.endpoint !== state.verification.endpoint) throw Error('验证配置已更新，请重试');
  const witness = await post(challenge.endpoint, {nonce:challenge.nonce}, 'omit');
  return post('/api/access/verify', {token:witness.token}, 'same-origin');
}

async function verifyLibrary(state, fetcher) {
  if(state.library_verification.endpoint!==libraryEndpoint) throw Error('论文平台验证地址无效');
  const signal=AbortSignal.timeout(8000);
  // The library accepts POST and Access-Control-Allow-Origin: *. An empty body
  // avoids an unnecessary preflight; only a readable JSON response can qualify.
  const response=await fetcher(libraryEndpoint,{method:'POST',body:'',mode:'cors',credentials:'omit',
    cache:'no-store',referrerPolicy:'no-referrer',signal});
  if(!response.ok||response.type==='opaque') throw Error('暂时无法读取论文平台权限');
  const result=await response.json();
  if(result?.flag!==true||result.code!==200||result.data?.allowOpenfile!==true)
    throw Error('论文平台未确认全文访问权限');
  const saved=await fetcher('/api/access/library-verify',{method:'POST',credentials:'same-origin',
    cache:'no-store',signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({result})});
  if(!saved.ok) throw Error('论文平台辅助验证暂时未完成');
  return saved.json();
}

export async function verifyCampusNetwork(state, fetcher = fetch) {
  let result=null, error=null;
  if(state?.verification?.required){
    try{
      result=await verifySignedNetwork(state,fetcher);
      if(result.on_campus||result.browser_verified||result.account_verified) return result;
    }catch(failure){error=failure;}
  }
  const latest=result||state;
  if(latest?.mode!=='strict'&&latest?.library_verification?.required)
    return verifyLibrary(latest,fetcher);
  if(error) throw error;
  return result;
}
