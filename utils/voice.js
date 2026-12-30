/**
 * 语音能力封装（浏览器原生 Web Speech API，无需第三方依赖）
 * ------------------------------------------------------------
 * · 语音识别：SpeechRecognition / webkitSpeechRecognition（Chrome / Edge / Safari 可用）
 * · 语音合成：speechSynthesis（朗读助手回复）
 * · 注意：语音识别要求「安全上下文」——http://localhost 或 https 可正常使用，
 *         用局域网 IP 的 http 打开时浏览器会禁用麦克风。
 */

const SpeechRecognition =
  typeof window !== "undefined"
    ? window.SpeechRecognition || window.webkitSpeechRecognition
    : undefined;

export const isRecognitionSupported = Boolean(SpeechRecognition);
export const isSynthesisSupported =
  typeof window !== "undefined" && "speechSynthesis" in window;

/**
 * 创建语音识别器
 * @param {Object} handlers
 * @param {Function} handlers.onStart  开始聆听
 * @param {Function} handlers.onInterim (实时文本, 是否为最终结果) 识别过程中的临时结果
 * @param {Function} handlers.onFinal   (最终文本)
 * @param {Function} handlers.onError   (错误码)
 * @param {Function} handlers.onEnd     (最终文本, 错误码)
 */
export const createRecognizer = (handlers = {}) => {
  if (!SpeechRecognition) return null;

  const recognition = new SpeechRecognition();
  recognition.lang = "zh-CN";
  recognition.continuous = false;
  recognition.interimResults = true;
  recognition.maxAlternatives = 1;

  let finalText = "";
  let lastError = "";

  recognition.onstart = () => handlers.onStart?.();

  recognition.onresult = (event) => {
    let interim = "";
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const result = event.results[i];
      const text = result[0]?.transcript || "";
      if (result.isFinal) {
        finalText += text;
      } else {
        interim += text;
      }
    }
    handlers.onInterim?.(finalText + interim, false);
  };

  recognition.onerror = (event) => {
    lastError = event.error || "unknown";
    // 用户主动停止（abort）不算错误
    if (lastError !== "aborted") handlers.onError?.(lastError);
  };

  recognition.onend = () => {
    const text = finalText.trim();
    handlers.onFinal?.(text);
    handlers.onEnd?.(text, lastError);
    finalText = "";
    lastError = "";
  };

  return {
    start() {
      finalText = "";
      lastError = "";
      recognition.start();
    },
    /** 正常结束：已说的话仍会作为最终结果返回 */
    stop() {
      recognition.stop();
    },
    /** 立即放弃：不返回结果 */
    abort() {
      recognition.abort();
    },
  };
};

/* ---------------- 语音合成（TTS） ---------------- */

let cachedVoices = [];

const loadVoices = () => {
  if (!isSynthesisSupported) return;
  const voices = window.speechSynthesis.getVoices();
  if (voices.length) cachedVoices = voices;
};

if (isSynthesisSupported) {
  loadVoices();
  window.speechSynthesis.addEventListener?.("voiceschanged", loadVoices);
}

/** 优先挑选中文（普通话）音色 */
const pickChineseVoice = () => {
  const voices = cachedVoices.length ? cachedVoices : window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  const zhVoices = voices.filter((v) => /^zh[-_]CN/i.test(v.lang) || /^zh/i.test(v.lang));
  if (!zhVoices.length) return null;
  const preferred = ["Xiaoxiao", "Xiaoyi", "Yunxi", "Huihui", "Yaoyao", "Google 普通话", "Tingting"];
  return (
    zhVoices.find((v) => preferred.some((name) => v.name.includes(name))) || zhVoices[0]
  );
};

/** 把长文本切成短句，规避浏览器对单条语音过长的截断 */
const splitText = (text, maxLen = 110) => {
  const sentences = text.match(/[^。！？!?；;\n]+[。！？!?；;]?/g) || [text];
  const chunks = [];
  let current = "";
  for (const sentence of sentences) {
    if ((current + sentence).length > maxLen && current) {
      chunks.push(current);
      current = "";
    }
    current += sentence;
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
};

/**
 * 朗读一段文本
 * @param {string} text
 * @param {Object} options { rate, pitch, onStart, onEnd }
 * @returns {boolean} 是否成功发起朗读
 */
export const speak = (text, { rate = 1.05, pitch = 1, onStart, onEnd } = {}) => {
  if (!isSynthesisSupported || !text || !text.trim()) return false;
  window.speechSynthesis.cancel();

  const chunks = splitText(text.trim());
  chunks.forEach((chunk, index) => {
    const utterance = new SpeechSynthesisUtterance(chunk);
    utterance.lang = "zh-CN";
    utterance.rate = rate;
    utterance.pitch = pitch;
    const voice = pickChineseVoice();
    if (voice) utterance.voice = voice;
    if (index === 0 && onStart) utterance.onstart = onStart;
    if (index === chunks.length - 1 && onEnd) utterance.onend = onEnd;
    window.speechSynthesis.speak(utterance);
  });
  return true;
};

/** 停止朗读 */
export const stopSpeaking = () => {
  if (isSynthesisSupported) window.speechSynthesis.cancel();
};

/**
 * 把 Markdown 回答转成适合朗读的纯文本：
 * 代码块、图片链接、Markdown 符号都去掉，避免把符号和代码念出来
 */
export const toSpeakableText = (content = "") => {
  if (typeof content !== "string") return "";
  if (content.startsWith("data:image/")) return "图片已经生成，请查看屏幕。";

  let text = content
    .replace(/```[\s\S]*?```/g, "，代码部分已经显示在屏幕上，") // 代码块
    .replace(/`([^`]+)`/g, "$1") // 行内代码
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1") // 图片
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1") // 链接
    .replace(/^#{1,6}\s+/gm, "") // 标题
    .replace(/^\s*[-*+]\s+/gm, "") // 无序列表
    .replace(/^\s*\d+\.\s+/gm, "") // 有序列表
    .replace(/^\s*>\s?/gm, "") // 引用
    .replace(/[*_~|]/g, "") // 强调符号
    .replace(/\n{2,}/g, "。")
    .replace(/\s+/g, " ")
    .replace(/。{2,}/g, "。")
    .trim();

  if (text.length > 600) text = text.slice(0, 600) + "。其余内容请查看屏幕。";
  return text;
};