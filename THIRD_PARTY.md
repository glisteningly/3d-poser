# 第三方资源

- Vue 3、Vite、Three.js、Electron：版本见 package-lock.json；许可原文随 node_modules 对应包提供。
- Web ZIP 导出使用 fflate（MIT），https://github.com/101arrowz/fflate ，版本及完整性见 package-lock.json。
- Draco 解码器从 `three/examples/jsm/libs/draco/gltf/` 复制，源项目 https://github.com/google/draco （Apache-2.0）。
- MediaPipe Tasks Vision WASM 来自 `@mediapipe/tasks-vision/wasm`，https://github.com/google-ai-edge/mediapipe （Apache-2.0）；保留了资源内版权声明。
- Face Landmarker float16 v1：https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task 。使用说明 https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker ，许可及模型说明以 Google 发布文件为准。
- Face Landmarker 文件 SHA-256：`64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff`。
- `model/` 中的 GLB 来自用户本地资料，并按用户要求随项目通过 Git LFS 上传至 GitHub。用于测试的本地写真与测试截图未纳入仓库。
