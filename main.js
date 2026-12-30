import { getChatRequest, streamChat } from "./utils/gpt/spark";
import { parseContent } from "./utils/style/beautiful";
import * as ChatHistory from "./utils/storage";
import Functions from "./utils/functions/index";
import { initTheme } from "./utils/theme";
import {
  isRecognitionSupported,
  isSynthesisSupported,
  createRecognizer,
  speak,
  stopSpeaking,
  toSpeakableText,
} from "./utils/voice";

/* ---------------- DOM 引用 ---------------- */
const questionInput = document.querySelector("#question");
const sendMsgBtn = document.querySelector("#sendBtn");
const result = document.querySelector("#result");
const results = document.querySelector("#results");
const clearBtn = document.querySelector("#clearBtn");
const micBtn = document.querySelector("#micBtn");
const ttsBtn = document.querySelector("#ttsBtn");
const voiceStatus = document.querySelector("#voiceStatus");
const toast = document.querySelector("#toast");

/* ---------------- 全局状态 ---------------- */
let isSending = false;
let isListening = false;
let textBeforeListening = "";

/* ---------------- 轻提示 ---------------- */
let toastTimer = null;
const showToast = (message, duration = 2600) => {
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), duration);
};

/* ---------------- 主题切换 ---------------- */
initTheme();

/* ---------------- 语音播报开关（TTS） ---------------- */
const TTS_KEY = "xh-tts";
let ttsEnabled = false;
try {
  ttsEnabled = localStorage.getItem(TTS_KEY) === "1";
} catch (e) {
  /* ignore */
}

const updateTtsButton = () => {
  ttsBtn.classList.toggle("is-on", ttsEnabled);
  ttsBtn.setAttribute("aria-pressed", String(ttsEnabled));
  ttsBtn.title = ttsEnabled ? "语音播报已开启，点击关闭" : "点击开启：自动朗读助手回复";
};

ttsBtn.addEventListener("click", () => {
  if (!isSynthesisSupported) {
    showToast("当前浏览器不支持语音播报，建议使用 Chrome 或 Edge");
    return;
  }
  ttsEnabled = !ttsEnabled;
  try {
    localStorage.setItem(TTS_KEY, ttsEnabled ? "1" : "0");
  } catch (e) {
    /* ignore */
  }
  if (!ttsEnabled) stopSpeaking();
  updateTtsButton();
  showToast(ttsEnabled ? "语音播报已开启" : "语音播报已关闭");
});
updateTtsButton();

// 朗读助手最终回复（只念正文，不念代码和符号）
const announce = (answer) => {
  if (!ttsEnabled || !isSynthesisSupported || !answer) return;
  const text = toSpeakableText(answer);
  if (text) speak(text);
};

/* ---------------- 清除历史记录 ---------------- */
clearBtn.addEventListener("click", () => {
  const isClear = window.confirm("确定要清除所有聊天记录吗？此操作不可撤销。");
  if (isClear) {
    stopSpeaking();
    if (isListening && recognizer) recognizer.abort();
    ChatHistory.clearChatHistory();
    window.location.reload();
  }
});

/* ---------------- 代码块一键复制（事件委托） ---------------- */
const copyToClipboard = async (text) => {
  // 优先使用现代剪贴板 API
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch (error) {
    /* 权限被拒等情况，继续走下面的兜底方案 */
  }
  // 兜底方案：临时 textarea + execCommand
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  const ok = document.execCommand("copy");
  textarea.remove();
  if (!ok) throw new Error("copy failed");
};

result.addEventListener("click", async (event) => {
  const copyBtn = event.target.closest(".copy-btn");
  if (!copyBtn) return;
  const codeEl = copyBtn.closest(".code-block")?.querySelector("code");
  if (!codeEl) return;
  try {
    await copyToClipboard(codeEl.innerText);
    copyBtn.textContent = "已复制";
    copyBtn.classList.add("copied");
    setTimeout(() => {
      copyBtn.textContent = "复制";
      copyBtn.classList.remove("copied");
    }, 1600);
  } catch (error) {
    showToast("复制失败，请手动选择代码复制");
  }
});

/* ---------------- 语音识别（语音输入聊天） ---------------- */
const ERROR_MESSAGES = {
  "not-allowed": "麦克风权限被拒绝：请点击地址栏左侧的站点图标，允许使用麦克风",
  "service-not-allowed": "浏览器禁止了语音识别服务，请检查站点权限设置",
  "audio-capture": "没有检测到可用的麦克风设备",
  "no-speech": "没有听到您说话，请再试一次",
  network: "语音识别服务连接失败，请检查网络（Chrome / Edge 的识别服务需要联网）",
  "language-not-supported": "当前浏览器不支持中文语音识别",
};

let recognizer = null;

if (isRecognitionSupported) {
  recognizer = createRecognizer({
    onStart() {
      isListening = true;
      micBtn.classList.add("recording");
      micBtn.setAttribute("aria-pressed", "true");
      micBtn.title = "点击结束语音输入";
      voiceStatus.hidden = false;
      stopSpeaking();
    },
    onInterim(text) {
      // 边说边显示识别结果，体验更跟手
      questionInput.value = text;
    },
    onError(error) {
      if (error === "aborted") return;
      showToast(ERROR_MESSAGES[error] || `语音识别出错（${error}），请重试`);
    },
    onEnd(finalText) {
      isListening = false;
      micBtn.classList.remove("recording");
      micBtn.setAttribute("aria-pressed", "false");
      micBtn.title = "语音输入";
      voiceStatus.hidden = true;

      if (finalText) {
        questionInput.value = finalText;
        if (!isSending) sendMsg(); // 说完自动发送
      } else {
        // 用户中途取消或没听清：恢复识别前的输入内容
        questionInput.value = textBeforeListening;
        if (!isSending) questionInput.focus();
      }
    },
  });
} else {
  micBtn.title = "当前浏览器不支持语音识别（推荐 Chrome / Edge）";
}

micBtn.addEventListener("click", () => {
  if (!isRecognitionSupported || !recognizer) {
    showToast("当前浏览器不支持语音识别，建议使用 Chrome 或 Edge 浏览器");
    return;
  }
  if (isSending) {
    showToast("正在等待回复，请稍候再试");
    return;
  }
  if (isListening) {
    recognizer.stop(); // 提前结束：已识别的内容仍会自动发送
    return;
  }
  textBeforeListening = questionInput.value;
  try {
    recognizer.start();
  } catch (error) {
    console.error("语音识别启动失败:", error);
    showToast("语音识别启动失败，请稍后重试");
  }
});

/* ---------------- 发送消息按钮 / 回车 ---------------- */
sendMsgBtn.addEventListener("click", (e) => {
  e.preventDefault();
  sendMsg();
});

questionInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    sendMsg();
  }
});

// 创建加载动画
const createLoadingDots = () => {
  const loadingDiv = document.createElement("div");
  loadingDiv.className = "loading-dots";
  loadingDiv.innerHTML = `
    <div></div>
    <div></div>
    <div></div>
  `;
  return loadingDiv;
};

// 发送消息
const sendMsg = async () => {
  if (isSending) return;

  const inputVal = questionInput.value.trim();
  if (!inputVal) return;

  stopSpeaking();

  // 禁用按钮和输入框
  isSending = true;
  sendMsgBtn.disabled = true;
  questionInput.disabled = true;
  sendMsgBtn.textContent = "发送中...";

  // 保存用户消息
  ChatHistory.addChatMessage("user", inputVal);
  questionInput.value = "";

  // 渲染用户消息
  const userMessageDiv = createMessageDiv("user");
  updateMessageContent(userMessageDiv, inputVal);
  result.appendChild(userMessageDiv);
  scrollToBottom();

  // 创建并显示加载动画
  const assistantMessageDiv = createMessageDiv("assistant");
  const loadingDots = createLoadingDots();
  assistantMessageDiv.querySelector(".content").appendChild(loadingDots);
  result.appendChild(assistantMessageDiv);
  scrollToBottom();

  // 统一的“结束发送”状态复位
  const finishSending = () => {
    isSending = false;
    sendMsgBtn.disabled = false;
    questionInput.disabled = false;
    sendMsgBtn.textContent = "发送";
    if (!isListening) questionInput.focus();
  };

  try {
    // 组装请求并交给后端代理：前端不再接触任何密钥，也不直连星火
    const payload = getChatRequest(ChatHistory.getChatHistory());
    let answer = "";
    let finished = false;
    let request = null;

    const handleMessage = async (data) => {
      const header = data?.header || {};

      if (header.code !== 0) {
        console.error("星火返回错误:", header.code, header.message);
        loadingDots.remove();
        const quotaHint = [10016, 11200, 11201, 11202, 11203].includes(header.code)
          ? "\n\n可能原因：该模型的免费额度已用完、版本未开通或触发流控。请到讯飞开放平台确认剩余 tokens，或在 .env 中更换 SPARK_DOMAIN / SPARK_URL 后重启后端。"
          : "";
        updateMessageContent(
          assistantMessageDiv,
          `抱歉，出现错误：${header.message || "未知错误"}（错误码 ${header.code}）${quotaHint}`
        );
        request?.close();
        return;
      }

      if (data.payload?.choices?.text) {
        answer += data.payload.choices.text[0].content || "";
        if (answer) {
          // 移除加载动画并更新内容
          loadingDots.remove();
          updateMessageContent(assistantMessageDiv, answer);
          scrollToBottom();
        }
      }

      if (header.status === 2 && !finished) {
        finished = true;

        // 处理函数调用
        const functionCall = data?.payload?.choices?.text?.[0]?.function_call;
        if (functionCall) {
          const name = functionCall.name;
          let functionParams = {};
          try {
            functionParams = JSON.parse(functionCall.arguments || "{}");
          } catch (error) {
            console.warn("函数参数解析失败:", error);
          }
          const target = Functions.getFunctionByName(name);

          if (target) {
            // 显示正在处理函数的提示
            updateMessageContent(
              assistantMessageDiv,
              `${answer}${answer ? "\n\n" : ""}⏳ 正在调用工具：${name} ...`
            );
            scrollToBottom();

            try {
              const res = await target.handler(name, functionParams);
              if (res) answer = res;
            } catch (error) {
              answer = `处理 ${name} 请求时出错: ${error.message}`;
            }
          }
        }

        // 保存最终回答
        ChatHistory.addChatMessage("assistant", answer);
        updateMessageContent(assistantMessageDiv, answer);
        scrollToBottom();
        announce(answer);
      }
    };

    request = streamChat({
      payload,
      onMessage: handleMessage,
      onClose: finishSending,
      onError: (error) => {
        console.error("对话请求出错:", error);
        loadingDots.remove();
        updateMessageContent(
          assistantMessageDiv,
          `抱歉，发送消息时出现错误：${error.message || "请重试"}`
        );
        showToast(error.message || "对话请求失败", 3200);
        finishSending();
      },
    });
  } catch (error) {
    console.error("Error:", error);
    loadingDots.remove();
    updateMessageContent(assistantMessageDiv, "抱歉，发送消息时出现错误，请重试。");
    finishSending();
    showToast("发送失败，请确认后端服务已启动");
  }
};

/** 创建消息容器 */
const createMessageDiv = (role) => {
  const messageDiv = document.createElement("div");
  messageDiv.className = `message ${role}-message`;

  const avatar = document.createElement("img");
  avatar.className = "avatar";
  avatar.src = role === "user" ? "./redrun.avif" : "./spark.png";
  avatar.alt = role === "user" ? "用户头像" : "星火助手头像";

  const contentDiv = document.createElement("div");
  contentDiv.className = "content";

  messageDiv.append(avatar, contentDiv);
  return messageDiv;
};

/** 更新消息内容 */
const updateMessageContent = (messageDiv, content) => {
  const contentDiv = messageDiv.querySelector(".content");
  contentDiv.innerHTML = parseContent(content);
};

/** 平滑滚动到底部 */
const scrollToBottom = () => {
  results.scrollTo({
    top: results.scrollHeight,
    behavior: "smooth",
  });
};

// 初始化页面时显示历史消息
const initChatHistory = () => {
  const history = ChatHistory.getChatHistory();
  if (history.length === 0) {
    // 添加欢迎消息
    const welcomeMessage = createMessageDiv("assistant");
    updateMessageContent(
      welcomeMessage,
      "您好！我是星火小助手，可以文字或语音和我聊天。\n点击输入框右侧的麦克风，直接说出你的问题；右上角还能切换主题、开启语音播报。"
    );
    result.appendChild(welcomeMessage);
  } else {
    history.forEach((item) => {
      const messageDiv = createMessageDiv(item.role);
      updateMessageContent(messageDiv, item.content);
      result.appendChild(messageDiv);
    });
  }
  scrollToBottom();
};

// 初始化聊天界面
initChatHistory();

// 自动聚焦输入框
questionInput.focus();