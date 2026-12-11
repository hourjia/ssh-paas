// 组装 Electron 应用目录（等价于 electron-builder 的打包阶段，但不依赖它）。
// 原因：electron-builder 在 Windows 上用 powershell -EncodedCommand 收集依赖，
// 该方式在部分安全策略下被拦截（spawn EPERM）。这里直接按目录结构摆放，
// 之后用 `electron-builder --prepackaged` 只生成安装包。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const BUILD_DIR = path.dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = path.resolve(BUILD_DIR, '..')
const ROOT = path.resolve(DESKTOP_DIR, '..')
const OUT = path.join(DESKTOP_DIR, 'release', 'win-unpacked')

const pkg = JSON.parse(fs.readFileSync(path.join(DESKTOP_DIR, 'package.json'), 'utf8'))
const EXE_NAME = `${pkg.build.productName}.exe`

const log = (msg) => console.log(`[prepare-app] ${msg}`)

function rm(dir) {
  fs.rmSync(dir, { recursive: true, force: true })
}

function copyDir(from, to, filter) {
  fs.cpSync(from, to, { recursive: true, filter })
}

// ---- 1. Electron 运行时 ----
const electronDist = path.join(DESKTOP_DIR, 'node_modules', 'electron', 'dist')
if (!fs.existsSync(path.join(electronDist, 'electron.exe'))) {
  throw new Error(`找不到 Electron 运行时：${electronDist}\n请先执行 npm install 并确认 electron 已下载完成`)
}
rm(OUT)
copyDir(electronDist, OUT)
log(`Electron 运行时已复制（${fs.readdirSync(OUT).length} 项）`)

// electron.exe -> OURJIA PAAS.exe
const srcExe = path.join(OUT, 'electron.exe')
const dstExe = path.join(OUT, EXE_NAME)
fs.renameSync(srcExe, dstExe)

// 去掉模板自带的 default_app
const defaultApp = path.join(OUT, 'resources', 'default_app.asar')
if (fs.existsSync(defaultApp)) fs.rmSync(defaultApp)

// ---- 2. 应用本体 ----
const appDir = path.join(OUT, 'resources', 'app')
fs.mkdirSync(appDir, { recursive: true })

fs.copyFileSync(path.join(DESKTOP_DIR, 'main.js'), path.join(appDir, 'main.js'))
fs.copyFileSync(path.join(DESKTOP_DIR, 'compat', 'browser-host.js'), path.join(appDir, 'browser-host.js'))
fs.copyFileSync(path.join(DESKTOP_DIR, 'compat', 'compat.cmd'), path.join(OUT, 'compat.cmd'))
fs.copyFileSync(path.join(DESKTOP_DIR, 'compat', 'mcp.cmd'), path.join(OUT, 'mcp.cmd'))

// 应用内的 package.json：Electron 用它决定入口与产品名
fs.writeFileSync(
  path.join(appDir, 'package.json'),
  JSON.stringify(
    {
      name: pkg.name,
      productName: pkg.build.productName,
      version: pkg.version,
      description: pkg.description,
      author: pkg.author,
      main: 'main.js',
    },
    null,
    2,
  ) + '\n',
)
log('应用入口已就位')

// 后端：排除本地数据、日志、依赖目录（依赖单独复制并剔除原生模块）
copyDir(path.join(ROOT, 'server'), path.join(appDir, 'server'), (src) => {
  const rel = path.relative(path.join(ROOT, 'server'), src)
  if (!rel) return true
  const top = rel.split(path.sep)[0]
  if (top === 'data' || top === 'node_modules') return false
  if (rel.endsWith('.log')) return false
  return true
})

// 依赖：剔除为 Electron 之外的其他运行时编译的原生模块（cpu-features / nan），
// ssh2 对缺失的 cpu-features 有 try/catch 回退，不影响功能
copyDir(path.join(ROOT, 'server', 'node_modules'), path.join(appDir, 'server', 'node_modules'), (src) => {
  const rel = path.relative(path.join(ROOT, 'server', 'node_modules'), src)
  if (!rel) return true
  const segments = rel.split(path.sep)
  if (segments.includes('cpu-features') || segments.includes('nan')) return false
  if (segments.includes('test') || segments.includes('__tests__')) return false
  if (/\.(md|markdown|ts|map)$/i.test(rel)) return false
  return true
})
log('后端与依赖已就位')

copyDir(path.join(ROOT, 'web', 'dist'), path.join(appDir, 'web', 'dist'))
log('前端产物已就位')

// MCP 服务端：装好的机器也要能当 MCP 服务用，不需要仓库或额外 Node
copyDir(path.join(ROOT, 'mcp'), path.join(appDir, 'mcp'), (src) => {
  const rel = path.relative(path.join(ROOT, 'mcp'), src)
  return !rel.endsWith('.md')
})
log('MCP 服务端已就位')

// 窗口图标（BrowserWindow 用 resources/app/build/icon.ico）
const imgDir = path.join(appDir, 'build')
fs.mkdirSync(imgDir, { recursive: true })
fs.copyFileSync(path.join(BUILD_DIR, 'icon.ico'), path.join(imgDir, 'icon.ico'))
fs.copyFileSync(path.join(BUILD_DIR, 'icon.png'), path.join(imgDir, 'icon.png'))

// ---- 3. 给 exe 写入图标与版本信息 ----
const rcedit = path.join(
  process.env.LOCALAPPDATA || '',
  'electron-builder',
  'Cache',
  'winCodeSign',
  'winCodeSign-2.6.0',
  'rcedit-x64.exe',
)
if (fs.existsSync(rcedit)) {
  try {
    execFileSync(rcedit, [
      dstExe,
      '--set-icon', path.join(BUILD_DIR, 'icon.ico'),
      '--set-file-version', pkg.version,
      '--set-product-version', pkg.version,
      '--set-version-string', 'ProductName', pkg.build.productName,
      '--set-version-string', 'FileDescription', pkg.description,
      '--set-version-string', 'CompanyName', 'OURJIA',
      '--set-version-string', 'LegalCopyright', pkg.build.copyright,
    ], { stdio: 'inherit' })
    log('exe 图标与版本信息已写入')
  } catch (err) {
    log(`写入 exe 资源失败（不影响运行）：${err.message}`)
  }
} else {
  log('未找到 rcedit，跳过 exe 图标与版本信息（安装包图标仍然正确）')
}

// ---- 4. 自检：关键文件是否齐全 ----
const required = [
  path.join(OUT, EXE_NAME),
  path.join(OUT, 'compat.cmd'),
  path.join(OUT, 'mcp.cmd'),
  path.join(appDir, 'main.js'),
  path.join(appDir, 'browser-host.js'),
  path.join(appDir, 'mcp', 'index.js'),
  path.join(appDir, 'mcp', 'tools.js'),
  path.join(appDir, 'mcp', 'client.js'),
  path.join(appDir, 'package.json'),
  path.join(appDir, 'server', 'index.js'),
  path.join(appDir, 'server', 'paths.js'),
  path.join(appDir, 'server', 'scripts', 'collect.sh'),
  path.join(appDir, 'server', 'scripts', 'probe-mirror.sh'),
  path.join(appDir, 'server', 'node_modules', 'ssh2', 'package.json'),
  path.join(appDir, 'server', 'node_modules', 'express', 'package.json'),
  path.join(appDir, 'web', 'dist', 'index.html'),
  path.join(appDir, 'build', 'icon.ico'),
]
const missing = required.filter((p) => !fs.existsSync(p))
if (missing.length) throw new Error(`打包缺少文件：\n${missing.join('\n')}`)
log(`自检通过（${required.length} 项关键文件）`)
log(`输出目录：${OUT}`)
