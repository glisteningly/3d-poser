# Web 与 Electron 双入口

版本：V0.5.1，2026-12-10。

## 共用与差异

界面、Three.js 渲染、MediaPipe、标定及精细拟合保持一套代码。两个入口都默认低模，高清模型需主动切换。`src/platform.ts` 处理资源来源；模型配置集中在 `src/models.ts`。

| 能力 | Web | Electron |
| --- | --- | --- |
| 模型和推理资源 | 当前网站相应子路径 | 本机 `rina://` 协议，开发时走 Vite |
| 选择照片 / GLB | 浏览器文件选择，在设备内处理 | 文件选择，在设备内处理 |
| 参数 / 标定 | 网站本地存储 + JSON 备份 | 参数本地存储；标定经 IPC 保存到用户数据目录 |
| 单图导出 | PNG / JSON 下载 | 原生下载保存流程 |
| 批量导出 | PNG、JSON、联系表合并为 ZIP；取消可保存已完成部分 | 用户选择目录，逐文件写入，保留重名保护 |

没有服务器端 GPU、Python 或照片上传服务。网站托管只负责分发程序、内置 GLB、WASM 和检测模型。Web 与桌面的设置和标定不会自动跨设备同步；高低模仍分别绑定内容指纹。

## 本机使用与构建

```powershell
npm run build
npm run start:electron
# 或在另一个终端运行 Web 预览
npm run start:web
```

Web 预览地址为 http://127.0.0.1:4173/3d-poser/ ，开发地址为 http://127.0.0.1:5173/ 。生产部署需要 HTTPS，模型指纹所用 Web Crypto 需要安全上下文；localhost 可用于开发。

- `dist/`：Electron 的前端产物；模型保留在项目 `model/` 中。
- `dist-web/`：完整静态站点，包括 `models/`、`draco/`、`mediapipe/`、JS/CSS 和 `.nojekyll`，可单独托管。
- Web 默认 base 为 `/3d-poser/`。部署到域名根目录可运行 `npm run build:web -- --base=/`；其他路径用 `--base=/你的路径/`，注意末尾斜杠。
- `npm run preview:web` 只预览，不自动打开浏览器。不要直接用文件管理器打开生成的 HTML。

Web 构建会检查 GLB 文件头，并复制真实模型文件。新克隆请先安装 Git LFS、运行 `git lfs pull`、`npm ci`、`npm run prepare-assets`；不能把 LFS 指针当作 GLB 或 WASM 上传到站点。

## GitHub Pages

仓库中的 `.github/workflows/pages.yml` 在推送 `main` 或手动触发时构建、发布。首次需将仓库 Settings → Pages 的 Source 配置为 GitHub Actions；也可通过仓库管理接口设置 `build_type: workflow`。

流程为：检出代码及 LFS 实体 → 安装 npm 依赖（跳过 Electron 二进制下载）→ 准备本地 WASM 与检测资源 → `build:web` → 上传 `dist-web/` → 部署 Pages。

站点默认地址：https://glisteningly.github.io/3d-poser/ 。网站产物中包含两个内置模型，但浏览器只在启动时请求低模，高清约 137.3 MB，仅在切换时请求。GitHub Pages 流量和配额以其官方规则为准。

## 验证

`npm run test:web` 使用一个只有静态文件服务的 `/3d-poser/` 路径验证生产产物，不依赖 Vite 开发服务器或 SPA 路由回退。覆盖默认低模、参数恢复、截图、实际 WASM 检测、标定和精细候选、ZIP 内容、部分取消导出以及按需高清加载。

`npm run test:ui` 额外验证常见笔记本与桌面尺寸（100% 缩放）、无页面溢出、照片拖入状态与格式校验、关键点预览比例以及 Electron 小窗口拖入。

V3 高低模均带彩色贴图；新文件内容指纹不同，旧 V2 标定不会套用到 V3，需要重新标定或导入对应 V3 标定。

原有 `test:v1`、`test:v2`、`test:v03`、`test:settings`、`test:desktop` 和 `test:refinement` 继续覆盖共用功能与原生能力。Web 导出增加的 ZIP 库为 fflate（MIT）。
