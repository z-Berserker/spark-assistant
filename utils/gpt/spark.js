/**
 * 星火对话客户端（前端）
 * ------------------------------------------------------------
 * 改造说明：前端不再持有任何 API Key，也不再直连讯飞星火。
 *   · 请求统一发往同源 /api/chat（Vite 代理 → 本机后端 server/index.js）
 *   · 后端负责读取 .env 中的 SPARK_* 密钥、HMAC 签名并连接星火 WebSocket
 *   · 后端把星火的流式消息通过 SSE（text/event-stream）原样转发回来
 */

import Functions from "../functions";

const CHAT_ENDPOINT = "/api/chat";

/**
 * 组装请求体
 * @param {Array} textList [{ role, content }, ...] 历史对话 + 最新问题
 * @returns {{ messages: Array, functions: Array }}
 */
export const getChatRequest = (textList) => ({
  messages: textList,
  // 只序列化函数声明（name / description / parameters），handler 是前端本地函数不传给后端
  functions: Functions.getFunctions().map(({ name, description, parameters }) => ({
    name,
    description,
    parameters,
  })),
});

/**
 * 发起流式对话
 * @param {Object} options
 * @param {Object} options.payload  getChatRequest 的返回值
 * @param {Function} options.onMessage (data) => void | Promise  每收到一条星火原始消息调用一次（按顺序 await）
 * @param {Function} options.onClose  流正常结束 / 被主动关闭时调用一次
 * @param {Function} options.onError  (error) => void  发生错误时调用一次（不会同时调用 onClose）
 * @returns {{ close: Function }} 调用 close() 可主动中止本次请求
 */
export const streamChat = ({ payload, onMessage, onClose, onError }) => {
  const controller = new AbortController();
  let closedByUser = false;
  let notified = false;

  const notifyClose = () => {
    if (notified) return;
    notified = true;
    onClose?.();
  };
  const notifyError = (error) => {
    if (notified) return;
    notified = true;
    onError?.(error);
  };

  const close = () => {
    closedByUser = true;
    controller.abort();
  };

  (async () => {
    try {
      const res = await fetch(CHAT_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!res.ok) {
        let message = "";
        try {
          const data = await res.json();
          message = data?.message || "";
        } catch (e) {
          /* 非 JSON 响应 */
        }
        if (!message) {
          if ([500, 502, 503, 504].includes(res.status)) {
            message = "后端服务未启动或不可用，请先在「启动控制台」中启动后端";
          } else {
            message = `请求失败（${res.status}）`;
          }
        }
        notifyError(new Error(message));
        return;
      }

      if (!res.body) {
        notifyError(new Error("当前浏览器不支持流式读取"));
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";

      const handleEvent = async (rawEvent) => {
        const dataLines = rawEvent
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart());
        if (!dataLines.length) return;

        const dataText = dataLines.join("\n");
        if (!dataText || dataText === "[DONE]") return;

        let data;
        try {
          data = JSON.parse(dataText);
        } catch (e) {
          console.warn("流式消息解析失败:", e);
          return;
        }
        try {
          await onMessage?.(data);
        } catch (e) {
          console.error("处理流式消息出错:", e);
        }
      };

      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let boundary;
        while ((boundary = buffer.indexOf("\n\n")) !== -1) {
          const rawEvent = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          await handleEvent(rawEvent);
        }
      }
      // 处理流结束时缓冲区里可能残留的最后一条事件
      buffer += decoder.decode();
      if (buffer.trim()) await handleEvent(buffer);

      notifyClose();
    } catch (error) {
      if (closedByUser || error?.name === "AbortError") {
        notifyClose();
        return;
      }
      notifyError(
        new Error(
          error?.message?.includes("fetch") || error?.name === "TypeError"
            ? "无法连接后端服务，请先在「启动控制台」中启动后端"
            : error?.message || "网络异常"
        )
      );
    }
  })();

  return { close };
};