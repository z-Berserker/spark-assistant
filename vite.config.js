import { defineConfig } from "vite";

// 前端不再直接访问星火，也不直接跨域请求后端：
// 统一走同源 /api/*，由 Vite 开发服务器（或生产环境的 Nginx）转发到本机后端 3000 端口。
const apiProxy = {
  "/api": {
    target: "http://127.0.0.1:3000",
    changeOrigin: true,
  },
};

export default defineConfig({
  base: "./",
  server: {
    host: "0.0.0.0", //ip地址
    port: 8080, // 设置服务启动端口号
    // 默认自动打开浏览器；从控制台启动时由控制台页面提供"打开前端"入口，避免重复弹窗
    open: process.env.VITE_NO_OPEN !== "1",
    strictPort: true, // 端口被占用时直接报错，而不是悄悄换端口
    proxy: apiProxy,
  },
  preview: {
    proxy: apiProxy,
  },
});