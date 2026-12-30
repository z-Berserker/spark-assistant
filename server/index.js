/**
 * 星火小助手 · 后端服务（零依赖，仅用 Node.js 内置模块）
 * ------------------------------------------------------------
 * 默认端口：3000（可用环境变量 PORT 覆盖）
 *
 * 提供接口：
 *   GET  /                     服务信息
 *   GET  /api/health           健康检查（控制台用它判断在线状态）
 *   POST /api/generate-image   图片生成（前端"图片生成"工具调用）
 *
 * 图片生成有两种模式：
 *   1. 演示模式（默认）：本地生成一张带提示词的 SVG 占位卡片，开箱即可跑通流程
 *   2. 代理模式：在 .env 中配置 IMAGE_API_URL（以及可选的 IMAGE_API_KEY）后，
 *      自动把请求转发给真实的生图服务，并按前端约定的格式返回
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

// 读取项目根目录 .env（控制台启动时已注入环境变量则不会覆盖）
const loadDotEnv = () => {
  try {
    const content = fs.readFileSync(path.join(ROOT, ".env"), "utf8");
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("//") || line.startsWith("#")) continue;
      const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
      if (!match) continue;
      let [, key, value] = match;
      value = value.trim().replace(/^['"]|['"]$/g, "");
      if (process.env[key] === undefined) process.env[key] = value;
    }
  } catch (e) {
    /* .env 不存在也不影响启动 */
  }
};
loadDotEnv();

const PORT = Number(process.env.PORT || 3000);
const SERVICE_NAME = "星火小助手后端";
const VERSION = "1.1.0";
const STARTED_AT = Date.now();

/* ---------------- 星火配置（密钥只保存在后端，不会发到浏览器） ---------------- */

const getSparkConfig = () => {
  // 兼容旧的 VITE_APP_* 命名，优先使用不带 VITE_ 前缀的 SPARK_* 变量
  return {
    appid: process.env.SPARK_APPID || process.env.VITE_APP_SPARK_APPID || "",
    apiKey: process.env.SPARK_APIKEY || process.env.VITE_APP_SPARK_APIKEY || "",
    apiSecret: process.env.SPARK_APISECRET || process.env.VITE_APP_SPARK_APISECRET || "",
    url: process.env.SPARK_URL || process.env.VITE_APP_SPARK_URL || "wss://spark-api.xf-yun.com/v4.0/chat",
    domain: process.env.SPARK_DOMAIN || process.env.VITE_APP_DOMAIN || "4.0Ultra",
    uid: process.env.SPARK_UID || process.env.VITE_APP_SPARK_UID || "spark-assistant-user",
    temperature: Number(process.env.SPARK_TEMPERATURE || 0.5),
    maxTokens: Number(process.env.SPARK_MAX_TOKENS || 4096),
  };
};

/** 按讯飞星火 WebSocket 规范生成带 HMAC-SHA256 签名的鉴权地址 */
const getSparkAuthUrl = (config) => {
  const parsed = new URL(config.url);
  const host = parsed.host;
  const pathname = parsed.pathname;
  const date = new Date().toUTCString();
  const signatureOrigin = `host: ${host}\ndate: ${date}\nGET ${pathname} HTTP/1.1`;
  const signature = crypto
    .createHmac("sha256", config.apiSecret)
    .update(signatureOrigin)
    .digest("base64");
  const authorizationOrigin = `api_key="${config.apiKey}", algorithm="hmac-sha256", headers="host date request-line", signature="${signature}"`;
  const authorization = Buffer.from(authorizationOrigin, "utf8").toString("base64");
  return `${config.url}?authorization=${authorization}&date=${encodeURI(date)}&host=${host}`;
};

// 常见星火错误码的中文解释（附加在后端返回的错误信息后面，方便排查）
const SPARK_ERROR_HINTS = {
  10016: "appid 授权类错误：常见于该模型版本未开通、免费额度/token 不足或并发超限",
  10907: "对话历史 + 问题过长，超过 token 上限，请精简输入",
  11200: "授权错误：appId 没有该功能的授权，或业务量超过限制",
  11201: "授权错误：当日流控超限",
  11202: "授权错误：秒级流控超限",
  11203: "授权错误：并发路数超限",
};

// 构造一条"看起来像星火错误消息"的事件，前端无需特殊处理即可展示
const makeSparkErrorEvent = (code, message) => ({
  header: { code: code || -1, message, status: 2 },
  payload: { choices: { status: 2, text: [{ content: "" }] } },
});

/* ---------------- 通用工具 ---------------- */

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type,Authorization",
};

const sendJson = (res, statusCode, data) => {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    ...CORS_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
};

const readJsonBody = (req, maxBytes = 1024 * 1024) =>
  new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error("请求体过大"), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(Object.assign(new Error("请求体不是合法的 JSON"), { statusCode: 400 }));
      }
    });
    req.on("error", (err) => reject(err));
  });

/* ---------------- 演示模式：把提示词渲染成 SVG 占位图 ---------------- */

const escapeXml = (str = "") =>
  String(str).replace(/[<>&'"]/g, (c) => {
    switch (c) {
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case "&":
        return "&amp;";
      case "'":
        return "&apos;";
      case '"':
        return "&quot;";
      default:
        return c;
    }
  });

/** 按视觉宽度折行：中文按 1 个单位，英文/数字按 0.56 个单位 */
const wrapPrompt = (text, maxUnits, maxLines = 5) => {
  const clean = String(text).replace(/\s+/g, " ").trim();
  const lines = [];
  let line = "";
  let units = 0;
  for (const ch of clean) {
    const w = /[\u0000-\u00ff]/.test(ch) ? 0.56 : 1;
    if (units + w > maxUnits && line) {
      lines.push(line);
      line = "";
      units = 0;
    }
    line += ch;
    units += w;
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = kept[maxLines - 1].slice(0, -1) + "…";
    return kept;
  }
  return lines;
};

const buildDemoImage = (prompt, width, height) => {
  const w = width;
  const h = height;
  const shortSide = Math.min(w, h);
  const fontSize = Math.max(18, Math.round(shortSide / 18));
  const lineHeight = Math.round(fontSize * 1.5);
  const maxUnits = (w - 96) / fontSize;
  const lines = wrapPrompt(prompt, maxUnits, 5);
  const totalTextHeight = lines.length * lineHeight;
  const firstLineY = h / 2 - totalTextHeight / 2 + lineHeight / 2 + 6;
  const fontFamily = "'Microsoft YaHei', 'PingFang SC', 'Noto Sans SC', sans-serif";
  const monoFamily = "Consolas, 'Courier New', monospace";

  const textLines = lines
    .map(
      (line, i) =>
        `<text x="${w / 2}" y="${firstLineY + i * lineHeight}" text-anchor="middle" dominant-baseline="middle" font-size="${fontSize}" font-weight="600" fill="#f8fafc" font-family="${fontFamily}">${escapeXml(line)}</text>`
    )
    .join("\n  ");

  const starR = Math.round(shortSide * 0.075);
  const starX = w - starR - 36;
  const starY = 78;
  const starPath = `M ${starX} ${starY - starR} Q ${starX + starR * 0.18} ${starY - starR * 0.18} ${starX + starR} ${starY} Q ${starX + starR * 0.18} ${starY + starR * 0.18} ${starX} ${starY + starR} Q ${starX - starR * 0.18} ${starY + starR * 0.18} ${starX - starR} ${starY} Q ${starX - starR * 0.18} ${starY - starR * 0.18} ${starX} ${starY - starR} Z`;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0b1020"/>
      <stop offset="0.55" stop-color="#152152"/>
      <stop offset="1" stop-color="#0a2a3f"/>
    </linearGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#5eead4"/>
      <stop offset="1" stop-color="#818cf8"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.5" cy="0.34" r="0.62">
      <stop offset="0" stop-color="#6366f1" stop-opacity="0.38"/>
      <stop offset="1" stop-color="#6366f1" stop-opacity="0"/>
    </radialGradient>
    <pattern id="grid" width="32" height="32" patternUnits="userSpaceOnUse">
      <path d="M32 0H0V32" fill="none" stroke="rgba(148,163,184,0.14)" stroke-width="1"/>
    </pattern>
  </defs>

  <rect width="${w}" height="${h}" fill="url(#bg)"/>
  <rect width="${w}" height="${h}" fill="url(#grid)"/>
  <rect width="${w}" height="${h}" fill="url(#glow)"/>

  <path d="${starPath}" fill="url(#accent)" opacity="0.9"/>
  <circle cx="72" cy="${h - 96}" r="${Math.round(shortSide * 0.16)}" fill="none" stroke="rgba(94,234,212,0.22)" stroke-width="2"/>
  <circle cx="${w - 40}" cy="${h - 40}" r="${Math.round(shortSide * 0.22)}" fill="none" stroke="rgba(129,140,248,0.2)" stroke-width="2"/>

  <text x="36" y="46" font-size="14" letter-spacing="3" fill="#93c5fd" font-family="${monoFamily}">SPARK ASSISTANT · IMAGE</text>
  <text x="36" y="68" font-size="12" letter-spacing="2" fill="#64748b" font-family="${monoFamily}">${w} × ${h} · DEMO</text>

  <line x1="${Math.round(w * 0.2)}" y1="${Math.round(h / 2 - totalTextHeight / 2 - 8)}" x2="${Math.round(w * 0.8)}" y2="${Math.round(h / 2 - totalTextHeight / 2 - 8)}" stroke="url(#accent)" stroke-width="2" opacity="0.7"/>

  ${textLines}

  <line x1="36" y1="${h - 70}" x2="${w - 36}" y2="${h - 70}" stroke="rgba(148,163,184,0.25)" stroke-width="1"/>
  <text x="${w / 2}" y="${h - 46}" text-anchor="middle" font-size="13" fill="#cbd5e1" font-family="${fontFamily}">本地演示占位图 · 未接入真实生图模型</text>
  <text x="${w / 2}" y="${h - 26}" text-anchor="middle" font-size="11" fill="#93a3b8" font-family="${fontFamily}">在 .env 配置 IMAGE_API_URL 后自动切换为真实模型</text>
</svg>`;

  return "data:image/svg+xml;base64," + Buffer.from(svg, "utf8").toString("base64");
};

/* ---------------- 图片生成：真实模型代理 ---------------- */

const proxyGenerateImage = async ({ prompt, width, height }) => {
  const headers = { "Content-Type": "application/json" };
  if (process.env.IMAGE_API_KEY) {
    headers.Authorization = `Bearer ${process.env.IMAGE_API_KEY}`;
  }
  const upstream = await fetch(process.env.IMAGE_API_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({ prompt, width, height }),
    signal: AbortSignal.timeout(60000),
  });
  const text = await upstream.text();
  if (!upstream.ok) {
    throw Object.assign(new Error(`上游生图服务返回错误（${upstream.status}）`), {
      statusCode: 502,
    });
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw Object.assign(new Error("上游生图服务返回的不是 JSON"), { statusCode: 502 });
  }
};

/* ---------------- 聊天代理：浏览器 → 本后端(SSE) → 星火 WebSocket ---------------- */

const handleChatProxy = (req, res, body) => {
  const messages = Array.isArray(body.messages)
    ? body.messages
        .filter(
          (m) =>
            m &&
            typeof m.content === "string" &&
            (m.role === "user" || m.role === "assistant")
        )
        .map((m) => ({ role: m.role, content: m.content }))
    : [];

  if (!messages.length) {
    sendJson(res, 400, { ok: false, message: "缺少 messages 参数" });
    return;
  }

  const config = getSparkConfig();
  if (!config.appid || !config.apiKey || !config.apiSecret) {
    sendJson(res, 503, {
      ok: false,
      message:
        "后端未配置星火密钥：请在 .env 中填写 SPARK_APPID / SPARK_APIKEY / SPARK_APISECRET 后重启后端",
    });
    return;
  }

  // 只保留函数声明需要的字段，避免把前端多余内容原样透传
  const functions = Array.isArray(body.functions)
    ? body.functions
        .filter((f) => f && typeof f.name === "string" && f.parameters && typeof f.parameters === "object")
        .slice(0, 20)
        .map((f) => ({
          name: f.name,
          description: String(f.description || ""),
          parameters: f.parameters,
        }))
    : [];

  const sparkParams = {
    header: { app_id: config.appid, uid: config.uid },
    parameter: {
      chat: {
        domain: config.domain,
        temperature: config.temperature,
        max_tokens: config.maxTokens,
      },
    },
    payload: {
      message: { text: messages },
    },
  };
  if (functions.length) {
    sparkParams.payload.functions = { text: functions };
  }

  // 以 SSE（text/event-stream）把星火的每条流式消息原样推回浏览器
  res.writeHead(200, {
    ...CORS_HEADERS,
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders?.();

  const writeEvent = (data) => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  let ws = null;
  let ended = false;
  let totalTokens = null;

  const keepAlive = setInterval(() => {
    if (!res.writableEnded) res.write(": keep-alive\n\n");
  }, 15000);

  const finish = () => {
    if (ended) return;
    ended = true;
    clearInterval(keepAlive);
    try {
      ws?.close();
    } catch (e) {
      /* ignore */
    }
    if (!res.writableEnded) res.end();
    if (totalTokens != null) {
      console.log(`[chat] 对话结束（模型 ${config.domain}，本次计费约 ${totalTokens} tokens）`);
    } else {
      console.log(`[chat] 对话结束（模型 ${config.domain}）`);
    }
  };

  // 浏览器提前断开（关页面 / 取消请求）时立刻关闭星火连接，避免继续消耗 tokens
  res.on("close", () => {
    if (!res.writableEnded && !ended) {
      clearInterval(keepAlive);
      try {
        ws?.close();
      } catch (e) {
        /* ignore */
      }
      console.log("[chat] 客户端提前断开，已关闭星火连接");
    }
  });

  console.log(
    `[chat] 收到对话请求：消息 ${messages.length} 条，模型 ${config.domain}，工具 ${functions.length} 个`
  );

  try {
    ws = new WebSocket(getSparkAuthUrl(config));
  } catch (error) {
    writeEvent(makeSparkErrorEvent(-1, `连接星火服务失败：${error.message}`));
    finish();
    return;
  }

  ws.addEventListener("open", () => {
    try {
      ws.send(JSON.stringify(sparkParams));
    } catch (error) {
      writeEvent(makeSparkErrorEvent(-1, `发送请求到星火失败：${error.message}`));
      finish();
    }
  });

  ws.addEventListener("message", (event) => {
    let data;
    try {
      const text =
        typeof event.data === "string" ? event.data : Buffer.from(event.data).toString("utf8");
      data = JSON.parse(text);
    } catch (e) {
      return;
    }

    const code = data?.header?.code;
    if (code !== 0) {
      const hint = SPARK_ERROR_HINTS[code];
      const message = `${data?.header?.message || "星火服务返回错误"}${hint ? "；" + hint : ""}`;
      writeEvent(makeSparkErrorEvent(code, message));
      finish();
      return;
    }

    if (data?.payload?.usage?.total_tokens != null) {
      totalTokens = data.payload.usage.total_tokens;
    }

    writeEvent(data);

    // 星火最后一条消息（status=2）到达后，主动结束 SSE 响应
    if (data?.header?.status === 2) finish();
  });

  ws.addEventListener("error", () => {
    writeEvent(
      makeSparkErrorEvent(-1, "连接星火服务失败，请检查网络，以及 .env 中的 SPARK_URL / SPARK_DOMAIN 是否正确")
    );
    finish();
  });

  ws.addEventListener("close", () => finish());
};

/* ---------------- 路由处理 ---------------- */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  // 预检请求
  if (req.method === "OPTIONS") {
    res.writeHead(204, CORS_HEADERS);
    res.end();
    return;
  }

  try {
    // 服务信息
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/api")) {
      sendJson(res, 200, {
        service: SERVICE_NAME,
        version: VERSION,
        status: "ok",
        message: "后端服务运行中",
        endpoints: [
          "GET  /api/health",
          "POST /api/chat",
          "POST /api/generate-image",
        ],
      });
      return;
    }

    // 健康检查
    if (req.method === "GET" && url.pathname === "/api/health") {
      const spark = getSparkConfig();
      sendJson(res, 200, {
        status: "ok",
        service: SERVICE_NAME,
        version: VERSION,
        mode: process.env.IMAGE_API_URL ? "proxy" : "demo",
        chat: {
          configured: Boolean(spark.appid && spark.apiKey && spark.apiSecret),
          domain: spark.domain,
        },
        uptime: Math.round((Date.now() - STARTED_AT) / 1000),
        timestamp: new Date().toISOString(),
        node: process.version,
      });
      return;
    }

    // 聊天代理：SSE 流式转发（密钥在后端签名，前端零密钥）
    if (req.method === "POST" && url.pathname === "/api/chat") {
      const body = await readJsonBody(req, 2 * 1024 * 1024);
      handleChatProxy(req, res, body);
      return;
    }

    // 图片生成
    if (req.method === "POST" && url.pathname === "/api/generate-image") {
      const body = await readJsonBody(req);
      const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
      if (!prompt) {
        sendJson(res, 400, { code: 400, message: "缺少 prompt 参数（图片描述不能为空）" });
        return;
      }

      const clampSize = (value) => {
        const n = Number.parseInt(value, 10);
        if (!Number.isFinite(n)) return 512;
        return Math.min(1024, Math.max(256, n));
      };
      const width = clampSize(body.width);
      const height = clampSize(body.height);

      console.log(`[generate-image] prompt="${prompt.slice(0, 40)}" size=${width}x${height}`);

      if (process.env.IMAGE_API_URL) {
        const result = await proxyGenerateImage({ prompt, width, height });
        sendJson(res, 200, result);
        return;
      }

      // 演示模式：按前端约定的数据结构返回
      const dataUrl = buildDemoImage(prompt, width, height);
      sendJson(res, 200, {
        header: { code: 0, message: "demo mode", status: 2 },
        payload: {
          choices: {
            status: 2,
            text: [{ content: dataUrl }],
          },
        },
      });
      return;
    }

    sendJson(res, 404, { code: 404, message: `接口不存在: ${req.method} ${url.pathname}` });
  } catch (error) {
    const statusCode = error.statusCode || 500;
    console.error("[error]", error.message);
    sendJson(res, statusCode, { code: statusCode, message: error.message || "服务器内部错误" });
  }
});

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.error(`[后端] 端口 ${PORT} 已被占用，请先关闭占用该端口的程序。`);
  } else {
    console.error("[后端] 启动失败:", error.message);
  }
  process.exit(1);
});

server.listen(PORT, () => {
  const spark = getSparkConfig();
  const chatReady = Boolean(spark.appid && spark.apiKey && spark.apiSecret);
  console.log(`[后端] ${SERVICE_NAME} v${VERSION} 已启动`);
  console.log(`[后端] 监听地址: http://localhost:${PORT}`);
  console.log(`[后端] 健康检查: http://localhost:${PORT}/api/health`);
  console.log(
    `[后端] 聊天代理: POST /api/chat（模型 ${spark.domain}，密钥${chatReady ? "已配置，仅保存在后端" : "未配置！请检查 .env"}）`
  );
  console.log(`[后端] 图片生成模式: ${process.env.IMAGE_API_URL ? "代理模式（" + process.env.IMAGE_API_URL + "）" : "本地演示模式"}`);
});

process.on("SIGINT", () => {
  console.log("\n[后端] 收到退出信号，正在关闭...");
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500);
});