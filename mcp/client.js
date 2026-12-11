// 后端发现 + HTTP 调用。
// 端口是动态分配的（桌面版尤其如此），所以先读运行时信息文件找到真实端口，
// 再用一次探测确认它真的活着。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

function runtimeCandidates() {
  const list = []
  if (process.env.OURJIA_RUNTIME) list.push(process.env.OURJIA_RUNTIME)
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
  list.push(path.join(appData, 'OURJIA PAAS', 'data', 'runtime.json'))
  list.push(path.join(HERE, '..', 'server', 'data', 'runtime.json'))
  return list
}

function readRuntime(file) {
  try {
    const info = JSON.parse(fs.readFileSync(file, 'utf8'))
    return info && Number(info.port) > 0 ? info : null
  } catch {
    return null
  }
}

async function alive(baseUrl, timeoutMs = 1500) {
  try {
    const res = await fetch(`${baseUrl}/api/servers`, { signal: AbortSignal.timeout(timeoutMs) })
    return res.ok
  } catch {
    return false
  }
}

let cached = null

// 依次尝试：显式指定 → 桌面版运行时文件 → 源码版运行时文件 → 默认 8787
export async function resolveBaseUrl(force = false) {
  if (cached && !force) return cached

  const explicit = String(process.env.OURJIA_BASE_URL || '').trim().replace(/\/+$/, '')
  if (explicit && (await alive(explicit))) {
    cached = explicit
    return cached
  }

  const tried = []
  for (const file of runtimeCandidates()) {
    const info = readRuntime(file)
    if (!info) continue
    const base = `http://127.0.0.1:${info.port}`
    tried.push(`${base}（${file}）`)
    if (await alive(base)) {
      cached = base
      return cached
    }
  }

  const fallback = 'http://127.0.0.1:8787'
  if (await alive(fallback)) {
    cached = fallback
    return cached
  }

  throw new Error(
    [
      '找不到正在运行的 OURJIA PAAS 后端。',
      '请先启动桌面版（OURJIA PAAS.exe）或执行 `npm --prefix server start`。',
      tried.length ? `已尝试：\n  ${tried.join('\n  ')}` : '没有找到 runtime.json（后端未启动过？）',
      '也可以用 OURJIA_BASE_URL=http://127.0.0.1:<端口> 显式指定。',
    ].join('\n'),
  )
}

const TIMEOUT_MS = Number(process.env.OURJIA_MCP_TIMEOUT_MS) || 120000

export async function api(method, apiPath, body) {
  const send = async (base) => {
    const res = await fetch(base + apiPath, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json; charset=utf-8' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      const err = new Error(data.error || `HTTP ${res.status}`)
      err.status = res.status
      throw err
    }
    return data
  }

  const base = await resolveBaseUrl()
  try {
    return await send(base)
  } catch (err) {
    // 后端重启后端口会变：连接级失败时重新发现一次再重试
    const message = String(err?.message || '')
    const connectionIssue =
      err instanceof TypeError || /fetch failed|ECONNREFUSED|ECONNRESET|socket hang up/i.test(message)
    if (!connectionIssue) throw err
    return send(await resolveBaseUrl(true))
  }
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
