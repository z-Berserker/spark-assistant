/* ============================================================
   星火小助手 · 启动控制台前端逻辑
   轮询 /api/status 与 /api/logs，按钮调用 /api/start | /api/stop | /api/restart
   ============================================================ */

const state = {
  services: {},
  activeTab: "backend",
  lastSeq: { backend: 0, frontend: 0 },
  logs: { backend: [], frontend: [] },
  busy: new Set(),
  consoleOnline: true,
};

const STATUS_TEXT = {
  stopped: "已停止",
  starting: "启动中",
  running: "运行中",
  stopping: "停止中",
  exited: "已退出",
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const cardEls = {};
$$(".card[data-svc]").forEach((card) => {
  cardEls[card.dataset.svc] = card;
});

const btnStartAll = $("#btnStartAll");
const btnStopAll = $("#btnStopAll");
const hintEl = $("#hint");
const logView = $("#logView");
const autoScrollEl = $("#autoScroll");
const toastEl = $("#toast");
const tabEls = $$(".tab");

/* ---------------- 小工具 ---------------- */

let toastTimer = null;
const toast = (message, ok = true) => {
  toastEl.textContent = message;
  toastEl.classList.toggle("error", !ok);
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("show"), 2800);
};

const formatTime = (timestamp) => {
  const d = new Date(timestamp || Date.now());
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

const formatUptime = (seconds) => {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分 ${s % 60} 秒`;
  const h = Math.floor(m / 60);
  return `${h} 时 ${m % 60} 分`;
};

const isAlive = (status) => ["starting", "running", "stopping"].includes(status);

/* ---------------- 渲染 ---------------- */

const renderService = (key) => {
  const svc = state.services[key];
  const card = cardEls[key];
  if (!svc || !card) return;

  ["stopped", "starting", "running", "stopping", "exited"].forEach((s) =>
    card.classList.remove(`status-${s}`)
  );
  card.classList.add(`status-${svc.status}`);

  $('[data-role="badge"]', card).textContent = STATUS_TEXT[svc.status] || svc.status;
  $('[data-role="pid"]', card).textContent = svc.pid ?? "—";
  $('[data-role="uptime"]', card).textContent = svc.uptime ? formatUptime(svc.uptime) : "—";

  const extraEl = $('[data-role="extra"]', card);
  if (key === "backend") {
    if (isAlive(svc.status) && svc.health) {
      const modeText = svc.health.mode === "proxy" ? "真实模型代理" : "本地演示模式";
      extraEl.textContent = `${svc.health.service} v${svc.health.version} · ${modeText}`;
    } else if (isAlive(svc.status) && !svc.online) {
      extraEl.textContent = "等待健康检查响应…";
    } else {
      extraEl.textContent = "—";
    }
  } else {
    if (svc.status === "running") {
      extraEl.textContent = svc.online ? "页面可访问，已就绪" : "进程在运行，端口未响应";
    } else if (svc.status === "starting") {
      extraEl.textContent = "等待端口就绪…";
    } else if (svc.status === "exited") {
      extraEl.textContent = `异常退出（退出码 ${svc.exitCode ?? "?"}）`;
    } else {
      extraEl.textContent = "—";
    }
  }
};

const updateButtons = () => {
  const allBusy = state.busy.has("all");
  const anyAlive = Object.values(state.services).some((s) => isAlive(s.status));

  btnStartAll.disabled = state.busy.size > 0;
  btnStopAll.disabled = state.busy.size > 0 || !anyAlive;

  for (const key of Object.keys(cardEls)) {
    const svc = state.services[key];
    const card = cardEls[key];
    const busy = allBusy || state.busy.has(key);
    const alive = svc ? isAlive(svc.status) : false;
    const startBtn = $('[data-action="start"]', card);
    const stopBtn = $('[data-action="stop"]', card);
    const restartBtn = $('[data-action="restart"]', card);
    startBtn.disabled = busy || alive;
    stopBtn.disabled = busy || !alive;
    restartBtn.disabled = busy || !alive;
  }
};

const renderSummary = () => {
  for (const key of ["backend", "frontend"]) {
    const svc = state.services[key];
    const dot = $(`#dot-${key}`);
    const textEl = $(`#sum-${key}`);
    if (!svc) continue;

    dot.className = "dot";
    if (svc.status === "running") {
      dot.classList.add(svc.online ? "on" : "warn");
      textEl.textContent = svc.online ? "运行中" : "运行中（端口未响应）";
    } else if (svc.status === "starting" || svc.status === "stopping") {
      dot.classList.add("warn");
      textEl.textContent = STATUS_TEXT[svc.status] + "…";
    } else if (svc.status === "exited") {
      dot.classList.add("err");
      textEl.textContent = `已退出（${svc.exitCode ?? "?"}）`;
    } else {
      textEl.textContent = "已停止";
    }
  }

  const backend = state.services.backend;
  const frontend = state.services.frontend;
  let hint = "点击「一键启动全部」，启动完成后点击前端卡片上的「打开前端 ↗」即可使用";

  if (!state.consoleOnline) {
    hint = "⚠ 控制台服务已断开：请确认控制台窗口仍在运行，然后刷新本页面";
  } else if (backend?.status === "exited" || frontend?.status === "exited") {
    hint = "有服务异常退出：请查看下方对应日志定位原因（常见原因：端口被占用）";
  } else if (backend && frontend && backend.status === "running" && frontend.status === "running") {
    hint = "全部就绪：点击前端卡片的「打开前端 ↗」开始对话；后端图片生成接口已可用";
  } else if (backend && frontend && (isAlive(backend.status) || isAlive(frontend.status))) {
    hint = "正在启动服务，请稍候（首次启动 Vite 约需 1–3 秒）…";
  } else if (frontend?.status === "running") {
    hint = "前端已就绪：点击「打开前端 ↗」开始使用";
  }
  hintEl.textContent = hint;
};

const renderAll = () => {
  renderService("backend");
  renderService("frontend");
  renderSummary();
  updateButtons();
};

/* ---------------- 日志 ---------------- */

const renderLog = () => {
  const target = state.activeTab;
  const lines = state.logs[target];
  const prevScroll = logView.scrollTop;

  logView.textContent = "";

  if (!lines.length) {
    const empty = document.createElement("span");
    empty.className = "log-empty";
    empty.textContent = `[${target === "backend" ? "后端" : "前端"}] 暂无日志，启动服务后这里会实时显示输出…`;
    logView.appendChild(empty);
    return;
  }

  const frag = document.createDocumentFragment();
  for (const line of lines) {
    const row = document.createElement("span");
    row.className = `log-line ${line.stream || "stdout"}`;
    const ts = document.createElement("span");
    ts.className = "ts";
    ts.textContent = formatTime(line.time);
    row.append(ts, document.createTextNode(line.text));
    frag.appendChild(row);
  }
  logView.appendChild(frag);

  if (autoScrollEl.checked) {
    logView.scrollTop = logView.scrollHeight;
  } else {
    logView.scrollTop = prevScroll;
  }
};

let logFetching = false;
const fetchLogs = async () => {
  if (logFetching) return;
  logFetching = true;
  const target = state.activeTab;
  try {
    const res = await fetch(`/api/logs?target=${target}&after=${state.lastSeq[target]}`);
    if (!res.ok) return;
    const data = await res.json();
    if (Array.isArray(data.lines) && data.lines.length) {
      state.logs[target].push(...data.lines);
      const overflow = state.logs[target].length - 600;
      if (overflow > 0) state.logs[target].splice(0, overflow);
      if (target === state.activeTab) renderLog();
    }
    if (typeof data.lastSeq === "number") {
      state.lastSeq[target] = Math.max(state.lastSeq[target], data.lastSeq);
    }
  } catch (e) {
    /* 控制台服务断开时静默，状态轮询会提示 */
  } finally {
    logFetching = false;
  }
};

const switchTab = (target) => {
  if (target !== "backend" && target !== "frontend") return;
  state.activeTab = target;
  tabEls.forEach((tab) => tab.classList.toggle("active", tab.dataset.tab === target));
  renderLog();
  fetchLogs();
};

/* ---------------- 状态轮询 ---------------- */

let statusFetching = false;
const pollStatus = async () => {
  if (statusFetching) return;
  statusFetching = true;
  try {
    const res = await fetch("/api/status", { cache: "no-store" });
    if (!res.ok) throw new Error("status failed");
    const data = await res.json();
    state.consoleOnline = true;
    if (data.services) {
      state.services = data.services;
      renderAll();
    }
  } catch (e) {
    state.consoleOnline = false;
    hintEl.textContent = "⚠ 控制台服务已断开：请确认控制台窗口仍在运行，然后刷新本页面";
    btnStartAll.disabled = true;
    btnStopAll.disabled = true;
  } finally {
    statusFetching = false;
  }
};

/* ---------------- 操作 ---------------- */

const doAction = async (action, target) => {
  if (state.busy.size > 0) return;
  state.busy.add(target);
  updateButtons();

  if (target === "backend" || target === "frontend") {
    if (action === "start" || action === "restart") switchTab(target);
  }

  try {
    const res = await fetch(`/api/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target }),
    });
    const data = await res.json();
    toast(data.message || (data.ok ? "操作完成" : "操作失败"), data.ok !== false);
  } catch (e) {
    toast("无法连接控制台服务，请确认控制台窗口仍在运行", false);
  } finally {
    state.busy.delete(target);
    await pollStatus();
    updateButtons();
    fetchLogs();
  }
};

/* ---------------- 事件绑定 ---------------- */

btnStartAll.addEventListener("click", () => doAction("start", "all"));
btnStopAll.addEventListener("click", () => doAction("stop", "all"));

Object.values(cardEls).forEach((card) => {
  card.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-action]");
    if (!btn || btn.disabled) return;
    doAction(btn.dataset.action, card.dataset.svc);
  });
});

tabEls.forEach((tab) => {
  tab.addEventListener("click", () => switchTab(tab.dataset.tab));
});

autoScrollEl.addEventListener("change", () => {
  if (autoScrollEl.checked) logView.scrollTop = logView.scrollHeight;
});

$("#clearLog").addEventListener("click", () => {
  state.logs[state.activeTab] = [];
  renderLog();
});

/* ---------------- 启动 ---------------- */

renderLog();
updateButtons();
pollStatus();
fetchLogs();
setInterval(pollStatus, 1200);
setInterval(fetchLogs, 700);