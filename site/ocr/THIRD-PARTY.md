# 浏览器识别依赖

浏览器截图识别使用以下开源组件，不接入在线识别服务。课表布局解析和核对界面为本仓库代码；没有复制无许可证的课表项目实现。

- PaddleOCR.js 0.4.2 和 PP-OCRv6 tiny 检测/识别模型：PaddlePaddle Authors，Apache-2.0。[源码与说明](https://github.com/PaddlePaddle/PaddleOCR/tree/main/paddleocr-js)，[许可证](https://github.com/PaddlePaddle/PaddleOCR/blob/main/LICENSE)。模型来自百度官方 `paddle-model-ecology.bj.bcebos.com`，SHA-256 固定在准备脚本中。
- ONNX Runtime Web 1.23.2：Microsoft，MIT。[源码和许可证](https://github.com/microsoft/onnxruntime)。只使用单线程 WebAssembly，兼容没有 WebGPU 或跨源隔离的页面。
- OpenCV.js 4.10.0（@techstark/opencv-js 4.10.0-release.1）：Apache-2.0。[分发说明](https://github.com/TechStark/opencv-js)，[OpenCV 许可证](https://github.com/opencv/opencv/blob/4.10.0/LICENSE)。
- js-yaml：MIT；clipper-lib：BSL-1.0；其他间接依赖以 package-lock.json 为准。构建保留打包代码中的版权声明。

模型、WASM 和生成的 bundle 保存在 `.runtime/browser-ocr/assets/`，不提交到 Git。`node scripts/setup_browser_ocr.mjs` 可重新生成。部署时将生成文件连同本声明及许可证复制到服务器的 `site/dist/ocr-assets/`，由本站提供下载。
