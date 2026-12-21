# 澪鸢 · 全网影视搜索

> 一个跑在浏览器里的影视聚合站：多源搜索、自研播放器、弹幕、观影派对、离线片库，外加一层专门为「免费实例 + 国内网络」调过的传输层。

![Node](https://img.shields.io/badge/Node.js-%E2%89%A518-339933?logo=node&logoColor=white)
![dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)
![Render](https://img.shields.io/badge/Render-ready-46E3B7?logo=render&logoColor=white)
![PWA](https://img.shields.io/badge/PWA-supported-5A0FC8)
![license](https://img.shields.io/badge/license-MIT-blue)

**在线体验**：<https://yingshi.onrender.com/#view-home>

> 部署在 Render 免费实例上，冷启动需要 30 秒左右；如果页面显示 `This service has been suspended`，是平台把服务挂起了，去 Render 面板恢复即可，与代码无关。

---

## 界面预览

首页轮播（桌面端）

![首页](picture/preview-home.webp)

设置面板 · 数据源管理

![设置](picture/preview-settings.webp)

移动端（底部导航 + 全屏竖版 Banner）

<img src="picture/preview-mobile.webp" width="320" alt="移动端首页">

---

## 功能一览

| 模块 | 说明 |
| --- | --- |
| 聚合搜索 | 内置 20+ 个苹果CMS 采集接口（默认勾选 13 个），一次搜索并发聚合；同名作品跨源合并，详情按各自 `vod_id` 补齐线路 |
| 网页搜索源 | 切到「网页搜索模式」时用 `{kw}` 模板跳到各站点，站内 iframe 预览，失败可一键直达；内置百度 / 必应 / 爱奇艺 / 腾讯 / 优酷 / 芒果 / B站 / 豆瓣 / 欧乐 / Libvio |
| 源自动发现 | 联网拉社区公开接口清单，按「连通性 → 搜索 → 播放地址 → m3u8 真实拉流」四级实测，分级标出可播 / 半可用，勾选后再加入并重搜 |
| 播放器 | 自研控制层：HLS.js 播放、多线路切换、失败线路自动降权（24 小时内连续失败 3 次才暂停）、跳过片头片尾、自动连播、记忆进度、倍速 / 比例 / 选集 / 全屏 |
| 播放加速 | `net-boost` 挂载层：向前预取 5 段并行下载、大分片按 Range 拆 3 路、实测带宽回写 ABR 并自动压清晰度上限、片源 CDN 可直连时优先直连（少一跳 Render） |
| 弹幕 | 发送 / 开关 / 屏蔽词 / 屏蔽用户，数据存 Supabase `danmaku` 表并本地缓存 |
| 观影派对 | 用 Supabase Realtime 广播房间号，房主同步播放进度与弹幕，成员跟随 |
| 离线片库 | 播放时把分片存进 IndexedDB，断网可看；空间不足时自动降级为「只存索引、读服务端缓存」 |
| 链接直下 | 粘贴视频链接交给服务端 `yt-dlp` 下载（DASH 用 `ffmpeg` 边合边播），完成后写进离线片库；接口 `/api/dl/*`，可用 `DL_TOKEN` 加口令 |
| 账户体系 | Supabase Auth 邮箱登录；收藏 / 历史 / 搜索记录云端同步，采用「本机镜像 + 合并取并集 + 删除墓碑」策略，云端不可达时自动降级为本地账户，另有账号恢复码找回密码 |
| AI 助手 | 填自己的 OpenAI 兼容接口（DeepSeek / OpenAI 等）即可用自然语言下指令：播放第 N 集、快进、音量、倍速、全屏、下一集；也能按心情/类型推片，可配多个模型投票取交集 |
| 传输层 | 零依赖 Node 静态服务：`br/gz` 预压缩、`ETag/304`、`?v=` 版本号按文件修改时间自动生成、拦截 `.bak` 与开发文件 |
| 同源代理 | `/proxy` 流式转发 + 域名白名单 + 内网地址拦截（防 SSRF）+ 单 IP 限速 + 全局并发上限；m3u8 就地改写，403/451 域名 90 秒内快速失败，新域名自动学习 30 分钟 |
| PWA / 移动端 | `manifest.webmanifest` + Service Worker（导航网络优先、静态资源缓存优先、不拦截视频与接口），移动端独立搜索页、底部三栏导航、滑动调进度/亮度/音量 |
| 站点运营 | 公告系统（改 `announcement.js` 一个文件即可，按内容指纹判断是否重新弹出）、背景自定义、配置导入导出、选择性清理本地数据 |

---

## 技术栈

| 层 | 选型 |
| --- | --- |
| 前端 | 原生 HTML / CSS / JavaScript（无框架、无打包器），HLS.js 播放内核 |
| 后端 | Node.js ≥ 18，仅用内置模块（`http` / `fs` / `zlib` / `dns` / `child_process`），零 npm 依赖 |
| 账户与实时 | Supabase（Auth + Postgres + Realtime） |
| 下载引擎 | yt-dlp + ffmpeg（服务端子进程） |
| 部署 | Render（Web Service / Docker 两种方式）、任意能跑 Node 的机器 |

---

## 目录结构

```text
.
├── index.html              # 单页应用骨架：首页 / 推荐 / 搜索 / 结果 / 详情 / 个人中心 / 设置
├── server.js               # 静态服务 + /proxy 代理 + /api/dl 下载与点播 + /healthz
├── build.js                # 给静态资源生成 .br / .gz 预压缩包（增量）
├── render-build.sh         # Render 构建脚本：预压缩 + 装 yt-dlp + 装 ffmpeg
├── render.yaml             # Render Blueprint 配置
├── Dockerfile              # 备用部署方式（含 ffmpeg / yt-dlp）
├── proxy-allowlist.json    # /proxy 域名白名单（加新片源时补这里）
├── supabase-user-data.sql  # 账户数据表与 RLS 策略（Supabase 里执行一次）
├── announcement.js         # 站点公告内容（改这一个文件就行）
├── manifest.webmanifest    # PWA 清单
├── sw.js                   # Service Worker
├── css/
│   ├── style.css           # 主样式
│   ├── ai.css              # AI 助手面板
│   ├── enhanced.css        # 弹幕 / 派对 / 离线
│   ├── announcement.css    # 公告弹窗
│   └── mobile.css          # 移动端适配层（最后加载）
├── js/
│   ├── core/
│   │   ├── core.js         # 全局状态、设置、Supabase 初始化、默认数据源
│   │   ├── account.js      # 登录注册、本机镜像 + 云端合并同步
│   │   ├── search.js       # 聚合搜索、跨源去重、线路与详情、播放调度
│   │   ├── player.js       # 播放器：全屏、进度、控制条、手势
│   │   ├── net-boost.js    # 播放加速：预取并行、Range 拆流、ABR 校准
│   │   ├── profile.js      # 个人中心、数据源设置、手势与首页轮播
│   │   └── ui.js           # 提示、格式化、设置面板、导入导出、清理
│   ├── ai.js               # AI 助手（指令解析 + 多模型）
│   ├── enhanced.js         # 观影派对 / 弹幕 / 离线缓存
│   ├── offline-link.js     # 链接直下 → 离线片库
│   ├── source-finder.js    # 接口自动发现与四级检测
│   ├── mobile-nav.js       # 移动端底部导航
│   ├── lib-ready.js        # 依赖库加载器
│   └── vendor/hls.min.js   # HLS.js
└── picture/                # Logo、图标、首页推荐海报、预览图
```

---

## 本地运行

需要 Node.js 18 或更高版本（推荐 22）。

```bash
git clone https://github.com/Sucimoer/-.git
cd -
node build.js     # 可选：生成 .br/.gz 预压缩包，不跑也能启动，只是首屏大一些
node server.js    # 默认 http://localhost:8123
```

想换端口：`PORT=3000 node server.js`（Windows PowerShell 用 `$env:PORT=3000; node server.js`）。

Docker 方式：

```bash
docker build -t lingyuan .
docker run --rm -p 8123:8123 lingyuan
```

> 链接直下与在线点播依赖 `yt-dlp` / `ffmpeg`。本地可以放一份到项目 `engine/` 或 `bin/` 目录，也可装到系统 PATH，服务启动时会自动探测；没装只是这两个功能不可用，其余功能不受影响。

---

## 部署到 Render

### 方式一：手动新建 Web Service

1. Render 面板 → **New → Web Service**，连接本仓库；
2. Runtime 选 **Node**，Node 版本 22；
3. **Build Command**：`bash render-build.sh`
4. **Start Command**：`node server.js`
5. **Health Check Path**：`/healthz`

`render-build.sh` 一次做完三件事：生成预压缩资源、下载 `yt-dlp` 独立版到 `engine/`、准备 `ffmpeg`。跳过它的话，线上的「链接下载 / 在线点播」会提示引擎缺失。

### 方式二：Blueprint

仓库里带了 `render.yaml`，在 Render 里选 **New → Blueprint** 指向本仓库即可，构建命令、启动命令、健康检查、环境变量都已写好。

### 方式三：Docker

新建 Web Service 时 Environment 选 **Docker**，指向仓库根目录，镜像里已经装好 ffmpeg 与 yt-dlp。

### 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8123` | 监听端口，Render 会自动注入 |
| `PROXY_MODE` | `balanced` | `balanced`：接口走白名单、视频流放行任意公网域名；`strict`：全部必须在白名单；`off`：关闭代理（带宽告急时的总闸） |
| `PROXY_EXTRA_ALLOW` | 空 | 额外放行的域名，逗号分隔，如 `abc.com,*.xyz.net` |
| `YTDLP_PATH` | 自动探测 | 自定义 yt-dlp 可执行文件路径，一般不用配 |
| `DL_TOKEN` | 空 | 给 `/api/dl/*` 加口令。**公开服务建议设置**，否则任何人都能拿你的机器当下载器 |

---

## 需要自己配的东西

### 1. Supabase（账户 / 弹幕 / 观影派对）

在 `js/core/core.js` 里填自己的项目地址与 publishable key：

```js
const SUPABASE_URL = 'https://xxxx.supabase.co';
const SUPABASE_KEY = 'sb_publishable_xxx';
```

然后到 Supabase 控制台 → SQL Editor 执行：

- `supabase-user-data.sql`：建 `user_data` 表（收藏 / 历史 / 搜索 / 头像）并开启 RLS；
- `js/core/core.js` 里的 `RECOVER_SQL`：建 `password_recovery` 表与「恢复码重置密码」函数；
- 另需一张 `danmaku` 表存弹幕（字段见 `js/enhanced.js` 的读写逻辑），并配好相应 RLS。

**不配也能用**：登录处可「切换为本地账户」，收藏、历史、搜索记录照常存在本机；只是没有跨设备同步、弹幕和观影派对。

### 2. 数据源

- **苹果CMS 接口**：设置 → 数据源 → 添加，只填域名会自动补 `/api.php/provide/vod/`；直连失败会自动走公共代理兜底。
- **网页搜索源**：搜索地址模板里必须含 `{kw}` 占位符。
- **代理白名单**：`balanced` 模式下接口域名要写进 `proxy-allowlist.json`（子域名自动包含），视频分片域名不用加。改完重启服务生效。

### 3. AI 助手（可选）

AI 面板 → 设置里填 Base URL、Key、模型名，任何 OpenAI 兼容接口都可以（DeepSeek、OpenAI 等）。Key 只存在浏览器本地（`localStorage`），服务端不经手。可以同时存多个模型，推荐时由多个模型各给一批片名再取交集。

---

## 几个实现细节

**为什么必须有一个同源代理。** 苹果CMS 采集接口默认不给 CORS 头，浏览器直连会被拦。`/proxy` 让前端把请求换成同源，顺便做三件前端做不了的事：改写 m3u8 里的相对分片地址、把 403/451 的域名缓存 90 秒避免整条线路空转、给一次播放里学到的 CDN 域名发 30 分钟通行证。

**为什么压缩放在构建期。** Render 免费实例只有 0.1 核，请求时实时压缩会让每个请求多几百毫秒。`build.js` 构建时压一次生成 `.br/.gz`，运行时直接吐文件，压不动的时候还能回退到源文件。

**为什么分片要预取。** 实测单条 HTTP/2 连接约 0.35–0.45 Mbps，而片源码率 0.8–1.3 Mbps——一条连接刚好不够，缓冲被慢慢吃空就成了「转圈—追平—再转圈」。`net-boost` 提前 5 段并行下载、大分片拆 3 路，实测能到 2 Mbps 以上。

**为什么允许降清晰度。** 免费实例带宽有限，与其一直转圈，不如按实测带宽压住 `autoLevelCapping`，先降一档把画面放出来，网络恢复再升回去。

**为什么账户数据要「合并」而不是「覆盖」。** 多设备同时在线时整段覆盖会把另一台刚收藏的条目冲掉。现在按 key 取并集、时间新的优先，删除留墓碑，云端写失败就记待同步标记，下次联网补推。

---

## 常见问题

**页面卡在加载 / 一片黑？** 先看 `/healthz` 是否返回 `ok`。Render 免费实例闲置会休眠，首次访问要等 30 秒左右。

**搜索没结果？** 片源接口失效是常态（跑路、换域名、防盗链）。用「设置 → 操作习惯 → 数据源自动查找」跑一次实测，把当天能播的源勾进来；或者手动加一个已知可用的苹果CMS 接口。

**某部片子有结果但播不动？** 详情页换一条线路试试。播放失败会自动给线路降权，连续失败 3 次的线路会被暂停 24 小时，之后自动恢复。

**「链接下载」提示服务器没有引擎？** 说明构建阶段没装上 yt-dlp。看 `/api/dl/diag` 的输出了解实例里到底有什么；换 `render-build.sh` 里的镜像源重试，或改用 Docker 部署（镜像里已内置）。

**国内打不开 Supabase / 登录失败？** 直连 Supabase 在国内可能不通，登录页点「切换为本地账户」即可离线使用，数据留在本机。

---

## 免责声明

本项目只做**搜索聚合与播放器外壳**，不存储、不转码、不上传任何影片资源；所有内容均来自第三方公开的采集接口，版权归原权利人所有。请仅用于个人学习与技术研究，不要用于商业用途或公开传播侵权内容。因使用本项目产生的任何法律与版权问题，由使用者自行承担。

---

## 协议

MIT License

反馈与建议：QQ 2169215579
