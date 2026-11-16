import {PaddleOCR} from '@paddleocr/paddleocr-js';
import cvModule from '@techstark/opencv-js';
import {imageBorders,imageColumnBorders,parseTimetable} from '../dist/my/image-import-parser.mjs';

// Cache only public model/runtime files. The selected image never enters fetch.
const originalFetch=globalThis.fetch.bind(globalThis);
globalThis.fetch=async (input,options)=>{
  const url=new URL(typeof input==='string'?input:input.url,location.href);
  if(url.origin!==location.origin||!url.pathname.startsWith('/ocr-assets/'))throw Error('识别组件只能读取本站模型文件');
  let cache;
  try{cache=await caches.open('quna-ocr-ppv6-tiny-0.4.2-ort1.23.2');const cached=await cache.match(url.href);if(cached)return cached;}catch{}
  const response=await originalFetch(input,options);
  if(response.ok&&cache)await cache.put(url.href,response.clone()).catch(()=>{});
  return response;
};
let engine;
onmessage=async ({data:{file,debug=false}})=>{
  let bitmap,mat,stage='model';
  try{
    if(!engine){
      postMessage({progress:'首次使用正在准备中文识别模型，下载后会缓存…'});
      engine=await PaddleOCR.create({
        textDetectionModelName:'PP-OCRv6_tiny_det',textRecognitionModelName:'PP-OCRv6_tiny_rec',
        textDetectionModelAsset:{url:new URL('/ocr-assets/PP-OCRv6_tiny_det_onnx_infer.tar',location.href).href},
        textRecognitionModelAsset:{url:new URL('/ocr-assets/PP-OCRv6_tiny_rec_onnx_infer.tar',location.href).href},
        ortOptions:{backend:'wasm',numThreads:1,simd:true,proxy:false,wasmPaths:new URL('/ocr-assets/',location.href).href}
      });
    }
    postMessage({progress:'正在浏览器里识别课表…'});
    stage='decode';
    bitmap=await createImageBitmap(file);
    if(bitmap.width*bitmap.height>20_000_000)throw Error('图片尺寸过大，请裁掉课表之外的部分再试');
    const ratio=Math.min(1,2200/Math.max(bitmap.width,bitmap.height));
    const canvas=new OffscreenCanvas(Math.round(bitmap.width*ratio),Math.round(bitmap.height*ratio));
    const context=canvas.getContext('2d',{willReadFrequently:true});
    context.fillStyle='#fff';context.fillRect(0,0,canvas.width,canvas.height);context.drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();
    const pixels=context.getImageData(0,0,canvas.width,canvas.height);
    // The SDK's DOM image adapter uses document. Pass a Mat directly in our worker.
    const cv=cvModule instanceof Promise?await cvModule:cvModule;
    mat=cv.matFromImageData(pixels);
    stage='recognize';
    const [output]=await engine.predict(mat);
    const lines=output.items.map(x=>({text:x.text,confidence:x.score,box:x.poly}));
    const courses=parseTimetable(lines,canvas.width,canvas.height,imageBorders(pixels),imageColumnBorders(pixels));
    postMessage({result:{courses,text:lines.map(x=>x.text).join('\n'),metrics:output.metrics,engine:'PaddleOCR.js',...(debug?{lines,width:canvas.width,height:canvas.height}:{} )}});
  }catch(error){postMessage({error:error.message.startsWith('图片尺寸')?error.message:stage==='model'?'识别组件加载失败，请检查网络后重试':stage==='decode'?'无法读取图片，请重新选择 PNG、JPG 或 WebP 截图':'暂时无法识别，请换一张清晰的完整课表截图'});}
  finally{mat?.delete();bitmap?.close();}
};
