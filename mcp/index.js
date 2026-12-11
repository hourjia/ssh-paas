#!/usr/bin/env node
// OURJIA PAAS 的 MCP 服务端（stdio 传输，行分隔 JSON-RPC 2.0）。
// 不依赖任何第三方库，便于随项目一起分发。
import { createInterface } from 'node:readline'
import { visibleTools, findTool } from './tools.js'

const SERVER_INFO = { name: 'ourjia-paas', version: '0.1.0' }

// 注意：stdout 只能输出 JSON-RPC 消息，任何日志都必须走 stderr
const log = (...args) => console.error('[ourjia-paas-mcp]', ...args)

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function reply(id, result) {
  send({ jsonrpc: '2.0', id, result })
}

function replyError(id, code, message, data) {
  send({ jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } })
}

function toolDescriptor(tool) {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  }
}

async function handle(method, params, id) {
  switch (method) {
    case 'initialize':
      return reply(id, {
        protocolVersion: params?.protocolVersion || '2024-11-05',
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions:
          '操作 OURJIA PAAS 平台。先用 paas_overview 了解现状；写操作默认关闭，' +
          '需要 OURJIA_MCP_ALLOW_WRITE=1 才可用；删除与完整备份需要 OURJIA_MCP_ALLOW_DANGER=1。',
      })

    case 'ping':
      return reply(id, {})

    case 'tools/list':
      return reply(id, { tools: visibleTools().map(toolDescriptor) })

    case 'tools/call': {
      const name = params?.name
      const args = params?.arguments || {}
      const tool = findTool(name)
      if (!tool) {
        return replyError(id, -32602, `未知工具或当前权限未开启：${name}`, {
          available: visibleTools().map((t) => t.name),
        })
      }
      try {
        const result = await tool.handler(args)
        const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2)
        return reply(id, { content: [{ type: 'text', text }] })
      } catch (err) {
        return reply(id, {
          content: [{ type: 'text', text: `调用失败：${err?.message || String(err)}` }],
          isError: true,
        })
      }
    }

    default:
      // 通知类消息（无 id）不需要回复
      if (id === undefined || id === null) return
      return replyError(id, -32601, `不支持的方法：${method}`)
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })

rl.on('line', (line) => {
  const text = line.trim()
  if (!text) return
  let message
  try {
    message = JSON.parse(text)
  } catch {
    log('收到非 JSON 的行，已忽略')
    return
  }
  const { id, method, params } = message || {}
  if (!method) return
  handle(method, params, id).catch((err) => {
    log('处理失败', err)
    if (id !== undefined && id !== null) replyError(id, -32603, err?.message || '内部错误')
  })
})

rl.on('close', () => process.exit(0))

process.on('uncaughtException', (err) => log('未捕获异常', err))
process.on('unhandledRejection', (err) => log('未处理的 Promise 拒绝', err))

log(
  `已启动（stdio）。可用工具 ${visibleTools().length} 个` +
    `${process.env.OURJIA_MCP_ALLOW_WRITE === '1' ? '（已允许写操作）' : '（只读模式）'}`,
)
