# 星火小助手（Spark Assistant）

基于科大讯飞星火 4.0 Ultra 构建的智能对话应用：原生 JS 前端 + 零依赖 Node.js BFF 代理，密钥只保存在后端；支持 SSE 流式输出、Function Calling、语音输入与朗读、多套界面主题以及一键启动控制台。

## 界面预览

| 主界面（星火蓝） | 代码块高亮 |
|---|---|
| ![主界面](screenshots/01-main-spark-blue.png) | ![代码块](screenshots/02-codeblock.png) |

| 机甲橙主题 | 启动控制台 |
|---|---|
| ![机甲橙](screenshots/03-theme-orange.png) | ![启动控制台](screenshots/04-console.png) |

## 功能特性

- **SSE 流式对话**：浏览器 → Node BFF（SSE）→ 星火 WebSocket，逐字流式输出，前端用 `fetch` + `ReadableStream` 解析。
- **前端零密钥**：AppID / APIKey / APISecret 只由后端读取并完成 HMAC-SHA256 签名，浏览器和前端产物中都不包含密钥。
- **Function Calling**：内置 天气查询 / 百度搜索 / 图片生成 3 个工具，由模型判断是否调用并自动执行。
- **语音交互**：Web Speech API 实现语音输入自动发送、回复分句朗读与朗读停止。
- **一键启动控制台**：双击 `启动控制台.bat` 即可拉起前端与后端，支持定时健康探测、增量日志查看、一键启停与进程树清理。
- **多主题与代码高亮**：CSS 变量实现星火蓝 / 机甲橙 / 极光夜 / 护眼纸 4 套主题；支持 12+ 语言代码高亮。
- **生图双模式**：默认本地生成 SVG 演示卡片，配置 `IMAGE_API_URL` 后代理转发真实图片生成服务。
- **优雅降级**：未配置 `.env` 时后端仍可启动，接口返回中文提示而不是直接报错。

## 系统架构

```
浏览器（Vite + 原生 JS ES Module）
   │  POST /api/chat   ← SSE 流式响应
   ▼
Node.js BFF（server/index.js，仅用 node 内置模块）
   │  WebSocket + HMAC-SHA256 签名鉴权
   ▼
讯飞星火 4.0 Ultra（wss://spark-api.xf-yun.com/v4.0/chat）
```

- 前端不直接访问星火，也不持有任何密钥，统一走同源 `/api/*`（开发态由 Vite 代理到本机 3000 端口）。
- 后端负责签名鉴权、SSE 转发、15 秒 keep-alive 心跳；浏览器断开时立即关闭上游 WebSocket 连接，避免空耗 token。
- 星火常见错误码（10016 / 10907 / 11200 等）在后端统一映射为中文提示，便于排查。

## 技术栈

- 前端：原生 JavaScript（ES Module）+ Vite 4 + CSS 变量主题 + Web Speech API
- 后端：Node.js 原生模块（`http` / `crypto` / 原生 `WebSocket`），零第三方依赖
- 大模型：讯飞星火 4.0 Ultra（WebSocket 协议，HMAC-SHA256 签名）

## 目录结构

```
星火小助手/
├─ index.html             前端入口
├─ main.js / mainV2.js    对话主逻辑（流式渲染、语音、主题、工具调用）
├─ style/                 主题与高亮样式（index.css / themes.css / highlight.css）
├─ utils/
│  ├─ gpt/spark.js        星火请求组装与流式解析
│  ├─ functions/          Function Calling 工具（天气查询 / 百度搜索 / 图片生成）
│  ├─ style/beautiful.js  Markdown 与代码块美化
│  ├─ voice.js            语音输入与朗读
│  ├─ theme.js            主题切换
│  └─ storage.js          会话历史本地存储
├─ server/index.js        后端 BFF：SSE 转发、签名鉴权、图片生成
├─ console/               一键启动控制台（Node 原生 http + child_process）
├─ public/                静态资源
├─ screenshots/           README 界面预览图
├─ 启动控制台.bat         Windows 一键启动入口
├─ .env.example           环境变量模板
└─ vite.config.js
```

## 快速开始

### 环境要求

- Node.js 22 LTS（后端使用 Node 原生 `WebSocket`，需要 Node.js 21 及以上）

### 步骤

1. 安装依赖

   ```bash
   npm install
   ```

2. 配置密钥：复制 `.env.example` 为 `.env`，填入讯飞星火开放平台申请的 `SPARK_APPID`、`SPARK_APIKEY`、`SPARK_APISECRET`（[讯飞开放平台](https://console.xfyun.cn)）。

3. 一键启动：Windows 下双击 `启动控制台.bat`，浏览器自动打开 <http://localhost:9000>，点击「一键启动」即可同时拉起后端（3000）与前端（8080）。

   也可以手动分别启动：

   ```bash
   npm run backend   # 后端 BFF  http://localhost:3000
   npm run dev       # 前端页面  http://localhost:8080
   ```

4. 打开 <http://localhost:8080> 开始对话。

> `.env` 已被 `.gitignore` 忽略，请勿提交到仓库。

## 环境变量

| 变量 | 必填 | 说明 |
|---|---|---|
| `SPARK_APPID` | 是 | 讯飞星火应用 AppID |
| `SPARK_APIKEY` | 是 | 讯飞星火 APIKey |
| `SPARK_APISECRET` | 是 | 讯飞星火 APISecret（用于 HMAC-SHA256 签名） |
| `SPARK_DOMAIN` | 否 | 模型版本，默认 `4.0Ultra` |
| `SPARK_URL` | 否 | 星火 WebSocket 地址，默认 `wss://spark-api.xf-yun.com/v4.0/chat` |
| `SPARK_UID` | 否 | 用户唯一标识，可任意填写 |
| `IMAGE_API_URL` | 否 | 配置后图片生成走真实服务代理，不配置则为本地 SVG 演示模式 |
| `IMAGE_API_KEY` | 否 | 图片生成服务的 Bearer 密钥 |
| `PORT` | 否 | 后端端口，默认 `3000` |

## 后端接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/` | 服务信息 |
| GET | `/api/health` | 健康检查（控制台用它判断后端在线状态） |
| POST | `/api/chat` | 对话代理，SSE 流式返回 |
| POST | `/api/generate-image` | 图片生成（本地演示 SVG / 代理真实模型） |

## License

[Apache License 2.0](LICENSE)