@echo off
chcp 65001 >nul
title 星火小助手 · 启动控制台
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未检测到 Node.js，请先安装 Node.js 后再启动。
  echo 下载地址: https://nodejs.org/
  pause
  exit /b 1
)

echo 正在启动控制台，浏览器会自动打开 http://localhost:9000 ...
echo 提示：关闭本窗口前请先在控制台页面点击「全部停止」，或直接关闭本窗口。
echo.
node "console\controller.js"
if errorlevel 1 pause