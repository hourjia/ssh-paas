// 工具定义。tier 决定默认是否暴露：
//   read   —— 只读，始终可用
//   write  —— 会改状态或动服务器，需要 OURJIA_MCP_ALLOW_WRITE=1
//   danger —— 不可逆 / 泄露凭据，需要 OURJIA_MCP_ALLOW_DANGER=1
import { api, sleep } from './client.js'

const TERMINAL = new Set(['done', 'failed'])

function tail(list, n) {
  return Array.isArray(list) ? list.slice(-n) : []
}

// 把任务对象收敛成模型友好的形状：步骤 + 末尾日志，避免整段日志灌进上下文
function summarizeJob(job, logLines = 40) {
  if (!job) return null
  return {
    id: job.id,
    type: job.type,
    status: job.status,
    currentStep: job.currentStep,
    error: job.error || null,
    steps: (job.steps || []).map((s) => ({ id: s.id, title: s.title, status: s.status })),
    logs: tail(job.logs, logLines).map((l) => `[${l.stream}] ${l.text}`),
    finishedAt: job.finishedAt || null,
  }
}

async function waitForJob(jobId, seconds) {
  let job = (await api('GET', `/api/jobs/${jobId}`)).job
  if (!seconds || seconds <= 0) return job
  const deadline = Date.now() + Math.min(seconds, 300) * 1000
  while (!TERMINAL.has(job.status) && Date.now() < deadline) {
    await sleep(1000)
    job = (await api('GET', `/api/jobs/${jobId}`)).job
  }
  return job
}

const waitSchema = {
  waitSeconds: {
    type: 'integer',
    minimum: 0,
    maximum: 300,
    description: '等待任务结束的秒数（0 = 立即返回 jobId，之后用 get_job 轮询）。长任务建议 0。',
  },
}

export const TOOLS = [
  // ---------------- read ----------------
  {
    name: 'paas_overview',
    tier: 'read',
    description: '平台总览：服务器、应用、脚本的数量与状态分布。开始任何操作前先调它。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async () => {
      const [s, a, sc] = await Promise.all([
        api('GET', '/api/servers'),
        api('GET', '/api/apps'),
        api('GET', '/api/scripts'),
      ])
      const byStatus = (list) =>
        list.reduce((acc, item) => {
          const key = item.status || 'unknown'
          acc[key] = (acc[key] || 0) + 1
          return acc
        }, {})
      return {
        servers: s.servers.map((x) => ({
          id: x.id,
          name: x.name,
          host: x.host,
          port: x.port,
          user: x.user,
          status: x.status,
          os: x.os,
          init: x.init?.state,
        })),
        apps: { total: a.apps.length, byStatus: byStatus(a.apps) },
        scripts: { total: sc.scripts.length, names: sc.scripts.map((x) => x.name) },
      }
    },
  },
  {
    name: 'list_servers',
    tier: 'read',
    description: '列出全部已纳管服务器（含连接状态、初始化状态、平台配置）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async () => (await api('GET', '/api/servers')).servers,
  },
  {
    name: 'list_apps',
    tier: 'read',
    description: '列出全部应用与共享服务（域名、镜像、状态、环境变量名）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async () => (await api('GET', '/api/apps')).apps,
  },
  {
    name: 'list_scripts',
    tier: 'read',
    description: '列出运维脚本（不含正文）：名称、绑定服务器、参数定义、绑定的应用。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async () => (await api('GET', '/api/scripts')).scripts,
  },
  {
    name: 'get_script',
    tier: 'read',
    description: '读取单个脚本的完整内容：正文、固定环境变量、运行参数定义。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '脚本 ID（scr_ 开头）' } },
      required: ['id'],
      additionalProperties: false,
    },
    handler: async ({ id }) => (await api('GET', `/api/scripts/${id}`)).script,
  },
  {
    name: 'get_app_env',
    tier: 'read',
    description: '读取某个应用的环境变量（含值）。这些是明文密钥，注意不要外传。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '应用 ID（app_ 开头）' } },
      required: ['id'],
      additionalProperties: false,
    },
    handler: async ({ id }) => (await api('GET', `/api/apps/${id}/env`)).env,
  },
  {
    name: 'test_server',
    tier: 'read',
    description: '测试服务器连通性（SSH 登录 + 读取 OS 信息），不改变任何状态。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '服务器 ID（srv_ 开头）' } },
      required: ['id'],
      additionalProperties: false,
    },
    handler: async ({ id }) => (await api('POST', `/api/servers/${id}/test`)).server,
  },
  {
    name: 'check_server',
    tier: 'read',
    description: '服务器体检：采集实况并与初始化台账对账（只读，不会改服务器）。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '服务器 ID' } },
      required: ['id'],
      additionalProperties: false,
    },
    handler: async ({ id }) => await api('POST', `/api/servers/${id}/check`),
  },
  {
    name: 'server_resources',
    tier: 'read',
    description: '扫描服务器上的容器、镜像、网络、数据目录等资源占用，用于清理决策。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '服务器 ID' } },
      required: ['id'],
      additionalProperties: false,
    },
    handler: async ({ id }) => await api('GET', `/api/servers/${id}/resources`),
  },
  {
    name: 'get_job',
    tier: 'read',
    description: '查询任务（部署 / 初始化 / 脚本）的进度、步骤状态与末尾日志。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '任务 ID（job_ 开头）' },
        logLines: { type: 'integer', minimum: 0, maximum: 400, description: '返回日志末尾多少行，默认 40' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    handler: async ({ id, logLines = 40 }) =>
      summarizeJob((await api('GET', `/api/jobs/${id}`)).job, logLines),
  },
  {
    name: 'list_templates',
    tier: 'read',
    description: '列出创建应用时可用的内置模板（如 PostgreSQL / Redis 共享服务）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async () => (await api('GET', '/api/templates')).templates,
  },

  // ---------------- write ----------------
  {
    name: 'run_script',
    tier: 'write',
    description:
      '在服务器上执行一个已存在的脚本（等于远程 bash）。脚本内容通过 SSH stdin 交给远端 bash，不落盘。返回任务，可等待完成。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '脚本 ID' },
        serverId: { type: 'string', description: '改在其他服务器上执行（默认用脚本配置的服务器）' },
        values: {
          type: 'object',
          description: '运行参数取值，形如 {"DAYS":"7","FORCED":"true"}；文件类型参数不支持',
          additionalProperties: { type: 'string' },
        },
        ...waitSchema,
      },
      required: ['id'],
      additionalProperties: false,
    },
    handler: async ({ id, serverId, values, waitSeconds = 0 }) => {
      const body = {}
      if (serverId) body.serverId = serverId
      if (values) body.values = values
      const { job } = await api('POST', `/api/scripts/${id}/run`, body)
      return summarizeJob(await waitForJob(job.id, waitSeconds))
    },
  },
  {
    name: 'create_script',
    tier: 'write',
    description:
      '创建一个脚本（任意 bash 内容）。用于临时运维：建完用 run_script 执行。请起可辨识的名字，用完可删除。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '脚本名称（同服务器上唯一，1-40 字）' },
        filename: { type: 'string', description: '远端文件名，必须以 .sh 结尾，如 temp-check.sh' },
        content: { type: 'string', description: 'bash 脚本正文' },
        serverId: { type: 'string', description: '默认执行的服务器 ID' },
        notes: { type: 'string', description: '备注' },
        env: {
          type: 'array',
          description: '固定环境变量，执行前自动 export',
          items: {
            type: 'object',
            properties: { key: { type: 'string' }, value: { type: 'string' } },
            required: ['key', 'value'],
            additionalProperties: false,
          },
        },
        useSudo: { type: 'boolean', description: '以 sudo 提权执行（要求服务器免密 sudo）' },
        timeoutSec: { type: 'integer', minimum: 30, maximum: 86400, description: '超时秒数，默认 600' },
      },
      required: ['name', 'filename', 'content', 'serverId'],
      additionalProperties: false,
    },
    handler: async (args) => (await api('POST', '/api/scripts', args)).script,
  },
  {
    name: 'deploy_app',
    tier: 'write',
    description: '按应用当前配置重新部署（拉镜像 + 重建容器 + 健康检查）。返回任务。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '应用 ID' },
        ...waitSchema,
      },
      required: ['id'],
      additionalProperties: false,
    },
    handler: async ({ id, waitSeconds = 0 }) => {
      const { job } = await api('POST', `/api/apps/${id}/deploy`)
      return summarizeJob(await waitForJob(job.id, waitSeconds))
    },
  },
  {
    name: 'stop_app',
    tier: 'write',
    description: '停止应用容器（docker compose stop），保留容器与数据目录。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '应用 ID' } },
      required: ['id'],
      additionalProperties: false,
    },
    handler: async ({ id }) => await api('POST', `/api/apps/${id}/stop`),
  },
  {
    name: 'start_app',
    tier: 'write',
    description: '启动已停止的应用容器（docker compose start），不拉镜像、不改配置。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '应用 ID' } },
      required: ['id'],
      additionalProperties: false,
    },
    handler: async ({ id }) => await api('POST', `/api/apps/${id}/start`),
  },

  // ---------------- danger ----------------
  {
    name: 'delete_app',
    tier: 'danger',
    description: '删除应用记录。不可逆，需先确认容器与数据已按需清理。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '应用 ID' } },
      required: ['id'],
      additionalProperties: false,
    },
    handler: async ({ id }) => await api('DELETE', `/api/apps/${id}`),
  },
  {
    name: 'delete_script',
    tier: 'danger',
    description: '删除脚本。不可逆。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '脚本 ID' } },
      required: ['id'],
      additionalProperties: false,
    },
    handler: async ({ id }) => await api('DELETE', `/api/scripts/${id}`),
  },
  {
    name: 'export_backup',
    tier: 'danger',
    description:
      '导出完整备份。返回值包含 SSH 私钥与全部环境变量明文，等同于服务器最高权限，切勿写入日志或外传。',
    inputSchema: {
      type: 'object',
      properties: {
        summarize: { type: 'boolean', description: '只返回统计信息而不返回明文（默认 false）' },
      },
      additionalProperties: false,
    },
    handler: async ({ summarize = false } = {}) => {
      const backup = await api('GET', '/api/backup/export')
      if (summarize) {
        return {
          format: backup.format,
          version: backup.version,
          exportedAt: backup.exportedAt,
          counts: backup.counts,
          warnings: backup.warnings,
        }
      }
      return backup
    },
  },
  {
    name: 'import_backup',
    tier: 'danger',
    description:
      '从完整备份恢复。默认 dryRun=true 只预览；确认后传 dryRun=false 才真正写入。合并策略只增不改。',
    inputSchema: {
      type: 'object',
      properties: {
        data: { type: 'object', description: 'ourjia-paas.full 备份对象' },
        dryRun: { type: 'boolean', description: '默认 true，只预览不写入' },
      },
      required: ['data'],
      additionalProperties: false,
    },
    handler: async ({ data, dryRun = true }) => await api('POST', '/api/backup/import', { data, dryRun }),
  },
]

export function visibleTools() {
  const allowWrite = process.env.OURJIA_MCP_ALLOW_WRITE === '1'
  const allowDanger = process.env.OURJIA_MCP_ALLOW_DANGER === '1'
  return TOOLS.filter((t) => {
    if (t.tier === 'read') return true
    if (t.tier === 'write') return allowWrite
    return allowDanger
  })
}

export function findTool(name) {
  return visibleTools().find((t) => t.name === name) || null
}
