# 让 LLM 操作这个项目（L1 + MCP）

两层能力，互不依赖，可以只用其中一层：

- **L1 运行时发现**：后端启动时把真实端口写进 `runtime.json`，自动化程序 / LLM 不用猜端口；
- **L2 MCP 服务端**：把平台的 HTTP 接口包装成 20 个工具，LLM 直接工具调用，不用记 URL 和参数。

---

## 1. L1：后端端口可发现

### 为什么需要

桌面版的端口是**动态分配**的（`startServer({ port: 0 })`），避免和别的程序抢 8787。
代价是外部程序不知道该往哪发请求。现在后端启动后会写一个运行时信息文件：

| 场景 | 路径 |
| --- | --- |
| 源码运行（`npm --prefix server start`） | `server/data/runtime.json` |
| 桌面版 / 浏览器模式 | `%APPDATA%\OURJIA PAAS\data\runtime.json` |

```json
{
  "pid": 27728,
  "host": "127.0.0.1",
  "port": 8787,
  "baseUrl": "http://127.0.0.1:8787",
  "startedAt": "2026-12-11T03:33:59.147Z",
  "dataDir": "D:\\...\\server\\data",
  "app": "ourjia-paas",
  "runtime": "node"
}
```

进程正常退出（或 `server.close()`）时会自动删除，且**只删 pid 匹配的那一份**，不影响另一个实例。

### 想固定端口

```powershell
# 桌面版：设置环境变量后启动
$env:OURJIA_PORT=8787
& "$env:LOCALAPPDATA\Programs\OURJIA PAAS\OURJIA PAAS.exe"

# 源码版
$env:PORT=8787
npm --prefix server start
```

桌面版的策略是：**优先用 `OURJIA_PORT`，被占用则自动退回随机端口**（不会因为端口冲突起不来）。
所以自动化程序不要假设固定端口，**永远以 `runtime.json` 为准**。

---

## 2. L2：MCP 服务端

### 位置

```
mcp/
├─ index.js     stdio JSON-RPC 2.0 主循环（零依赖）
├─ tools.js     工具定义与实现
└─ client.js    后端发现（runtime.json）+ HTTP 调用
```

安装包里也带了一份：`<安装目录>\resources\app\mcp\`，所以**装好的机器不需要仓库、不需要另装 Node** 就能当 MCP 服务。

### 在 DSH 里注册

如果用仓库里的 Node（需 Node 24）：

```yaml
- insert:
    - id: mcp-ourjia-paas
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: ourjia-paas
        transport: stdio
        command: "D:\\chendebi\\Projects\\ourjia\\ssh-paas\\node.exe"
        args: [ "D:\\chendebi\\Projects\\ourjia\\ssh-paas\\mcp\\index.js" ]
        env:
          OURJIA_MCP_ALLOW_WRITE: "1"
```

用**安装版**的 exe（目标机器没有 Node 时用这个）：

```yaml
- insert:
    - id: mcp-ourjia-paas
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: ourjia-paas
        transport: stdio
        command: "C:\\Users\\<你>\\AppData\\Local\\Programs\\OURJIA PAAS\\OURJIA PAAS.exe"
        args: [ "C:\\Users\\<你>\\AppData\\Local\\Programs\\OURJIA PAAS\\resources\\app\\mcp\\index.js" ]
        env:
          ELECTRON_RUN_AS_NODE: "1"
          OURJIA_MCP_ALLOW_WRITE: "1"
```

`env` 里的开关含义：

| 环境变量 | 效果 |
| --- | --- |
| （不设） | **只读**：11 个工具，只能看和体检 |
| `OURJIA_MCP_ALLOW_WRITE=1` | +9 个：跑脚本、建脚本、部署、停止、启动 |
| `OURJIA_MCP_ALLOW_DANGER=1` | +5 个：删除应用/脚本、导出/恢复完整备份 |

也可以直接手动验证：

```powershell
echo '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | npm --prefix . run mcp
```

### 工具清单

**只读（默认可用）**

| 工具 | 作用 |
| --- | --- |
| `paas_overview` | 总览：服务器/应用/脚本数量与状态 |
| `list_servers` / `list_apps` / `list_scripts` / `list_templates` | 列表 |
| `get_script` | 脚本正文、固定环境变量、参数定义 |
| `get_app_env` | 应用环境变量（含值，敏感） |
| `test_server` | SSH 连通性探测 |
| `check_server` | 体检 + 与初始化台账对账（只读） |
| `server_resources` | 容器/镜像/网络/数据目录占用扫描 |
| `get_job` | 任务进度、步骤、末尾日志 |

**写操作（`OURJIA_MCP_ALLOW_WRITE=1`）**

| 工具 | 作用 |
| --- | --- |
| `run_script` | 在服务器上跑脚本（等于远程 bash），支持 `waitSeconds` 等完成 |
| `create_script` | 建一个任意 bash 的脚本（临时运维常用） |
| `deploy_app` | 重新部署 |
| `stop_app` / `start_app` | 停止 / 启动 |

**危险（`OURJIA_MCP_ALLOW_DANGER=1`）**

`delete_app`、`delete_script`、`export_backup`（返回值含 SSH 私钥明文）、`import_backup`（默认 `dryRun=true`）。

### 一个典型回合

```
用户：看看 fitnote 后端现在正常吗？

LLM → paas_overview              ← 确认有 1 台服务器、8 个应用
LLM → list_apps                  ← 找到 app_2535046669a9 / fitnote-backend
LLM → get_job? / server_resources
LLM ← running，健康

用户：帮我在服务器上看看磁盘还剩多少

LLM → create_script { name:"临时-磁盘", filename:"tmp-disk.sh",
                      content:"df -h /" , serverId:"srv_..." }
LLM → run_script { id:"scr_...", waitSeconds:30 }
LLM ← job done，日志里有 df 输出
LLM → delete_script { id:"scr_..." }   ← 需要 danger 权限
```

---

## 3. 安全边界（务必先读）

- **平台没有登录鉴权**。`requireLocal` 只校验请求来源是不是 `127.0.0.1`，**挡不住同机进程**。
  把 MCP 交给 LLM，等于把全部纳管服务器的 root 权限交给它。
- **默认只读**。这是刻意设计的：不设 `OURJIA_MCP_ALLOW_WRITE` 时，LLM 连"跑个脚本"都做不到。
- **`run_script` 就是远程 shell**。脚本经 SSH stdin 交给远端 `bash -s`，无命令白名单、不落盘、不进 `ps`。
- **`export_backup` 会把私钥吐进对话上下文**。除非确实要迁移，否则只用 `summarize: true`。
- **反向连不进来**。平台只监听回环地址，别的机器上的 LLM 访问不到；要跨机请用 SSH 隧道，
  **不要**设 `HOST=0.0.0.0`（那样端口可达 = 交出全部服务器）。
- 建议给 LLM 用的实例单独跑一份（独立数据目录），不要和人工操作的实例共用。

---

## 4. 排查

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `找不到正在运行的 OURJIA PAAS 后端` | 后端没启动，或 runtime.json 过期 | 先启动桌面版或 `npm --prefix server start` |
| `未知工具或当前权限未开启` | 调用了写/危险工具但没开开关 | 设置 `OURJIA_MCP_ALLOW_WRITE=1` |
| 端口变了导致调用失败 | 后端重启换了端口 | MCP 客户端会自动重新读 `runtime.json` 重试一次 |
| 想连另一台机器的后端 | 平台不监听外网 | 用 `OURJIA_BASE_URL` 指向 SSH 隧道入口 |
