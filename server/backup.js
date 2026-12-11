import crypto from 'node:crypto'
import { getServers, saveServers, encrypt, decrypt } from './store.js'
import { getApps, buildAppRecord, addAppRecord, readEnvEntries } from './apps.js'
import { getScripts, readScriptContent, readScriptEnv, createScript } from './scripts.js'
import { defaultConfig, normalizeConfig } from './config.js'

export const FULL_FORMAT = 'ourjia-paas.full'
export const FULL_VERSION = 1

const SERVER_ID_RE = /^srv_[A-Za-z0-9]{6,32}$/

function bad(message) {
  const err = new Error(message)
  err.status = 400
  return err
}

const serverKey = (server) =>
  `${String(server?.host || '').trim().toLowerCase()}:${Number(server?.port) || 22}:${String(server?.user || '').trim()}`

// ---------- 导出 ----------

// 完整导出：服务器（含 SSH 凭据明文）、应用（含环境变量明文）、脚本（含正文与固定环境变量明文）。
// 结构与「换机器直接使用」一一对应，导入后不需要任何手工补录。
export function buildFullBackup() {
  const warnings = []

  const servers = getServers().map((server) => {
    const password = server.passwordEnc ? decrypt(server.passwordEnc) : null
    const privateKey = server.privateKeyEnc ? decrypt(server.privateKeyEnc) : null
    if (server.passwordEnc && password == null) warnings.push(`服务器「${server.name}」的密码无法解密，已跳过`)
    if (server.privateKeyEnc && privateKey == null) warnings.push(`服务器「${server.name}」的私钥无法解密，已跳过`)
    return {
      id: server.id,
      name: server.name,
      host: server.host,
      port: server.port,
      user: server.user,
      authType: server.authType,
      publicKey: server.publicKey || null,
      keyInstalled: Boolean(server.keyInstalled),
      password,
      privateKey,
      config: server.config || defaultConfig(),
      os: server.os || null,
      init: server.init || null,
      createdAt: server.createdAt || null,
    }
  })

  const byId = new Map(getServers().map((server) => [server.id, server]))

  const apps = getApps().map((app) => {
    const server = byId.get(app.serverId) || null
    if (!server) warnings.push(`应用「${app.name}」找不到所属服务器，导入后需要重新指定`)
    let env = []
    try {
      env = readEnvEntries(app)
    } catch (err) {
      warnings.push(`应用「${app.name}」的环境变量无法解密：${err.message}`)
    }
    return {
      id: app.id,
      serverId: app.serverId,
      server: server ? { host: server.host, port: server.port, user: server.user } : null,
      name: app.name,
      kind: app.kind || 'image',
      domain: app.domain || null,
      image: app.image || null,
      notes: app.notes || '',
      env,
      runtime: app.runtime,
      volumes: app.volumes || [],
      service: app.service || null,
      delivery: app.delivery || null,
      status: app.status,
      createdAt: app.createdAt,
      updatedAt: app.updatedAt,
    }
  })

  const scripts = getScripts().map((rec) => {
    let content = ''
    let env = []
    try {
      content = readScriptContent(rec)
    } catch (err) {
      warnings.push(`脚本「${rec.name}」的正文无法解密：${err.message}`)
    }
    try {
      env = readScriptEnv(rec)
    } catch (err) {
      warnings.push(`脚本「${rec.name}」的环境变量无法解密：${err.message}`)
    }
    return {
      id: rec.id,
      serverId: rec.serverId,
      name: rec.name,
      filename: rec.filename,
      notes: rec.notes || '',
      content,
      env,
      params: Array.isArray(rec.params) ? rec.params : [],
      uploadDir: rec.uploadDir || null,
      appId: rec.appId || null,
      container: rec.container || null,
      useSudo: Boolean(rec.useSudo),
      runAs: rec.runAs || null,
      timeoutSec: Number(rec.timeoutSec) || 600,
      createdAt: rec.createdAt,
    }
  })

  return {
    format: FULL_FORMAT,
    version: FULL_VERSION,
    exportedAt: new Date().toISOString(),
    warning: '本文件包含 SSH 私钥/密码与环境变量明文，等同于全部服务器的操作权限，请只存放在可信位置',
    counts: { servers: servers.length, apps: apps.length, scripts: scripts.length },
    warnings,
    servers,
    apps,
    scripts,
  }
}

// ---------- 导入 ----------

function assertFull(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw bad('备份文件内容不是 JSON 对象')
  if (data.format !== FULL_FORMAT) {
    if (data.format === 'ourjia-paas.apps') throw bad('这是「应用配置」备份，不包含服务器与脚本，不能用于完整恢复')
    throw bad('不是本平台导出的完整备份文件')
  }
  if (Number(data.version) !== FULL_VERSION) throw bad(`备份文件版本不支持：${data.version}`)
  if (!Array.isArray(data.servers)) throw bad('备份文件缺少 servers 列表')
  if (!Array.isArray(data.apps)) throw bad('备份文件缺少 apps 列表')
  if (!Array.isArray(data.scripts)) throw bad('备份文件缺少 scripts 列表')
  if (data.apps.length > 500) throw bad('单次最多导入 500 个应用')
  if (data.servers.length > 100) throw bad('单次最多导入 100 台服务器')
  if (data.scripts.length > 300) throw bad('单次最多导入 300 个脚本')
}

function serverRecord(raw, id) {
  const password = raw.password ? String(raw.password) : null
  const privateKey = raw.privateKey ? String(raw.privateKey) : null
  if (!password && !privateKey) throw bad('缺少可用的登录凭据（密码或私钥）')
  const host = String(raw.host || '').trim()
  const user = String(raw.user || '').trim()
  if (!host) throw bad('服务器地址不能为空')
  if (!user) throw bad('SSH 用户不能为空')
  const port = Number(raw.port) || 22
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw bad('端口不合法（1-65535）')
  return {
    id,
    name: String(raw.name || '').trim() || (port === 22 ? host : `${host}:${port}`),
    host,
    port,
    user,
    authType: privateKey ? 'key' : 'password',
    passwordEnc: password ? encrypt(password) : null,
    privateKeyEnc: privateKey ? encrypt(privateKey) : null,
    publicKey: raw.publicKey ? String(raw.publicKey) : null,
    keyInstalled: Boolean(privateKey && raw.keyInstalled !== false),
    status: 'unknown',
    lastError: null,
    latencyMs: null,
    os: raw.os ? String(raw.os) : null,
    config: normalizeConfig(raw.config || {}, defaultConfig()),
    // 保留导出端的初始化台账判定（ready / drifted），避免导入后误触发完整初始化
    init: raw.init && typeof raw.init === 'object' ? raw.init : { state: 'unknown', lastCheckAt: null, lastInitAt: null, summary: null, error: null },
    createdAt: raw.createdAt || new Date().toISOString(),
    lastCheckAt: null,
  }
}

function appInput(raw, serverId) {
  const kind = raw.kind === 'service' ? 'service' : 'image'
  return {
    id: String(raw.id || ''),
    serverId,
    name: raw.name,
    kind,
    domain: kind === 'service' ? null : raw.domain,
    image: raw.image,
    notes: raw.notes,
    env: Array.isArray(raw.env) ? raw.env : [],
    runtime: raw.runtime && typeof raw.runtime === 'object' ? raw.runtime : {},
    volumes: kind === 'image' && Array.isArray(raw.volumes) ? raw.volumes : [],
    service: kind === 'service' && raw.service && typeof raw.service === 'object' ? raw.service : {},
    delivery: raw.delivery && typeof raw.delivery === 'object' ? raw.delivery : null,
    status: raw.status,
    createdAt: raw.createdAt,
  }
}

function scriptInput(raw, appIds) {
  const appId = raw.appId && appIds.has(String(raw.appId)) ? String(raw.appId) : null
  return {
    name: raw.name,
    filename: raw.filename,
    notes: raw.notes,
    content: raw.content,
    env: Array.isArray(raw.env) ? raw.env : [],
    params: Array.isArray(raw.params) ? raw.params : [],
    uploadDir: raw.uploadDir,
    // 绑定的应用没被导入时退回手填容器名，避免整条脚本失败
    appId,
    container: appId ? null : raw.container,
    useSudo: raw.useSudo === true,
    runAs: raw.runAs,
    timeoutSec: raw.timeoutSec,
  }
}

// 预演：只读地算出每条记录会怎么处理，供 UI 逐条确认
export function planFullImport(data) {
  assertFull(data)

  const currentServers = getServers()
  const byKey = new Map(currentServers.map((server) => [serverKey(server), server]))
  const takenIds = new Set(currentServers.map((server) => server.id))
  const serverMap = new Map()
  const serverPlans = []

  for (const [index, raw] of data.servers.entries()) {
    const exportedId = String(raw?.id || '')
    const label = `${String(raw?.user || '?')}@${String(raw?.host || '?')}:${Number(raw?.port) || 22}`
    const existing = byKey.get(serverKey(raw))
    if (existing) {
      serverMap.set(exportedId, existing.id)
      serverPlans.push({ index, id: existing.id, name: existing.name, label, action: 'reuse', reason: '该服务器已在平台中，复用现有记录（不覆盖现有凭据）' })
      continue
    }
    try {
      const id = SERVER_ID_RE.test(exportedId) && !takenIds.has(exportedId)
        ? exportedId
        : 'srv_' + crypto.randomBytes(6).toString('hex')
      // 校验凭据/端口等，失败就不落库
      serverRecord(raw, id)
      takenIds.add(id)
      serverMap.set(exportedId, id)
      serverPlans.push({ index, id, name: raw?.name || label, label, action: 'create', reason: '新增服务器（含登录凭据）' })
    } catch (err) {
      serverPlans.push({ index, id: exportedId, name: raw?.name || label, label, action: 'error', reason: err.message })
    }
  }

  const currentApps = getApps()
  const knownAppIds = new Set(currentApps.map((app) => app.id))
  const appPlans = []
  const plannedAppIds = new Set()

  for (const [index, raw] of data.apps.entries()) {
    const id = String(raw?.id || '')
    const name = String(raw?.name || id || '未命名应用')
    if (knownAppIds.has(id)) {
      plannedAppIds.add(id)
      appPlans.push({ index, id, name, action: 'skip', reason: '平台里已存在同 ID 应用' })
      continue
    }
    const serverId = serverMap.get(String(raw?.serverId || ''))
    if (!serverId) {
      appPlans.push({ index, id, name, action: 'error', reason: '找不到对应的服务器' })
      continue
    }
    if (plannedAppIds.has(id)) {
      appPlans.push({ index, id, name, action: 'error', reason: '备份文件里应用 ID 重复' })
      continue
    }
    try {
      buildAppRecord(appInput(raw, serverId))
      plannedAppIds.add(id)
      appPlans.push({ index, id, name, action: 'create', reason: raw?.kind === 'service' ? '共享服务' : raw?.domain || '无域名' })
    } catch (err) {
      appPlans.push({ index, id, name, action: 'error', reason: err.message })
    }
  }

  // 脚本要等应用真正落库后才有 id，这里只做能确定的判断
  const existingScripts = getScripts()
  const scriptKey = (serverId, name) => `${serverId}::${String(name || '').trim()}`
  const takenScripts = new Set(existingScripts.map((rec) => scriptKey(rec.serverId, rec.name)))
  const scriptPlans = []

  for (const [index, raw] of data.scripts.entries()) {
    const name = String(raw?.name || '').trim() || '未命名脚本'
    const serverId = serverMap.get(String(raw?.serverId || ''))
    if (!serverId) {
      scriptPlans.push({ index, name, action: 'error', reason: '找不到对应的服务器' })
      continue
    }
    if (!String(raw?.filename || '').trim()) {
      scriptPlans.push({ index, name, action: 'error', reason: '缺少脚本文件名' })
      continue
    }
    if (!String(raw?.content || '')) {
      scriptPlans.push({ index, name, action: 'error', reason: '脚本正文为空' })
      continue
    }
    const key = scriptKey(serverId, name)
    if (takenScripts.has(key)) {
      scriptPlans.push({ index, name, action: 'skip', reason: '同服务器上已有同名脚本' })
      continue
    }
    takenScripts.add(key)
    scriptPlans.push({ index, name, action: 'create', reason: raw?.appId ? '已绑定应用' : '未绑定应用' })
  }

  const summarize = (items) => ({
    create: items.filter((item) => item.action === 'create').length,
    skip: items.filter((item) => item.action === 'skip').length,
    reuse: items.filter((item) => item.action === 'reuse').length,
    error: items.filter((item) => item.action === 'error').length,
  })

  return {
    servers: serverPlans,
    apps: appPlans,
    scripts: scriptPlans,
    serverMap,
    summary: {
      servers: summarize(serverPlans),
      apps: summarize(appPlans),
      scripts: summarize(scriptPlans),
    },
    exportedAt: data.exportedAt || null,
    warnings: Array.isArray(data.warnings) ? data.warnings : [],
  }
}

export function previewFullImport(data) {
  const plan = planFullImport(data)
  return {
    exportedAt: plan.exportedAt,
    warnings: plan.warnings,
    servers: plan.servers,
    apps: plan.apps,
    scripts: plan.scripts,
    summary: plan.summary,
  }
}

export function applyFullImport(data) {
  const plan = planFullImport(data)
  const created = { servers: [], apps: [], scripts: [] }
  const failed = []

  // 1) 服务器：先落库，应用与脚本都依赖它的 id
  for (const item of plan.servers) {
    if (item.action !== 'create') {
      if (item.action === 'error') failed.push(`服务器 ${item.label}：${item.reason}`)
      continue
    }
    const raw = data.servers[item.index]
    if (!raw) {
      failed.push(`服务器 ${item.label}：备份数据丢失`)
      continue
    }
    try {
      const rec = serverRecord(raw, item.id)
      getServers().push(rec)
      saveServers()
      created.servers.push({ id: rec.id, name: rec.name, host: rec.host, port: rec.port, user: rec.user })
    } catch (err) {
      failed.push(`服务器 ${item.label}：${err.message}`)
    }
  }

  // 2) 应用：签名沿用 buildAppRecord（校验规则与新建应用一致）
  const appIds = new Set(getApps().map((app) => app.id))
  for (const item of plan.apps) {
    const raw = data.apps[item.index]
    if (!raw) continue
    if (item.action === 'error') {
      failed.push(`应用 ${item.name}：${item.reason}`)
      continue
    }
    if (item.action !== 'create') continue
    const serverId = plan.serverMap.get(String(raw.serverId || ''))
    if (!serverId) {
      failed.push(`应用 ${item.name}：找不到对应的服务器`)
      continue
    }
    try {
      const rec = addAppRecord(appInput(raw, serverId))
      appIds.add(rec.id)
      created.apps.push({ id: rec.id, name: rec.name })
    } catch (err) {
      failed.push(`应用 ${item.name}：${err.message}`)
    }
  }

  // 3) 脚本：内容与固定环境变量在这里用本机自己的密钥重新加密
  for (const item of plan.scripts) {
    const raw = data.scripts[item.index]
    if (!raw) continue
    if (item.action === 'error') {
      failed.push(`脚本 ${item.name}：${item.reason}`)
      continue
    }
    if (item.action !== 'create') continue
    const serverId = plan.serverMap.get(String(raw.serverId || ''))
    const server = getServers().find((rec) => rec.id === serverId)
    if (!server) {
      failed.push(`脚本 ${item.name}：找不到对应的服务器`)
      continue
    }
    try {
      const rec = createScript(scriptInput(raw, appIds), server)
      created.scripts.push({ id: rec.id, name: rec.name })
    } catch (err) {
      failed.push(`脚本 ${item.name}：${err.message}`)
    }
  }

  return { created, failed }
}
