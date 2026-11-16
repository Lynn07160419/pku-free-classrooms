export function createBrowserRecognizer(){
  let worker=null,pending=null;
  function destroy(reason){worker?.terminate();worker=null;pending?.(reason instanceof Error?reason:new DOMException('已取消识别','AbortError'));pending=null;}
  async function recognize(file,{signal,onProgress}={}){
    if(pending)throw Error('上一张图片正在识别');
    if(signal?.aborted)throw new DOMException('已取消识别','AbortError');
    if(!globalThis.Worker||!globalThis.OffscreenCanvas)throw Error('当前浏览器暂不支持本地识别，请使用新版 Chrome、Edge 或 Safari');
    return new Promise((resolve,reject)=>{
      const finish=(error,result)=>{clearTimeout(timeout);signal?.removeEventListener('abort',destroy);pending=null;error?reject(error):resolve(result);};
      const timeout=setTimeout(()=>destroy(Error('识别耗时较长，请缩小图片后重试')),180000);
      pending=error=>finish(error);
      signal?.addEventListener('abort',destroy,{once:true});
      try{if(!worker)worker=new Worker('/ocr-assets/worker.mjs',{type:'module'});}
      catch{finish(Error('浏览器未能启动识别组件，请刷新后重试'));return;}
      worker.onmessage=({data})=>{if(data.progress)onProgress?.(data.progress);else finish(data.error?Error(data.error):null,data.result);};
      worker.onerror=()=>{finish(Error('本地识别组件加载失败，请检查网络后重试'));worker?.terminate();worker=null;};
      worker.postMessage({file});
    });
  }
  return {recognize,destroy};
}
