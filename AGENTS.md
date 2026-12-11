# OURJIA PAAS

通过 SSH 进行服务器运维的工具。

## 技术栈（锁定版本）
- Node.js 24.22.2（后端 + 工具链）
- Vite 7.3.7
- React / React-DOM 19.2.9（TypeScript）
- 后端：Express 5 + ssh2（ESM，无 Python）

## 项目结构
- `web/` 前端（Vite + React），dev 端口 5180，`/api` 代理到 `127.0.0.1:8787`
- `server/` 后端（Express + ssh2），端口 8787；数据存 `server/data/`（gitignore，凭据 AES-256-GCM 加密）
- 后端默认只监听 `127.0.0.1:8787`，可用 `HOST` 环境变量覆盖（如 `HOST=0.0.0.0` 开放局域网，会在启动时打印警告）；本程序没有登录鉴权，端口可达即等于拿到全部已纳管服务器的操作权，远程访问请走 SSH 隧道或 Tailscale，不要用同机反代（反代会把来源变成 127.0.0.1，让 `requireLocal` 形同失效）
- `.temp/design.html` UI 设计稿（玻璃拟态），实现需复用其 tokens 与布局（已落地为 `web/src/styles.css`）
- SSH 密钥连接：添加服务器勾选「密钥连接」后，首次用密码登录并安装 ed25519 公钥（生成必须用 `ssh2.utils.generateKeyPairSync`，Node crypto 的 PKCS8 ed25519 私钥 ssh2 解析不了），之后仅用密钥连接，密码不落盘
- 脚本运维：`server/scripts.js` + `web/src/pages/ScriptsPage.tsx`。脚本内容与固定环境变量整体加密存 `server/data/scripts.json`；配置时只保存「默认服务器」，执行用户默认取本次所选服务器的 SSH 用户，运行时可在运行弹窗改选其他服务器（执行身份随之切换），也可选用 sudo 提权（要求免密 sudo，`sudo -n`）。运行时把 `export` 语句和脚本一起通过 stdin 交给远端 `bash -s`（不落盘、不进 ps）。支持预声明「运行参数」（文本/开关），运行时填写后作为临时环境变量注入，值不落库、不进日志；脚本相关接口只允许本机访问
- 运行参数还支持「文件」类型：运行弹窗里先选文件，浏览器把文件原始字节发到 `POST /api/uploads`（`server/uploads.js`，暂存在 `server/data/uploads`，6 小时过期，上限 2 GB）；任务启动后通过 SFTP 送到脚本的「上传目录」（`uploadDir`，服务器上的绝对路径，需 SSH 用户可写），参数值即文件在服务器上的绝对路径。上传进度写进任务日志，本机副本传完即删，任务因此多一个「上传文件到服务器」步骤
- 平台状态迁移：「设置 → 完整备份」导出 `GET /api/backup/export`（`server/backup.js`，格式 `ourjia-paas.full`），一个 JSON 同时包含服务器（SSH 私钥/密码明文）、应用（环境变量明文）、脚本（正文与固定环境变量明文）；`POST /api/backup/import` 恢复时用**目标机自己的 `.secret`** 重新加密，所以备份文件不含也不需要源机的 `.secret`。合并策略只增不改：服务器按 `host:port:user` 去重（已存在则复用、不覆盖现有凭据），应用按 ID、脚本按「同服务器同名」去重，重复导入安全。服务器记录的 `config` 与初始化台账判定一并带过去，避免导入后误报「配置已变更」或触发重新初始化。两个接口都只允许本机访问。另有一套更小的应用配置导出（`/api/apps/export`，不含凭据与脚本），完整备份会拒绝导入那种文件
- 桌面版（`desktop/`，Windows）：Electron 窗口版 + NSIS 安装包，目标机器不需要装 Node。主进程 `desktop/main.js` 在**本进程内** `import()` `server/index.js` 的 `startServer({port:0})`（系统分配空闲端口，避免和 8787 抢），再用窗口加载 `http://127.0.0.1:<port>`；数据目录与前端产物用 `OURJIA_DATA_DIR` / `OURJIA_WEB_DIST` 覆盖（`server/paths.js`），装到 `%APPDATA%\OURJIA PAAS\data`，安装目录只读、升级不覆盖数据。构建链 `npm --prefix desktop run dist`：`web build` → `build/make-icon.mjs`（纯 Node 手写 PNG/ICO，无图像库）→ `build/prepare-app.mjs`（组装 win-unpacked + rcedit 写图标版本）→ `build/build-installer.mjs`（makensis）。**不用 `electron-builder --win nsis`**：它生成安装包时会静默执行一次安装器提取卸载程序，在装了安全软件的机器上被终止（`ERR_ELECTRON_BUILDER_CANNOT_EXECUTE`），也依赖被拦的 `powershell -EncodedCommand`；改用自建 `build/installer.nsi` + `WriteUninstaller`。另带「浏览器模式」（`compat/compat.cmd` + `browser-host.js`，`ELECTRON_RUN_AS_NODE=1` 跑内置 Node）作为兜底入口，与窗口版共用同一份数据。打包时剔除 `cpu-features`/`nan`（原生模块 ABI 与 Electron 不同，ssh2 有 try/catch 回退）
- LLM 可编排（L1+L2）：**L1** `startServer()` 监听成功后把 `{pid,port,baseUrl,dataDir}` 写入数据目录的 `runtime.json`（`server/paths.js` 的 `RUNTIME_FILE`），关闭时只删 pid 匹配的那份；桌面版支持 `OURJIA_PORT` 固定端口，被占用则自动退回随机端口，所以**自动化一律以 runtime.json 为准，不要假设端口**。**L2** `mcp/`（零依赖 stdio JSON-RPC）：`client.js` 依次用 `OURJIA_BASE_URL` → 桌面版 runtime.json → 源码版 runtime.json → 8787 发现后端，连接级失败会重新发现并重试一次；`tools.js` 按 tier 分三档——**read 11 个默认可用**，`OURJIA_MCP_ALLOW_WRITE=1` 追加 run_script/create_script/deploy/stop/start，`OURJIA_MCP_ALLOW_DANGER=1` 才开删除与备份导入导出。安装包把 `mcp/` 打进 `resources/app/mcp/` 并提供 `mcp.cmd`，可用 `OURJIA PAAS.exe` + `ELECTRON_RUN_AS_NODE=1` 直接当 MCP 服务（已验证 stdio 握手与工具调用）。注意：平台无鉴权，`requireLocal` 挡不住同机进程，所以默认只读是刻意设计
- 脚本可绑定「目标应用」：绑定后容器名由平台按部署规则推导为 `ourjia_<应用 ID>`，运行时注入 `APP_CONTAINER`（保留变量名，参数/环境变量不能重名），卡片、编辑表单和运行弹窗都会显示容器名；没绑定（例如容器不是本平台部署的）时才手填容器名。fitnote 发版脚本见 `scripts/fitnote-release.sh`，已建为「fitnote 应用发版」并绑定 `fitnote-backend`（上传目录 `/tmp/ourjia-release`，`docker cp` 进容器后执行 `publish_release publish`）
- 安卓自动发版：`scripts/fitnote-android-release.sh`（已建为「fitnote 安卓自动发版」，绑定 `fitnote-backend`）。按附件名里的 `vc<versionCode>` 从 GitHub Releases 选 build 最大的正式版（跳过 draft/prerelease），读 `build-info.json` 得到 versionName/versionCode 与 APK 的 sha256；再在容器里用 `manage.py shell` 查最高的已发布 build（含已下架，避免把下架版本重新推上线），只有远端更大时才下载 APK → 校验大小与 sha256 → `docker cp` → `publish_release publish`。可反复执行，`DRY_RUN` 只检查，`FORCED` 默认 false；依赖固定环境变量 `GITHUB_TOKEN`（私有仓库，Contents: Read），服务器出网需要代理时用 `GITHUB_PROXY`
- PostgreSQL 共享服务模板只初始化内置管理员（`postgres`），不创建业务用户；业务用户和数据库由「PostgreSQL 创建数据库」脚本按需创建：用户名已存在时先做密码登录校验，密码错误拒绝创建；用户名不存在时需勾选「用户不存在时创建新用户（二次确认）」后重试才会创建
- 应用和共享服务支持手动停止/启动：停止只 `docker compose stop`，保留容器与数据目录；启动只 `docker compose start`，不拉镜像、不改配置；要更新配置用「重新部署」
- 媒体卷：宿主目录默认 root 所有；镜像以非 root 用户运行时，必须在应用编辑页填写「目录所有者」（容器 UID:GID，例如 fitnote 后端的 `10001:10001`）。部署会 `chown -R` 该目录，并以容器用户实际执行写测试，失败时直接报错并提示应填的 UID:GID
- HTTPS：证书由 Traefik 的 ACME（Let's Encrypt）自动签发/续期，默认 90 天有效期，平台不管理证书时长；HSTS 由 Traefik 在应用路由上下发 `max-age=31536000`（`deploy.js` 的 `hstsLabels`），会覆盖应用自己发的 STS 头。暂不启用 `includeSubDomains`/`preload`：子域还有只跑 HTTP 的（例如 `www` 目前没有证书），而 preload 很难撤回

## 常用命令
- 依赖用 `npm ci` 安装（分别在 `server/`、`web/` 执行；`package-lock.json` 已提交，避免 `^` 范围带来的版本漂移），装完再 `npm run build`
- `npm run dev:server` 启动后端（node --watch）
- `npm run dev:web` 启动前端
- `npm run build` 构建前端（tsc --noEmit + vite build）
- `npm start` 生产模式：后端托管 `web/dist`
