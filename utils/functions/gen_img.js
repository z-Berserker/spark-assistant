export const genImg = async (prompt) => {
  // 走同源 /api（Vite 代理 → 本机后端 3000 端口），由 server/index.js 提供图片生成接口
  const API_URL = "/api/generate-image";

  let response;
  try {
    response = await fetch(API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        prompt,
        width: 512,
        height: 512,
      }),
    });
  } catch (error) {
    throw new Error('无法连接后端服务，请先在"启动控制台"中启动后端');
  }

  if (!response.ok) {
    let message = `请求失败: ${response.status}`;
    try {
      const errData = await response.json();
      if (errData?.message) message = errData.message;
    } catch (e) {
      /* 非 JSON 响应，保留默认提示 */
    }
    throw new Error(message);
  }

  const result = await response.json();
  // 显示AI响应
  if (result.payload?.choices?.text?.[0]?.content) {
    const imageData = result.payload.choices.text[0].content;
    if (imageData.startsWith("data:image/")) {
      return imageData;
    } else {
      return "data:image/png;base64," + imageData;
    }
  }
  throw new Error("后端返回的数据格式异常");
};