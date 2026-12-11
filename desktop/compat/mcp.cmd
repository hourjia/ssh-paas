@echo off
chcp 65001 >nul
rem OURJIA PAAS 的 MCP 服务端（stdio）。用安装包内置的 Node 运行，不需要另装 Node。
rem 一般由 MCP 客户端直接拉起本文件；手动运行时不会有输出，属正常现象。
setlocal
set "ELECTRON_RUN_AS_NODE=1"
set "APP_DIR=%~dp0"
set "MCP_JS=%APP_DIR%resources\app\mcp\index.js"

if not exist "%MCP_JS%" (
  echo 找不到 %MCP_JS%
  exit /b 1
)

"%APP_DIR%OURJIA PAAS.exe" "%MCP_JS%" %*
endlocal
