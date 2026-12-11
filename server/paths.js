import path from 'node:path'

// 桌面版（Electron）会把数据放到用户目录、把前端产物放到 resources 下，
// 因此这两处路径允许用环境变量覆盖；直接 `node index.js` 运行时保持原来的相对位置。
export const DATA_DIR = process.env.OURJIA_DATA_DIR
  ? path.resolve(process.env.OURJIA_DATA_DIR)
  : path.join(import.meta.dirname, 'data')

export const WEB_DIST_DIR = process.env.OURJIA_WEB_DIST
  ? path.resolve(process.env.OURJIA_WEB_DIST)
  : path.join(import.meta.dirname, '..', 'web', 'dist')

// 运行时信息（监听端口等）写在数据目录，供本机的自动化程序 / MCP 客户端发现后端
export const RUNTIME_FILE = path.join(DATA_DIR, 'runtime.json')
