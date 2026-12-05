![IMG 图床标志](./public/img-logo.svg)

# IMG · Cloudflare + Hugging Face 图床

> 主部署目标是 **Cloudflare Workers + Static Assets**；Node 服务仅保留为本地开发 / 自托管备用方案。Workers 使用浏览器直传 Hugging Face LFS，Worker 不接收 50 MiB 图片主体。

一个独立的 React + Cloudflare Workers 图床（保留 Node.js 备用后端），界面参考 [img.131213.xyz](https://img.131213.xyz/)，存储原理参考 [CloudFlare-ImgBed](https://github.com/MarSeventh/CloudFlare-ImgBed)。不是仅有界面的演示；上传、文件校验及图片代理均在服务端实现。

## 功能

- 浅色 / 深色主题平滑过渡，桌面和手机布局；遵循系统减少动画偏好。
- 文件选择、拖拽、剪贴板图片粘贴、批量队列、上传进度、失败重试和取消请求。支持一键重试失败项、取消全部等待及上传中的文件；已完成的文件会保留。
- 保留原文件，支持图片、文档、视频、音频、压缩包等非空文件。单文件上限 **50 MiB = 52,428,800 字节**（界面简写 50 MB），前后端双重检查。
- JPG、PNG、GIF、WebP、AVIF、BMP、TIFF、ICO 按文件头识别，可在浏览器预览。MP4、WebM、MP3、WAV 等音视频可通过分享链接打开，实际播放取决于浏览器支持的编码。文档、压缩包、SVG 和 HTML 等文件先打开下载页，点击“下载”后获取原文件。伪装成图片的文件使用 `.bin` 后缀。
- 本次上传在首页直接展示进度、失败重试和成功结果，自动展开 URL、Markdown、HTML、BBCode 四种链接。点击链接复制，绿色边框与手写对勾反馈成功，无额外提示弹窗。普通文件生成下载链接，图片生成图片嵌入链接。
- 顶部钟表按钮打开历史记录；旧记录只显示缩略图和文件名，展开后显示详情与链接。支持按文件名搜索（忽略大小写），结合图片 / 其他文件筛选，筛选不会删除记录。刷新页面后，本次成功上传归入历史记录。
- 首页显示当前 Dataset 分支的文件总数（包含旧文件、图片及其他格式，排除根目录 README.md、.gitattributes、.gitignore、.huggingface 元数据），以及本站看到的当前访客 IP。文件总数会短暂缓存，上传完成后刷新；统计接口随请求读取 IP，不额外写入数据库。Cloudflare 成功上传的 IP 会随该文件元数据记录到 D1。
- 连接徽标通过服务端实际读取目标仓库与分支检查可用性，提供连接中、已连接、异常和重试状态。该检查确认读取可达性，写入权限和配额仍需实际上传验证；新仓库未创建时允许尝试首次上传。
- 最近 100 条成功上传记录保存在当前浏览器。移除 / 清空记录不删除远端文件；不是全站图库管理系统。
- 已配置加密密钥和管理员账户后，可打开 `/admin` 管理后台：查看 D1 上传记录、按文件名搜索、按图片 / 其他文件筛选、分页浏览上传 IP 和外链，并更新 Hugging Face Dataset 配置。
- 管理后台显示总文件数、总容量、今日上传数量和今日容量；文件记录支持按最新、最早、最大或最小排序。
- Hugging Face Token 仅在服务端使用。默认新建私有 Dataset，通过本服务公开图片外链，无需向访问者暴露凭据。
- 首次进入首页时自动初始化已绑定的 D1 表结构，无需手动运行初始迁移；重复访问与并发访问不会重置已有数据。

## Cloudflare 部署（推荐）

**按 [Cloudflare 仪表盘部署指南](./docs/cloudflare-dashboard.md) 操作即可全程在网页部署。** 在 Worker 的 **Bindings** 里选择 D1，绑定名填 `DB`，再到 **Settings → Builds → Connect** 连接 GitHub。不用复制数据库 ID、修改 `wrangler.jsonc` 或在本机运行 Wrangler。后续 GitHub 自动部署会沿用同一个 `DB` 绑定。

部署参数：项目类型为 **Workers**，名称 `img-hf`，生产分支 `main`，根目录留空（仓库根目录），构建命令 `npm run build`，部署命令 `npx wrangler deploy`。上传所需的 `HF_REPO` 和 `HF_TOKEN` 在 Worker 的 **Settings → Variables and Secrets** 设置。首次访问首页自动建表，无需手动执行 SQL。访客选择图片即可上传，无需输入口令。

### Wrangler 命令行（可选）

安装 Node.js 22.12+ 后，在项目目录运行以下命令。如果尚未绑定 `DB`，且登录账号有 D1 编辑权限，Wrangler 会创建并绑定数据库。要使用已有 D1，请先[在仪表盘选择它](./docs/cloudflare-dashboard.md#2-在仪表盘部署-worker-和绑定-d1)。部署后在仪表盘将 `HF_REPO` 设置为普通文本变量。

```powershell
npm ci
npx wrangler login
npm run cf:deploy
npx wrangler secret put HF_TOKEN
```

要在本地运行 Cloudflare Worker，将 [.dev.vars.example](./.dev.vars.example) 复制为 `.dev.vars` 并填写凭据及 Dataset 路径。启动后访问 Wrangler 显示的地址（通常为 `http://localhost:8787`），本地 D1 同样会自动建表。`npm run dev` 启动的是 Node 备用模式。

```powershell
Copy-Item .dev.vars.example .dev.vars
# 编辑 .dev.vars，填写 HF_TOKEN 与实际 Dataset 路径
npm run cf:dev
```

## 本机 / Node 备用模式

要求 **Node.js 22.12+**（推荐 Node 22 LTS）。

在终端进入项目后执行：

```powershell
cd D:\Code\IMG
npm ci
Copy-Item .env.example .env
```

编辑 `.env`，至少填入：

```dotenv
HF_TOKEN=hf_your_token
HF_REPO=your-username/image-bed
HF_PRIVATE=true
HF_REVISION=main
HOST=127.0.0.1
PORT=3000
```

1. 在 [Hugging Face](https://huggingface.co/settings/tokens) 创建具备写入权限的 Token。细粒度 Token 需要允许目标 Dataset 的读写；如需自动建库，还需要创建仓库权限。
2. `HF_REPO` 必须为 `用户名或组织名/仓库名`，仓库类型是 **Dataset**，不是 Model。可提前手动创建，也会在首次上传时尝试创建。
3. `HF_PRIVATE` 只决定**新建仓库**的可见性，不会修改现有仓库；现有仓库的公开 / 私有状态请在 Hugging Face 网站确认。
4. 建议保持 `HF_REVISION=main`。自定义分支需要事先存在。

### 开发模式

```powershell
npm run dev
```

访问 `http://127.0.0.1:5173`；Vite 将 `/api` 和 `/file` 转发给 `http://127.0.0.1:3000`。改后端端口时同步修改 `vite.config.js`。

### 生产模式

```powershell
npm run build
npm start
```

访问 `http://127.0.0.1:3000`，Node 服务同时提供构建后的前端、上传接口和图片代理。不要直接双击 HTML 文件。修改配置后重启服务。

## 存储原理

参考实现见 [huggingfaceAPI.js](https://github.com/MarSeventh/CloudFlare-ImgBed/blob/main/functions/utils/storage/huggingfaceAPI.js)：

```text
浏览器 -> 本服务：校验请求、文件大小并识别图片签名（其他文件作为下载）
本服务 -> Hugging Face Hub：preupload -> LFS batch -> LFS 对象上传 -> commit
访问者 -> 本服务 /file/... -> Dataset resolve -> 流式返回原图
```

Node 备用后端用官方 `@huggingface/hub` SDK 完成仓库与 LFS 提交；Cloudflare Worker 使用原生 Fetch 实现 preupload、LFS batch、completion 与 NDJSON commit。Worker 不依赖 Node 文件系统或 Express。图片按 UTC 日期与随机 UUID 命名，避免用户文件名造成路径穿越和重名覆盖。仅 Node 备用模式将文件暂存于操作系统临时目录并在成功或失败后清理；Cloudflare Worker 不在磁盘暂存图片。

**两种运行模式**：Cloudflare Workers 采用浏览器直传 LFS，可在 basic 与 multipart 动作之间自适应，提交前由 Worker 验证对象总长及前 512 字节。对于 HF regular 模式，仅接受不超过 512 KiB 的原始文件并在 Worker 中检查 SHA-256 后提交。D1 用于管理 API 的账号、会话、加密配置及文件记录表；首次首页访问会自动创建这些表及公开上传记录表。上传成功后会把文件名、路径、大小、类型、时间和访客 IP 写入 `upload_records`，不保存 Token；D1 写入失败不会回滚已经完成的 Hugging Face 上传。当前首页历史记录仍保存在浏览器，D1 记录为后续跨设备历史和管理后台提供数据。Node 备用模式接收至 50 MiB 的文件并由服务端上传 HF，需要可写临时目录；Worker 不使用本地文件系统。

私有 Dataset 不等于私有外链：本服务的图片链接是可公开读取的随机链接，知道链接即可查看。不要上传机密内容。HF 的配额、可用性、服务条款和网络速度仍然适用；不要把个人 Dataset 当作有 SLA 的无限 CDN。

## Docker 部署

先创建并配置 `.env`，再执行：

```sh
docker compose up -d --build
```

默认仅将端口绑定在宿主机 `127.0.0.1:3000`。公开访问时请使用 HTTPS 反向代理。容器内部监听 `0.0.0.0`。容器构建 / 运行未在当前 Windows 环境验证。

Nginx 示例（替换域名并自行配置 TLS）：

```nginx
server {
    listen 443 ssl;
    server_name img.example.com;
    # ssl_certificate / ssl_certificate_key ...
    client_max_body_size 52m; # 包含 multipart 开销，实际文件上限由后端严格执行
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 360s;
        proxy_send_timeout 360s;
    }
}
```

**公开部署**：能访问站点的访客都可以上传，并消耗 Dataset 的存储配额。上传接口有进程内限流与并发保护；如果只想给特定用户使用，请在反向代理或网关限制访问。`HF_TOKEN` 不可放入 `VITE_*` 变量、源码、Git 或前端设置。

Node 模式默认从直连读取访客 IP。如果使用反向代理，在 `.env` 中将 `TRUST_PROXY` 设为实际代理 IP 或网段，并让代理覆盖 `X-Forwarded-For`（如上例）。Cloudflare Workers 无需设置此变量。

## API

- `GET /api/stats`：返回当前分支的文件总数 `fileCount`（排除根目录仓库元数据）和发出该请求的 IP `visitorIp`；某项不可用时返回 `null`。成功计数缓存 30 秒，读取失败缓存 5 秒，上传成功后失效。
- `GET /api/health`：只读检查目标 Dataset 分支，返回 `status`（`connected`、`error`、`unconfigured`）和不含凭据的 `message`；不创建仓库，不检查写入权限，响应禁止缓存。

### Cloudflare Workers

- `GET /api/config` 返回 `uploadMode: "direct-lfs"`，前端自动选择直传。
- `POST /api/upload/prepare` 签发绑定路径、SHA-256、大小、样本和 15 分钟有效期的票据。
- `POST /api/upload/complete` 使用签名票据中的固定地址完成分片，不接受任意目标 URL。
- `POST /api/upload/commit` 读取 LFS 对象的实际总长和前 512 字节校验后提交。
- `POST /api/upload/normal` 小于等于 512 KiB 的 HF regular 模式回退，原始 body + `X-Upload-Ticket`，一次返回已提交的 metadata。
- `GET /file/YYYY/MM/DD/UUID.ext` 流式图片代理，服务端 Token 不向跨域重定向目标转发。

### Node 备用后端

- `GET /api/config`：配置状态和最大文件字节数，不返回密钥。此状态仅表示配置已填写，并不表示已验证 HF 网络和权限。
- `POST /api/upload`：`multipart/form-data`，字段 `file`。每个请求一个文件，批量由前端队列逐张处理。
- `GET /file/YYYY/MM/DD/UUID.ext`：原图代理，不支持任意 URL 代理。

```sh
curl -F "file=@photo.png" http://127.0.0.1:3000/api/upload
```

上传成功返回 `201` 与 `id,name,size,type,path,url,createdAt`，`url` 是本站相对图片地址。失败返回非 2xx 状态和 `{ "error": "..." }`。

## 检查与测试

```sh
npm test
npx playwright install chromium
npm run test:ui
npm run build
```

服务端测试注入 mock 存储，不调用真实 HF；浏览器测试 mock API，用于交互和布局回归。无真实凭据时，这些测试不等于云端端到端上传验证。

测试涵盖 Node 原始上传、Worker 无口令上传 / 签名票据 / 对象验证 / normal 回退 / 分片完成 / 防跨站，以及浏览器 basic / multipart / 取消 / 重试 / 50 MiB 限制。另有 Chromium 主题、布局和直传界面回归。Cloudflare `wrangler deploy --dry-run` 可检查实际部署包，本地 `wrangler dev --local` 可启动 workerd 运行时。未验证：真实 Cloudflare 账号远端发布、真实 HF 凭据端到端、Docker 运行、屏幕阅读器、200% 缩放及其他浏览器。

## 故障排查

- **未配置**：Cloudflare 部署检查[运行时变量和密钥](./docs/cloudflare-dashboard.md#4-配置-worker-运行时变量和密钥)；Node 模式检查 `.env` 中的 Token 和仓库名，修改后重启。
- **403**：从图床当前域名打开页面再上传；Node 反向代理需保留公开域名的 `Host`。
- **413**：文件超过 50 MiB，或者反向代理的请求体上限过小。
- **415**：文件不是支持的位图格式；重命名文件扩展名不能绕过校验。
- **429 / 503**：请求过多或服务繁忙，稍后重试。
- **502 / 存储写入失败**：检查 Token 的 Dataset 写入权限、HF_REPO、分支、配额与服务器访问 huggingface.co 的网络。首次使用细粒度 Token 可手动建库后重试。
- **链接失效**：检查 HF 文件 / 仓库是否被删除，Token 是否过期，服务域名是否改变。
- **取消上传**：取消浏览器请求不保证撤销已经完成的云端提交；需要删除时请在 HF Dataset 中手动删除文件。

尚未提供用户账号、全站图库、云端删除、内容审核、图片压缩和到期清理。公网运营请根据需要补充审核与滥用处理机制。
