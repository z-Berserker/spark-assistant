/**
 * 星火小助手 · 启动控制台（服务端）
 * ------------------------------------------------------------
 * 作用：一个本地控制面板，可以一键启动 / 停止 / 重启：
 *   · 后端服务  server/index.js   → http://localhost:3000
 *   · 前端页面  Vite 开发服务器    → http://localhost:8080
 * 并实时显示两个进程的运行状态与日志。
 *
 * 启动方式：双击项目根目录的「启动控制台.bat」，或执行 npm run console
 * 控制台地址：http://localhost:9000
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { spawn, execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PUBLIC_DIR = path.join(__dirname, "public");
const CONSOLE_PORT = Number(process.env.CONSOLE_PORT || 9000);
const MAX_LOG_LINES = 400;

/* ---------------- 服务定义 ---------------- */

const services = {
  backend: {
    key: "backend",
    name: "后端服务",
    desc: "Node HTTP · 健康检查 + 图片生成接口",
    port: 3000,
    url: "http://localhost:3000",
    probeUrl: "http://127.0.0.1:3000/api/health",
    child: null,
    pid: null,
    status: "stopped", // stopped | starting | running | stopping | exited
    online: false,
    exitCode: null,
    startedAt: null,
    manualStop: false,
    health: null,
    buf: "",
    seq: 0,
    logs: [],
  },
  frontend: {
    key: "frontend",
    name: "前端页面",
    desc: "Vite 开发服务器 · 热更新",
    port: 8080,
    url: "http://localhost:8080",
    probeUrl: "http://127.0.0.1:8080/",
    child: null,
    pid: null,
    status: "stopped",
    online: false,
    exitCode: null,
    startedAt: null,
    manualStop: false,
    health: null,
    buf: "",
    seq: 0,
    logs: [],
  },
};

/* ---------------- 工具函数 ---------------- */

const stripAnsi = (str) => str.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

const pushLog = (svc, text, stream = "stdout") => {
  svc.seq += 1;
  svc.logs.push({ seq: svc.seq, text, stream, time: Date.now() });
  if (svc.logs.length > MAX_LOG_LINES) svc.logs.splice(0, svc.logs.length - MAX_LOG_LINES);
};

const handleOutput = (svc, chunk, stream) => {
  svc.buf += chunk.toString("utf8");
  const parts = svc.buf.split(/\r?\n/);
  svc.buf = parts.pop() || "";
  for (const part of parts) {
    const line = stripAnsi(part).replace(/\r/g, "").trimEnd();
    if (line) pushLog(svc, line, stream);
  }
};

const flushBuf = (svc) => {
  if (svc.buf.trim()) {
    const line = stripAnsi(svc.buf).replace(/\r/g, "").trim();
    if (line) pushLog(svc, line, "stdout");
  }
  svc.buf = "";
};

const httpError = (statusCode, message) => Object.assign(new Error(message), { statusCode });

const isPortInUse = (port) =>
  new Promise((resolve) => {
    const socket = net.connect({ port, host: "127.0.0.1" });
    const done = (result) => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(500);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const waitFor = async (condition, timeout = 3000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (condition()) return true;
    await sleep(80);
  }
  return condition();
};

/** 结束进程及其子进程（Windows 用 taskkill /T，类 Unix 用进程组） */
const killTree = (pid) =>
  new Promise((resolve) => {
    if (!pid) return resolve();
    if (process.platform === "win32") {
      execFile("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }, () => resolve());
    } else {
      try {
        process.kill(pid, "SIGTERM");
      } catch (e) {
        /* 进程可能已退出 */
      }
      resolve();
    }
  });

/* ---------------- 启动 / 停止 / 重启 ---------------- */

const getLaunchCommand = (key) => {
  if (key === "backend") {
    return {
      command: process.execPath,
      args: [path.join(ROOT, "server", "index.js")],
      env: { ...process.env, PORT: "3000" },
    };
  }
  const viteBin = path.join(ROOT, "node_modules", "vite", "bin", "vite.js");
  if (!fs.existsSync(viteBin)) {
    throw httpError(500, "未找到 Vite 依赖，请先在项目目录执行 npm install");
  }
  return {
    command: process.execPath,
    args: [viteBin, "--port", "8080", "--strictPort"],
    env: {
      ...process.env,
      VITE_NO_OPEN: "1", // 由控制台页面提供"打开前端"按钮，避免 vite 自己弹浏览器
      FORCE_COLOR: "0",
    },
  };
};

const startService = async (key) => {
  const svc = services[key];
  if (!svc) throw httpError(400, `未知服务: ${key}`);

  if (svc.child) {
    return { key, ok: true, already: true, message: `${svc.name}已经在运行中` };
  }

  if (await isPortInUse(svc.port)) {
    throw httpError(
      409,
      `端口 ${svc.port} 已被占用：${svc.name}可能已经在运行，可直接访问 ${svc.url}；若被其他程序占用，请先关闭该程序`
    );
  }

  const { command, args, env } = getLaunchCommand(key);
  pushLog(svc, `[控制台] 正在启动${svc.name}...`, "system");

  const child = spawn(command, args, {
    cwd: ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  svc.child = child;
  svc.pid = child.pid ?? null;
  svc.status = "starting";
  svc.online = false;
  svc.exitCode = null;
  svc.startedAt = Date.now();
  svc.manualStop = false;
  svc.health = null;
  svc.buf = "";

  child.stdout.on("data", (chunk) => handleOutput(svc, chunk, "stdout"));
  child.stderr.on("data", (chunk) => handleOutput(svc, chunk, "stderr"));

  child.on("error", (error) => {
    pushLog(svc, `[控制台] ${svc.name}启动失败: ${error.message}`, "system");
    svc.child = null;
    svc.pid = null;
    svc.status = "exited";
    svc.exitCode = -1;
    svc.online = false;
  });

  child.on("close", (code) => {
    flushBuf(svc);
    if (svc.child === child) {
      svc.child = null;
      svc.pid = null;
    }
    svc.online = false;
    svc.health = null;
    svc.exitCode = code;
    if (svc.manualStop) {
      svc.status = "stopped";
      pushLog(svc, `[控制台] ${svc.name}已停止`, "system");
    } else {
      svc.status = "exited";
      pushLog(svc, `[控制台] ${svc.name}进程已退出（退出码 ${code}）`, "system");
    }
    svc.manualStop = false;
  });

  return { key, ok: true, message: `${svc.name}正在启动` };
};

const stopService = async (key) => {
  const svc = services[key];
  if (!svc) throw httpError(400, `未知服务: ${key}`);

  if (!svc.child) {
    if (svc.status !== "stopped") svc.status = "stopped";
    svc.online = false;
    svc.health = null;
    return { key, ok: true, message: `${svc.name}当前未在运行` };
  }

  svc.manualStop = true;
  svc.status = "stopping";
  const pid = svc.pid;
  pushLog(svc, `[控制台] 正在停止${svc.name}（PID ${pid}）...`, "system");

  await killTree(pid);
  await waitFor(() => !svc.child, 3000);

  if (svc.child) {
    // 极端情况：进程未按时退出，强制清理状态
    svc.child = null;
    svc.pid = null;
    svc.online = false;
    svc.status = "stopped";
    svc.manualStop = false;
  }
  return { key, ok: true, message: `${svc.name}已停止` };
};

const restartService = async (key) => {
  await stopService(key);
  await sleep(250);
  return startService(key);
};

const expandTarget = (target) => {
  if (target === "all") return ["backend", "frontend"];
  if (target === "backend" || target === "frontend") return [target];
  throw httpError(400, `无效的 target: ${target}`);
};

/* ---------------- 状态探测 ---------------- */

const probeService = async (svc) => {
  if (svc.status !== "running" && svc.status !== "starting") {
    svc.online = false;
    return;
  }
  try {
    const res = await fetch(svc.probeUrl, { signal: AbortSignal.timeout(800) });
    svc.online = res.ok;
    if (svc.online && svc.status === "starting") svc.status = "running";
    if (svc.key === "backend" && res.ok) {
      try {
        svc.health = await res.json();
      } catch (e) {
        /* ignore */
      }
    }
  } catch (e) {
    svc.online = false;
    if (svc.key === "backend") svc.health = null;
  }
};

const snapshot = () => {
  const result = { ok: true, now: Date.now(), consolePort: CONSOLE_PORT, services: {} };
  for (const svc of Object.values(services)) {
    result.services[svc.key] = {
      key: svc.key,
      name: svc.name,
      desc: svc.desc,
      port: svc.port,
      url: svc.url,
      status: svc.status,
      online: svc.online,
      pid: svc.pid,
      exitCode: svc.exitCode,
      uptime:
        svc.child && svc.startedAt ? Math.max(0, Math.floor((Date.now() - svc.startedAt) / 1000)) : 0,
      health: svc.health,
    };
  }
  return result;
};

// 后台轮询探测，保证前端拿到的状态足够新鲜
setInterval(async () => {
  await Promise.all(Object.values(services).map(probeService));
}, 1000);

/* ---------------- HTTP 服务 ---------------- */

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const sendJson = (res, statusCode, data) => {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(data));
};

const readJsonBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(httpError(400, "请求体不是合法的 JSON"));
      }
    });
    req.on("error", reject);
  });

const serveStatic = (res, pathname) => {
  let filePath;
  if (pathname === "/spark.png") {
    filePath = path.join(ROOT, "public", "spark.png");
  } else {
    const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    filePath = path.join(PUBLIC_DIR, relative);
  }
  const resolved = path.resolve(filePath);
  const allowedPrefix =
    resolved === path.join(ROOT, "public", "spark.png") || resolved.startsWith(PUBLIC_DIR + path.sep);
  if (!allowedPrefix) {
    res.writeHead(403);
    return res.end("Forbidden");
  }
  fs.readFile(resolved, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("404 Not Found");
    }
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(resolved)] || "application/octet-stream",
      "Cache-Control": "no-store",
    });
    res.end(data);
  });
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const { pathname } = url;

  try {
    if (req.method === "GET" && pathname === "/api/status") {
      await Promise.all(Object.values(services).map(probeService));
      sendJson(res, 200, snapshot());
      return;
    }

    if (req.method === "GET" && pathname === "/api/logs") {
      const target = url.searchParams.get("target") || "backend";
      const svc = services[target];
      if (!svc) {
        sendJson(res, 400, { ok: false, message: `未知服务: ${target}` });
        return;
      }
      const after = Number(url.searchParams.get("after") || 0);
      const lines = svc.logs.filter((l) => l.seq > after);
      sendJson(res, 200, { ok: true, target, lines, lastSeq: svc.seq });
      return;
    }

    if (req.method === "POST" && ["/api/start", "/api/stop", "/api/restart"].includes(pathname)) {
      const body = await readJsonBody(req);
      const targets = expandTarget(body.target || "all");
      const action = pathname.split("/").pop();
      const handler = { start: startService, stop: stopService, restart: restartService }[action];

      const results = [];
      for (const key of targets) {
        try {
          results.push(await handler(key));
        } catch (error) {
          results.push({ key, ok: false, message: error.message || "操作失败" });
        }
      }
      const ok = results.every((r) => r.ok);
      sendJson(res, 200, {
        ok,
        results,
        message: results.map((r) => r.message).join("；"),
      });
      return;
    }

    if (req.method === "GET") {
      serveStatic(res, pathname);
      return;
    }

    sendJson(res, 404, { ok: false, message: "接口不存在" });
  } catch (error) {
    const statusCode = error.statusCode || 500;
    sendJson(res, statusCode, { ok: false, message: error.message || "服务器内部错误" });
  }
});

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.error(`[控制台] 端口 ${CONSOLE_PORT} 已被占用：控制台可能已经在运行，请直接访问 http://localhost:${CONSOLE_PORT}`);
  } else {
    console.error("[控制台] 启动失败:", error.message);
  }
  process.exit(1);
});

server.listen(CONSOLE_PORT, () => {
  console.log("========================================================");
  console.log("  星火小助手 · 启动控制台");
  console.log(`  控制台界面：http://localhost:${CONSOLE_PORT}`);
  console.log("  在浏览器中点击按钮即可启动 / 停止 后端与前端");
  console.log("  按 Ctrl+C 退出控制台（会自动结束已启动的服务）");
  console.log("========================================================");

  // 自动用默认浏览器打开控制台页面（测试时可设 CONSOLE_NO_OPEN=1 关闭）
  if (process.env.CONSOLE_NO_OPEN !== "1") {
    const url = `http://localhost:${CONSOLE_PORT}`;
    try {
      if (process.platform === "win32") {
        spawn("cmd.exe", ["/c", "start", "", url], { stdio: "ignore", windowsHide: true });
      } else if (process.platform === "darwin") {
        spawn("open", [url], { stdio: "ignore" });
      }
    } catch (e) {
      /* 打不开浏览器不影响控制台本身 */
    }
  }
});

/* ---------------- 退出清理 ---------------- */

let shuttingDown = false;
const shutdown = async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log("\n[控制台] 正在关闭已启动的服务...");
  await Promise.all(Object.values(services).map((svc) => stopService(svc.key).catch(() => {})));
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);