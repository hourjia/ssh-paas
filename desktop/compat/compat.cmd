@echo off
chcp 65001 >nul
title OURJIA PAAS（浏览器模式）
setlocal
set "ELECTRON_RUN_AS_NODE=1"
set "APP_DIR=%~dp0"
set "HOST_JS=%APP_DIR%resources\app\browser-host.js"

if not exist "%HOST_JS%" (
  echo 找不到 %HOST_JS%
  echo 安装可能不完整，请重新安装。
  pause
  exit /b 1
)

"%APP_DIR%OURJIA PAAS.exe" "%HOST_JS%"
if errorlevel 1 pause
endlocal
