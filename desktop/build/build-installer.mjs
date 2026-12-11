// 用 makensis 生成安装包。
// makensis 优先取 electron-builder 缓存里的 NSIS（首次 npm install / 构建时会被下载），
// 也可以用 NSIS_MAKENSIS 环境变量显式指定。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const BUILD_DIR = path.dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = path.resolve(BUILD_DIR, '..')
const SOURCE_DIR = path.join(DESKTOP_DIR, 'release', 'win-unpacked')
const ICON = path.join(BUILD_DIR, 'icon.ico')
const pkg = JSON.parse(fs.readFileSync(path.join(DESKTOP_DIR, 'package.json'), 'utf8'))
const OUT_FILE = path.join(DESKTOP_DIR, 'release', `ourjia-paas-setup-${pkg.version}.exe`)

function findMakensis() {
  if (process.env.NSIS_MAKENSIS && fs.existsSync(process.env.NSIS_MAKENSIS)) {
    return process.env.NSIS_MAKENSIS
  }
  const roots = [
    path.join(process.env.LOCALAPPDATA || '', 'electron-builder', 'Cache'),
    process.env.PROGRAMFILES ? path.join(process.env.PROGRAMFILES, 'NSIS') : '',
    process.env['PROGRAMFILES(X86)'] ? path.join(process.env['PROGRAMFILES(X86)'], 'NSIS') : '',
  ].filter(Boolean)

  for (const root of roots) {
    if (!fs.existsSync(root)) continue
    const stack = [root]
    while (stack.length) {
      const dir = stack.pop()
      let entries
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          stack.push(full)
        } else if (/^makensis\.exe$/i.test(entry.name) && !/\\Bin\\/i.test(full)) {
          return full
        }
      }
    }
  }
  return null
}

if (!fs.existsSync(SOURCE_DIR)) {
  throw new Error(`找不到已打包的应用目录：${SOURCE_DIR}\n请先执行 node build/prepare-app.mjs`)
}
if (!fs.existsSync(ICON)) {
  throw new Error(`找不到图标：${ICON}\n请先执行 node build/make-icon.mjs`)
}

const makensis = findMakensis()
if (!makensis) {
  throw new Error(
    [
      '找不到 makensis.exe。',
      '可选做法：',
      '  1) 先跑一次 electron-builder（会下载 NSIS 到缓存）：',
      '     npx electron-builder --win nsis --prepackaged release/win-unpacked',
      '  2) 安装 NSIS 3 后设置环境变量 NSIS_MAKENSIS 指向 makensis.exe',
    ].join('\n'),
  )
}

console.log(`[installer] makensis: ${makensis}`)
console.log(`[installer] 源目录  : ${SOURCE_DIR}`)

if (fs.existsSync(OUT_FILE)) fs.rmSync(OUT_FILE, { force: true })

// NSIS 的 Unicode 版本要求脚本是带 BOM 的 UTF-8；仓库里保持无 BOM，构建时转一份带 BOM 的临时文件
const BOM = Buffer.from([0xef, 0xbb, 0xbf])
const scriptSrc = path.join(BUILD_DIR, 'installer.nsi')
const scriptTmp = path.join(DESKTOP_DIR, 'release', 'installer.generated.nsi')
const raw = fs.readFileSync(scriptSrc)
fs.mkdirSync(path.dirname(scriptTmp), { recursive: true })
fs.writeFileSync(scriptTmp, Buffer.concat([BOM, raw]))

execFileSync(
  makensis,
  [
    '-V2',
    `-DAPP_VERSION=${pkg.version}`,
    `-DSOURCE_DIR=${SOURCE_DIR}`,
    `-DOUT_FILE=${OUT_FILE}`,
    `-DICON_ICO=${ICON}`,
    scriptTmp,
  ],
  { stdio: 'inherit', cwd: BUILD_DIR },
)

const size = fs.statSync(OUT_FILE).size
console.log(`[installer] 安装包: ${OUT_FILE}`)
console.log(`[installer] 大小  : ${(size / 1024 / 1024).toFixed(1)} MB`)
