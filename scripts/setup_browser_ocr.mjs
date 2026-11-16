// Build the browser OCR runtime for local preview or server static delivery.
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const runtime=path.join(root,'.runtime/browser-ocr'),assets=path.join(runtime,'assets');
await fs.mkdir(assets,{recursive:true});
for(const file of ['package.json','package-lock.json'])await fs.copyFile(path.join(root,'site/ocr',file),path.join(runtime,file));
if(!process.argv.includes('--reuse-dependencies'))execFileSync('npm',['ci','--prefix',runtime,'--ignore-scripts','--no-audit','--no-fund'],{stdio:'inherit'});
const {build}=await import(pathToFileURL(path.join(runtime,'node_modules/esbuild/lib/main.js')));
await build({entryPoints:[path.join(root,'site/ocr/worker.mjs')],outfile:path.join(assets,'worker.mjs'),bundle:true,
  format:'esm',platform:'browser',minify:true,legalComments:'eof',nodePaths:[path.join(runtime,'node_modules')],
  alias:{'onnxruntime-web':'onnxruntime-web/wasm'},external:['fs','path','crypto']});
for(const name of ['ort-wasm-simd-threaded.mjs','ort-wasm-simd-threaded.wasm']){
  await fs.copyFile(path.join(runtime,'node_modules/onnxruntime-web/dist',name),path.join(assets,name));
}
const base='https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0/';
const hashes={det:'ff6ab415b0a6e0c488550f2fb5d5046f1719848df220b2dc21b56402a65bc05d',rec:'1e13b22717b1edd89d4cde4fda272b6c17d5b505c97c2baea99da1a3a2d54b29'};
for(const type of ['det','rec']){
  const name=`PP-OCRv6_tiny_${type}_onnx_infer.tar`,target=path.join(assets,name);
  let bytes=await fs.readFile(target).catch(()=>null);
  if(!bytes){const response=await fetch(base+name);if(!response.ok)throw Error('模型下载失败：'+response.status);bytes=Buffer.from(await response.arrayBuffer());await fs.writeFile(target,bytes);}
  const digest=createHash('sha256').update(bytes).digest('hex');
  if(digest!==hashes[type])throw Error('模型校验失败：'+name+'，请删除本地文件并重新准备');
  console.log(name,bytes.length,digest);
}
await fs.copyFile(path.join(root,'site/ocr/THIRD-PARTY.md'),path.join(assets,'THIRD-PARTY.txt'));
for(const name of await fs.readdir(path.join(root,'site/ocr/licenses')))await fs.copyFile(path.join(root,'site/ocr/licenses',name),path.join(assets,'LICENSE-'+name));
await fs.writeFile(path.join(assets,'manifest.json'),JSON.stringify({sdk:'PaddleOCR.js 0.4.2',model:'PP-OCRv6 tiny',hashes}));
console.log('浏览器识别已准备好。重启本地预览后，在我的课表选择“添加课程 - 截图导入”。');
