export function readSpreadsheet(file,{signal}={}){
  if(signal?.aborted)return Promise.reject(new DOMException('已取消导入','AbortError'));
  return new Promise((resolve,reject)=>{
    let worker,timer;
    const finish=(error,result)=>{clearTimeout(timer);worker?.terminate();signal?.removeEventListener('abort',abort);error?reject(error):resolve(result);};
    const abort=()=>finish(new DOMException('已取消导入','AbortError'));
    signal?.addEventListener('abort',abort,{once:true});
    try{
      worker=new Worker('/my/spreadsheet-worker.js');
      worker.onmessage=({data})=>finish(data.error?Error(data.error):null,data.result);
      worker.onerror=()=>finish(Error('表格读取组件加载失败，请刷新后重试'));
      timer=setTimeout(()=>finish(Error('表格读取超时，请缩小文件后重试')),20000);
      worker.postMessage({file});
    }catch{finish(Error('浏览器无法启动表格读取，请使用新版 Chrome、Edge 或 Safari'));}
  });
}
