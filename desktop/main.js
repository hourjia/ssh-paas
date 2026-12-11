// Electron 主进程：在本进程内启动 Express 服务，再用窗口加载它。
// 这样目标机器不需要安装 Node，也不需要单独跑后端进程。
const { app, BrowserWindow, Menu, shell, dialog } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const { pathToFileURL } = require('node:url')

// 冒烟自检：`OURJIA PAAS.exe --smoke-test` 启动后端、跑几个接口、把结果写进 OURJIA_SMOKE_OUT 后退出
const SMOKE = process.argv.includes('--smoke-test')
const SMOKE_OUT = process.env.OURJIA_SMOKE_OUT || ''

let mainWindow = null
let serverHandle = null

// 打包后 server 与前端产物在 resources/app 下；开发时用仓库里的相对路径
function resolveServerEntry() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'app', 'server', 'index.js')
    : path.join(__dirname, '..', 'server', 'index.js')
}

function resolveWebDist() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'app', 'web', 'dist')
    : path.join(__dirname, '..', 'web', 'dist')
}

async function startBackend() {
  // 数据写到用户目录（%APPDATA%\OURJIA PAAS\data），安装目录默认不可写且升级会被覆盖
  process.env.OURJIA_DATA_DIR = path.join(app.getPath('userData'), 'data')
  process.env.OURJIA_WEB_DIST = resolveWebDist()
  process.env.HOST = '127.0.0.1'

  const mod = await import(pathToFileURL(resolveServerEntry()).href)
  // 默认 port: 0 => 系统分配空闲端口，避免和别的程序抢 8787。
  // OURJIA_PORT 可指定固定端口，方便本机自动化程序直接访问；被占用时自动退回随机端口，
  // 真实端口始终以数据目录下的 runtime.json 为准。
  const preferred = Number(process.env.OURJIA_PORT) || 0
  try {
    serverHandle = await mod.startServer({ port: preferred, host: '127.0.0.1' })
  } catch (err) {
    if (preferred && err && err.code === 'EADDRINUSE') {
      console.warn(`[ourjia-paas] 端口 ${preferred} 已被占用，改用随机端口`)
      serverHandle = await mod.startServer({ port: 0, host: '127.0.0.1' })
    } else {
      throw err
    }
  }
  return serverHandle.port
}

async function runSmokeTest(port) {
  const base = `http://127.0.0.1:${port}`
  const result = { ok: false, port }
  try {
    const page = await fetch(base + '/')
    const servers = await (await fetch(base + '/api/servers')).json()
    const apps = await (await fetch(base + '/api/apps')).json()
    const scripts = await (await fetch(base + '/api/scripts')).json()
    const backup = await (await fetch(base + '/api/backup/export')).json()
    const templates = await (await fetch(base + '/api/templates')).json()
    Object.assign(result, {
      ok: page.status === 200,
      pageStatus: page.status,
      servers: servers.servers.length,
      apps: apps.apps.length,
      scripts: scripts.scripts.length,
      templates: templates.templates.length,
      backupFormat: backup.format,
      dataDir: process.env.OURJIA_DATA_DIR,
      userData: app.getPath('userData'),
      resources: process.resourcesPath,
      isPackaged: app.isPackaged,
      electron: process.versions.electron,
      node: process.versions.node,
    })
  } catch (err) {
    result.error = err && err.message ? err.message : String(err)
  }
  const line = 'SMOKE ' + JSON.stringify(result)
  console.log(line)
  if (SMOKE_OUT) {
    fs.mkdirSync(path.dirname(SMOKE_OUT), { recursive: true })
    fs.writeFileSync(SMOKE_OUT, JSON.stringify(result, null, 2))
  }
  return result.ok
}

function createWindow(port) {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 1040,
    minHeight: 700,
    show: false,
    backgroundColor: '#081416',
    title: 'OURJIA PAAS',
    icon: path.join(__dirname, 'build', 'icon.ico'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  })

  mainWindow.once('ready-to-show', () => mainWindow.show())
  mainWindow.loadURL(`http://127.0.0.1:${port}`)

  // 外链交给系统浏览器；应用内不允许跳走到别的站点
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`http://127.0.0.1:${port}`)) event.preventDefault()
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

function buildMenu() {
  return Menu.buildFromTemplate([
    {
      label: '应用',
      submenu: [
        { label: '重新加载', accelerator: 'F5', role: 'reload' },
        { label: '开发者工具', accelerator: 'F12', role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'quit', label: '退出' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '关于 OURJIA PAAS',
          click: () => {
            dialog.showMessageBox({
              type: 'info',
              title: '关于 OURJIA PAAS',
              message: `OURJIA PAAS ${app.getVersion()}`,
              detail: [
                `数据目录：${process.env.OURJIA_DATA_DIR || '(未初始化)'}`,
                `后端版本：Electron ${process.versions.electron} / Node ${process.versions.node}`,
                '',
                '本程序没有登录鉴权，只监听本机回环地址；',
                '端口可达即等于拿到全部已纳管服务器的操作权。',
              ].join('\n'),
              buttons: ['好'],
            })
          },
        },
      ],
    },
  ])
}

// 单实例：重复打开时聚焦已有窗口（冒烟测试不占用锁）
if (!SMOKE) {
  if (!app.requestSingleInstanceLock()) {
    app.quit()
  } else {
    app.on('second-instance', () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore()
        mainWindow.focus()
      }
    })
  }
}

app.setAppUserModelId('cc.ourjia.paas')

app.whenReady().then(async () => {
  Menu.setApplicationMenu(buildMenu())
  try {
    const port = await startBackend()
    if (SMOKE) {
      const ok = await runSmokeTest(port)
      app.exit(ok ? 0 : 1)
      return
    }
    createWindow(port)
  } catch (err) {
    const message = err && err.message ? err.message : String(err)
    dialog.showErrorBox('OURJIA PAAS 启动失败', `${message}\n\n若反复出现，请删除数据目录后重试：\n${app.getPath('userData')}`)
    app.exit(1)
  }
})

app.on('window-all-closed', () => {
  app.quit()
})

app.on('before-quit', () => {
  if (serverHandle && serverHandle.server) {
    try {
      serverHandle.server.close()
    } catch {
      // 退出阶段忽略
    }
    serverHandle = null
  }
})
