export function remoteConfig(value){
 if(!value||!value.enabled)return null;
 let url;try{url=new URL(value.url);}catch{throw Error('请输入完整的 HTTPS 地址');}
 if(url.protocol!=='https:'||url.hostname!=='39.96.206.228'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw Error('服务器地址须为 https://39.96.206.228，可包含端口');
 if(!/^[A-Za-z0-9_-]{32,256}$/.test(value.token||''))throw Error('请填写服务器生成的同步密钥');
 return {enabled:true,url:url.origin,token:value.token};
}
export async function uploadSnapshot(settings,snapshot,fetchImpl=fetch){
 const config=remoteConfig(settings);if(!config)return null;
 // Only classroom fields can leave the device.
 const body={schema_version:snapshot.schema_version||1,fetched_at:snapshot.fetched_at,timezone:'Asia/Shanghai',errors:[],
  periods:snapshot.periods.map(({period,start,end})=>({period,start,end})),
  queries:snapshot.queries.map(({date,day,building,rows})=>({date,day,building,rows:rows.map(row=>Object.fromEntries(['room','cap',...Array.from({length:12},(_,i)=>'c'+(i+1))].map(k=>[k,row[k]])))}))};
 let r;
 try{r=await fetchImpl(config.url+'/api/mobile/upload',{method:'POST',headers:{Authorization:'Bearer '+config.token,'Content-Type':'application/json'},body:JSON.stringify(body),credentials:'omit',redirect:'error',signal:AbortSignal.timeout(20000)});}
 catch{throw Error('服务器上传失败，请检查 HTTPS 地址与网络');}
 let value;try{value=await r.json();}catch{throw Error('服务器未返回有效结果，请检查部署');}
 if(r.status===409&&value.already_newer)return {ok:true,skipped:true};
 if(!r.ok||!value.ok)throw Error(value.error||'服务器上传失败');
 return value;
}
