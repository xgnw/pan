# 百度网盘 · HTML 目录列表程序

参考 [OneManager-php](https://github.com/qkqpttgf/OneManager-php) 的 serverless 思路，基于**百度网盘开放平台官方 API** 实现的网盘目录列表程序。前端为纯静态 HTML/CSS/JS，后端提供 Node.js 与 Cloudflare Worker 两个实现，任选其一即可运行。

## 功能特性

| 功能 | 说明 |
| --- | --- |
| 📁 目录浏览 | 面包屑导航、上一级、排序（名称/时间/大小、升降序） |
| 🌐 浏览范围 | 默认整个网盘（根目录 `/`），也可切换为仅应用目录 |
| 🖼️ 图片预览 | 网格视图缩略图 + 灯箱大图（自动加载原图） |
| 🎬 视频播放 | 基于 dlink 的流媒体在线播放（支持 Range 拖拽） |
| 🎵 音频播放 | 内嵌播放器 |
| 📄 文档预览 | Markdown 渲染、代码/文本高亮预览、PDF 在线查看 |
| ⬇️ 下载 | 单文件下载（服务端中转，突破浏览器 50MB 直链限制） |
| 🔗 复制链接 | 复制经本程序中转的长期有效下载链接 |
| 🔍 搜索 | 调用百度搜索 API 全盘检索 |
| 💾 容量显示 | 顶栏展示已用/总容量 |
| 👤 账号信息 | 设置页展示头像、用户名、会员状态 |
| 🌓 明暗主题 | 一键切换，跟随系统偏好 |
| 📱 响应式 | 桌面 / 平板 / 手机自适应 |
| 🔧 首次向导 | 网页内完成应用配置，无需手改文件 |
| 🔐 OAuth 授权 | 授权码模式，access_token 自动刷新（30 天） |

## 架构

```
┌──────────────────────┐        ┌─────────────────────────────┐
│  浏览器（纯前端）      │  /api  │  后端（二选一）               │
│  public/index.html   │ ─────► │  A. Node.js  server/server.js │
│  public/assets/*     │  JSON  │  B. CF Worker server/worker.js│
└──────────────────────┘        └──────────┬──────────────────┘
                                           │ HTTPS（User-Agent: pan.baidu.com）
                                           ▼
                              ┌─────────────────────────────┐
                              │  百度网盘开放平台 API          │
                              │  OAuth2.0 / xpan/file / ...  │
                              └─────────────────────────────┘
```

- 前端通过同源 `/api/*` 与后端通信，不直接触达百度 API（隐藏 SecretKey、规避 CORS）。
- 后端负责：OAuth 授权码换取、token 自动刷新、API 代理、下载/预览流媒体中转。
- 配置与令牌持久化：Node 版存 `server/config.json`，Worker 版存 KV。

## 快速开始（Node.js，推荐先本地体验）

要求：Node.js ≥ 18（无需安装任何依赖）。

```bash
cd baidu-pan-list
npm start          # 等价于 node server/server.js
# 打开 http://localhost:3000
```

首次打开会自动弹出**应用配置向导**，按提示操作即可（详见下文「申请百度网盘应用」）。

## 申请百度网盘应用（一次性）

1. 打开 [百度网盘开放平台](https://pan.baidu.com/union/home)，点击右上角「申请接入」，登录百度账号。
2. 完成开发者认证（**个人认证**即可，目前个人可创建 1 个应用）。
3. 进入[控制台](https://pan.baidu.com/union/console/applist)创建应用：
   - 类型选择「**软件应用**」；
   - 填写产品名称（如 `我的网盘列表`）。该名称决定应用上传目录 `/我的应用数据/<产品名称>/`；**浏览整个网盘时产品名称可留空**；
   - 创建后记录 **AppKey** 与 **SecretKey**。
4. 在应用的安全设置中，把**回调地址**填为本程序地址：
   - 本地运行：`http://localhost:3000/api/auth/callback`
   - Worker 部署：`https://<你的worker域名>/api/auth/callback`
5. 回到程序页面，在向导中填入 AppKey / SecretKey，浏览范围选择「整个网盘」，保存后点击「一键授权」跳转百度完成授权，即可从根目录 `/` 浏览全部网盘文件。

> 💡 **读取与写入是两套限制**：官方对“上传/写入”限定在 `/我的应用数据/<产品名称>/`，但“读取/列表”可以通过 `listall` 从网盘根目录 `/` 开始。OneManager-php 的百度盘实现正是这样做的。

## 部署到 Cloudflare Worker（免费、可公网访问）

```bash
npm install -g wrangler     # 或使用 npx wrangler
wrangler login

# 创建 KV 命名空间，把返回的 id 填入 wrangler.toml 的 [[kv_namespaces]]
wrangler kv namespace create BAIDU_KV

# 修改 wrangler.toml 中 name（ Worker 名，会变成 xxx.workers.dev 域名）
wrangler deploy
```

- `wrangler.toml` 已配置 `[assets]` 绑定 `public/` 目录托管前端；`/api/*` 无对应静态文件，会自动落入 Worker 处理。
- 部署完成后，把 `https://<name>.<账号子域>.workers.dev/api/auth/callback` 填到百度应用回调地址，访问站点完成配置与授权。

## 目录结构

```
baidu-pan-list/
├── public/                    # 前端（Node 与 Worker 共用）
│   ├── index.html             # 单页：列表/网格/预览/配置向导/设置
│   └── assets/
│       ├── style.css          # 样式（明暗双主题、响应式）
│       └── app.js             # 前端逻辑（零依赖）
├── server/
│   ├── server.js              # Node.js 后端（零依赖，Node ≥ 18）
│   ├── worker.js              # Cloudflare Worker 后端
│   └── config.example.json    # 配置示例（程序自动生成 config.json）
├── tests/
│   └── dom-smoke.js           # app.js DOM 桩冒烟测试
├── wrangler.toml              # Cloudflare 部署配置
└── package.json
```

## API 说明（后端 `/api/*`）

| 端点 | 方法 | 说明 |
| --- | --- | --- |
| `/api/status` | GET | 是否已配置/已授权、浏览范围、实际根路径 |
| `/api/config` | POST | 保存 AppKey / SecretKey / 产品名称 / 回调地址 / read_scope |
| `/api/auth/login` | GET | 302 跳转百度授权页（带 state 防 CSRF） |
| `/api/auth/callback` | GET | 授权码换令牌，存储后跳回首页 |
| `/api/auth/logout` | POST | 解除授权（清除令牌） |
| `/api/list?dir=&order=&desc=&start=&limit=` | GET | 文件列表（百度 `listall`，`web=1` 带缩略图，`recursion=0` 单层） |
| `/api/search?key=` | GET | 搜索（百度 search 接口） |
| `/api/filemetas?fsids=[..]` | GET | 文件元信息（dlink/缩略图/时长等） |
| `/api/quota` | GET | 网盘容量 |
| `/api/uinfo` | GET | 当前授权账号信息 |
| `/api/download?fsid=` | GET | 下载（服务端中转，附件形式） |
| `/api/stream?fsid=` | GET | 流媒体（预览用，支持 Range） |
| `/api/text?fsid=` | GET | 文本内容（最多读取 1MB） |

## 注意事项与已知限制

1. **读取整个网盘**：默认 `read_scope=all`，根目录为 `/`，通过 `GET /rest/2.0/xpan/multimedia?method=listall&path=/&recursion=0` 单层浏览，与 OneManager-php 的百度盘实现一致。设置页可切换为 `read_scope=app`，此时才映射到 `/apps/<产品名称>/`。
2. **写入仍受应用目录限制**：官方的“每个第三方应用只能拥有一个文件夹”针对存储/上传/写入，不代表读取列表只能看应用目录。本程序目前只做浏览、搜索、下载和预览，不提供上传/删除等写操作。
3. **旧配置兼容**：旧 `config.json` 没有 `read_scope` 字段时默认按 `all` 处理；也可在设置页手动切换。产品名称仅在“仅应用目录”模式必填。
4. **令牌机制**：access_token 有效期 30 天，程序会在过期前自动刷新；**refresh_token 为单次有效**，每次刷新返回的新 refresh_token 会被整体替换存储；刷新失败需重新授权。
5. **dlink 时效**：下载直链有效期 8 小时，程序按需实时获取；下载与预览均经服务端中转（携带 `User-Agent: pan.baidu.com`），因此不受「浏览器直链不超过 50MB」的限制。
6. **频率限制**：免费应用有 QPS/日调用量限制，请勿高频刷新或用于公开大流量服务。
7. **视频预览**：部分视频文件需要账号具备相应权限（会员权益）才能获取 dlink，失败时页面会提示下载后播放。
8. **凭证安全**：`server/config.json`（或 KV）中含有 SecretKey 与刷新令牌，等同于账号凭证，**切勿提交到公开仓库或分享给他人**；建议仅部署在自己可控的环境。
9. **Worker 免费额度**：Cloudflare Worker 免费额度为 10 万次请求/天，中转大文件会消耗其出站流量额度。

## 常见问题

**Q：打开页面一直显示配置向导？**
A：说明后端未保存配置。请填写 AppKey 与 SecretKey；浏览范围选择「整个网盘」时产品名称可留空，选择「仅应用目录」时必须填写。

**Q：为什么只能看到 `/我的应用数据/`，看不到网盘其他文件夹？**
A：旧版本把根目录错误地映射到了应用目录。升级后在设置页把「浏览范围」改为「整个网盘」并保存即可；也可手动将 `config.json` 的 `read_scope` 改为 `"all"`（缺省即 `all`），无需重新授权。

**Q：授权后目录为空？**
A：整个网盘模式下应能看到根目录内容；若为空，请确认网盘根目录确实有文件。仅应用目录模式下才需要检查 `/我的应用数据/<产品名称>/`，产品名称含中文时需与控制台完全一致。

**Q：提示「刷新令牌失败」？**
A：refresh_token 已失效（长时间未用或被手动废除），点击设置 → 重新授权即可。

**Q：想部署到自己的 VPS / 宝塔 / 1Panel？**
A：直接 `node server/server.js` 即可（建议用 pm2 守护），再用 Nginx 反向代理 3000 端口并配置 HTTPS；回调地址改为你的域名 + `/api/auth/callback`。

## 技术栈

- 前端：原生 HTML / CSS / JavaScript（零依赖、零构建）
- 后端 A：Node.js ≥ 18 内置 `http` + `fetch`（零第三方依赖）
- 后端 B：Cloudflare Workers + KV + Static Assets
- 接口：百度网盘开放平台（OAuth2.0 授权码模式、xpan 系列 API）
