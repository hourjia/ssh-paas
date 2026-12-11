// 兼容模式（不开 Electron 窗口）：用安装包内置的 Node 直接跑后端，再用系统默认浏览器打开。
// 用于某些安全软件会拦截 Chromium 初始化的机器 —— 这类机器上 GUI 版本启动即崩，
// 但后端本身完全正常。由同目录的 compat.cmd 以 ELECTRON_RUN_AS_NODE=1 启动本文件。
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { spawn } = require('node:child_process')
const os = require('node:os')

// resources/app/browser-host.js -> resources/app
const APP_ROOT = path.join(__dirname, '..')

// 与 GUI 版保持一致：数据落在 %APPDATA%\OURJIA PAAS\data（发行版不会再被升级覆盖）
const BASE_DIR = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
process.env.OURJIA_DATA_DIR = path.join(BASE_DIR, 'OURJIA PAAS', 'data')
process.env.OURJIA_WEB_DIST = path.join(APP_ROOT, 'web', 'dist')
process.env.HOST = '127.0.0.1'

async function main() {
  const entry = path.join(APP_ROOT, 'server', 'index.js')
  const mod = await import(pathToFileURL(entry).href)
  // 与 GUI 版一致：OURJIA_PORT 可固定端口，被占用则退回随机端口
  const preferred = Number(process.env.OURJIA_PORT) || 0
  let handle
  try {
    handle = await mod.startServer({ port: preferred, host: '127.0.0.1' })
  } catch (err) {
    if (preferred && err && err.code === 'EADDRINUSE') {
      console.warn(`端口 ${preferred} 已被占用，改用随机端口`)
      handle = await mod.startServer({ port: 0, host: '127.0.0.1' })
    } else {
      throw err
    }
  }
  const url = `http://127.0.0.1:${handle.port}`

  console.log('')
  console.log('  OURJIA PAAS 已启动（浏览器模式）')
  console.log(`  访问地址：${url}`)
  console.log(`  数据目录：${process.env.OURJIA_DATA_DIR}`)
  console.log('')
  console.log('  关闭本窗口即停止服务。')
  console.log('')

  // 用系统默认浏览器打开；失败也不影响服务本身
  try {
    spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
  } catch {
    console.log('  自动打开浏览器失败，请手动访问上面的地址。')
  }
}

main().catch((err) => {
  console.error('启动失败：', err && err.message ? err.message : err)
  console.error('按任意键退出…')
  process.stdin.once('data', () => process.exit(1))
  setTimeout(() => process.exit(1), 60000)
})
