# IMG · Cloudflare + Hugging Face 图床

> 主部署目标是 **Cloudflare Workers + Static Assets**；Node 服务仅保留为本地开发 / 自托管备用方案。Workers 使用浏览器直传 Hugging Face LFS，Worker 不接收 50 MiB 图片主体。

一个独立的 React + Cloudflare Workers 图床（保留 Node.js 备用后端），界面参考 [img.131213.xyz](https://img.131213.xyz/)，存储原理参考 [CloudFlare-ImgBed](https://github.com/MarSeventh/CloudFlare-ImgBed)。不是仅有界面的演示；上传、鉴权及图片代理均在服务端实现。

## 功能

- 浅色 / 深色主题，桌面和手机布局。
- 文件选择、拖拽、剪贴板图片粘贴、批量队列、上传进度、失败重试和取消请求。
- 原图保存，单文件上限 **50 MiB = 52,428,800 字节**（界面简写 50 MB），前后端双重检查。
- JPG、PNG、GIF、WebP、AVIF、BMP、TIFF、ICO；服务端按文件头识别，不信任扩展名或客户端 MIME。禁止 SVG / HTML。
- URL、Markdown、HTML、BBCode 链接；单条 / 全部复制、图片预览。
- 最近 100 条成功上传记录保存在当前浏览器。移除 / 清空记录不删除远端文件；不是全站图库管理系统。
- Hugging Face Token 仅在服务端使用。默认新建私有 Dataset，通过本服务公开图片外链，无需向访问者暴露凭据。
- 首次进入首页时自动初始化已绑定的 D1 表结构，无需手动运行初始迁移；重复访问与并发访问不会重置已有数据。

## Cloudflare 部署（推荐）

要求 Node.js 22.12+ 和一个 Cloudflare 账号。在终端进入项目并安装依赖：

```powershell
cd D:\Code\IMG
npm ci
```

1. 创建 Cloudflare D1 数据库，将数据库名称和 ID 填入 [wrangler.jsonc](./wrangler.jsonc) 的 `d1_databases` 绑定；准备 Hugging Face Dataset 写入 Token 和仓库，如 `your-name/image-bed`。新仓库可由 Worker 自动创建。
2. 配置 `HF_REPO`、`HF_REVISION` 和 `HF_PRIVATE`。`HF_PRIVATE` 仅影响自动创建的仓库。首次部署前只需创建数据库：

```powershell
npx wrangler d1 create img-hf
```

将 create 命令输出的 `database_id` 填入 `wrangler.jsonc` 的 D1 绑定示例，取消注释后再部署：

```jsonc
"d1_databases": [
  { "binding": "DB", "database_name": "img-hf", "database_id": "填入真实数据库 ID" }
]
```

部署后首次访问 `/`（首页）、`/index.html`、`/admin` 或 `GET /api/config`，Worker 会自动建立所需表和索引并写入默认设置；直接访问管理 API 也会自动初始化。这里只初始化已绑定数据库的表结构，不会创建 Cloudflare 账号中的 D1 实例，也不会自动创建管理员或生成密钥。重复执行保留已有账号、配置、会话与文件记录；初始化失败返回 503，下次访问会重试。`migrations/0001_admin.sql` 保留作为手动初始化方式。
3. 先发布 Worker，再设置 Secrets；`secret put` 会更新已发布 Worker（不要写入 wrangler.jsonc、Git、前端变量）：

```powershell
npx wrangler login
npm run cf:deploy
npx wrangler secret put ENCRYPTION_KEY
npx wrangler secret put HF_TOKEN
```

`ENCRYPTION_KEY` 是用于保护 D1 中 HF Token 的 32 字节随机密钥，可用 `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"` 生成。首次打开 `/admin` 设置后台账号、Hugging Face 仓库与 Token、上传口令；HF Token 和上传口令分别加密保存或哈希保存。不要把任何密钥写入 wrangler.jsonc、Git 或前端变量。也可在 Cloudflare Dashboard → Workers & Pages → img-hf → Settings → Variables and Secrets 设置加密 Secret。

本地 Cloudflare runtime 开发使用 `.dev.vars`：

```powershell
Copy-Item .dev.vars.example .dev.vars
# 编辑 .dev.vars，填入 ENCRYPTION_KEY
npm run cf:dev
```

访问 Wrangler 显示的本机地址（通常 `http://localhost:8787`）。`npm run dev` 仍启动旧 Node 备用模式，不是 Cloudflare runtime。
本地同样由首次访问自动建表，无需执行 `d1 migrations apply`。

部署：

```powershell
npm run cf:deploy
```

Wrangler 将 `dist/` 和 Worker 一并发布。配置包含每个来源 IP 约 60 次 API 调用 / 60 秒的 [Rate Limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)；计数为每个 Cloudflare 地点近似限流。图片本体存放在 Hugging Face，后台账号、加密后的存储配置和上传记录保存在 D1；无需 KV 或 R2。

上传流程为浏览器 SHA-256 / 文件样本 → Worker 签发 15 分钟 LFS ticket → 浏览器直接 PUT LFS/S3（或按 Hugging Face 返回值分片）→ Worker 校验 LFS 对象长度 / 样本并提交 `lfsFile` commit → 图片通过 `/file/...` 由 Worker 私库代理。Token 不会发送给浏览器或 LFS 上传目标。**由于 Worker 不代理文件主体，Cloudflare 100 MB 请求体限制不影响 50 MiB 文件上传。**

请在 Cloudflare 的 **Workers & Pages → Create → Worker** 部署本项目；不是仅上传静态文件的 Pages 项目。也可连接 Git 仓库，Root directory 设为 `IMG`（如果仓库本身就是项目目录则留空），Build command 为 `npm run build`，Deploy command 为 `npx wrangler deploy`。仓库不要包含 `.env`、`.dev.vars` 或密钥。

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
UPLOAD_TOKEN=replace_with_a_long_random_ascii_password
HOST=127.0.0.1
PORT=3000
```

1. 在 [Hugging Face](https://huggingface.co/settings/tokens) 创建具备写入权限的 Token。细粒度 Token 需要允许目标 Dataset 的读写；如需自动建库，还需要创建仓库权限。
2. `HF_REPO` 必须为 `用户名或组织名/仓库名`，仓库类型是 **Dataset**，不是 Model。可提前手动创建，也会在首次上传时尝试创建。
3. `HF_PRIVATE` 只决定**新建仓库**的可见性，不会修改现有仓库；现有仓库的公开 / 私有状态请在 Hugging Face 网站确认。
4. 建议保持 `HF_REVISION=main`。自定义分支需要事先存在。
5. 公开部署或反向代理时必须设置 `UPLOAD_TOKEN`；浏览器右上角“上传设置”填写这个口令，**不是 HF_TOKEN**。口令只在当前页面内存中保留，刷新后重填。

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
浏览器 -> 本服务：校验上传口令、multipart、大小和图片签名
本服务 -> Hugging Face Hub：preupload -> LFS batch -> LFS 对象上传 -> commit
访问者 -> 本服务 /file/... -> Dataset resolve -> 流式返回原图
```

Node 备用后端用官方 `@huggingface/hub` SDK 完成仓库与 LFS 提交；Cloudflare Worker 使用原生 Fetch 实现 preupload、LFS batch、completion 与 NDJSON commit。Worker 不依赖 Node 文件系统或 Express。图片按 UTC 日期与随机 UUID 命名，避免用户文件名造成路径穿越和重名覆盖。仅 Node 备用模式将文件暂存于操作系统临时目录并在成功或失败后清理；Cloudflare Worker 不在磁盘暂存图片。

**两种运行模式**：Cloudflare Workers 与参考项目一样采用浏览器直传 LFS，可在 basic 与 multipart 动作之间自适应，提交前由 Worker 验证对象总长及前 512 字节；后台使用 D1 保存加密配置、会话和上传元数据。Node 备用模式接收至 50 MiB 的文件并由服务端上传 HF。Node 模式需要可写临时目录；Worker 不使用本地文件系统。对于 HF regular 模式，仅接受不超过 512 KiB 的原始图片并在 Worker 中检查 SHA-256 后提交。

私有 Dataset 不等于私有外链：本服务的图片链接是可公开读取的随机链接，知道链接即可查看。不要上传机密内容。HF 的配额、可用性、服务条款和网络速度仍然适用；不要把个人 Dataset 当作有 SLA 的无限 CDN。

## Docker 部署

先创建并配置 `.env`，再执行：

```sh
docker compose up -d --build
```

默认仅将端口绑定在宿主机 `127.0.0.1:3000`。公开访问应使用自己的 HTTPS 反向代理，并配置上传口令。容器内部监听 `0.0.0.0`。容器构建 / 运行未在当前 Windows 环境验证。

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

**安全部署**：不设置口令只适用于直接访问本机，不适用于 Docker、端口转发或反向代理。不要去掉代理头来绕过本机检查。上传接口有进程内限流与并发保护，多实例 / 公网高负载时请另配网关限流和带宽控制。`HF_TOKEN` 不可放入 `VITE_*` 变量、源码、Git 或前端设置。

## API

### Cloudflare Workers

- `GET /api/config` 返回 `uploadMode: "direct-lfs"`，前端自动选择直传。
- `POST /api/upload/prepare` 签发绑定路径、SHA-256、大小、样本和 15 分钟有效期的票据；始终需要 `UPLOAD_TOKEN`。
- `POST /api/upload/complete` 使用签名票据中的固定地址完成分片，不接受任意目标 URL。
- `POST /api/upload/commit` 读取 LFS 对象的实际总长和前 512 字节校验后提交。
- `POST /api/upload/normal` 小于等于 512 KiB 的 HF regular 模式回退，原始 body + `X-Upload-Ticket`，一次返回已提交的 metadata。
- `GET /file/YYYY/MM/DD/UUID.ext` 流式图片代理，服务端 Token 不向跨域重定向目标转发。

### Node 备用后端

- `GET /api/config`：配置状态、最大文件字节数、是否需要口令，不返回密钥。此状态仅表示配置已填写，并不表示已验证 HF 网络和权限。
- `POST /api/upload`：`multipart/form-data`，字段 `file`；启用口令时传 `Authorization: Bearer <UPLOAD_TOKEN>`。每个请求一个文件，批量由前端队列逐张处理。
- `GET /file/YYYY/MM/DD/UUID.ext`：原图代理，不支持任意 URL 代理，不需要上传口令。

```sh
curl -H "Authorization: Bearer YOUR_UPLOAD_TOKEN" -F "file=@photo.png" http://127.0.0.1:3000/api/upload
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

测试涵盖 Node 原始上传、Worker 签名票据 / 对象验证 / normal 回退 / 分片完成 / 防跨站，以及浏览器 basic / multipart / 取消 / 重试 / 50 MiB 限制。另有 Chromium 主题、布局和直传界面回归。Cloudflare `wrangler deploy --dry-run` 可检查实际部署包，本地 `wrangler dev --local` 可启动 workerd 运行时。未验证：真实 Cloudflare 账号远端发布、真实 HF 凭据端到端、Docker 运行、屏幕阅读器、200% 缩放及其他浏览器。

## 故障排查

- **未配置**：检查 `.env` 中的 Token、仓库名，修改后重启。
- **401**：上传设置口令需与服务端 `UPLOAD_TOKEN` 一致。
- **403 / 本机模式**：远程访问或代理部署需要设置上传口令。
- **413**：文件超过 50 MiB，或者反向代理的请求体上限过小。
- **415**：文件不是支持的位图格式；重命名文件扩展名不能绕过校验。
- **429 / 503**：请求过多或服务繁忙，稍后重试。
- **502 / 存储写入失败**：检查 Token 的 Dataset 写入权限、HF_REPO、分支、配额与服务器访问 huggingface.co 的网络。首次使用细粒度 Token 可手动建库后重试。
- **链接失效**：检查 HF 文件 / 仓库是否被删除，Token 是否过期，服务域名是否改变。
- **取消上传**：取消浏览器请求不保证撤销已经完成的云端提交；需要删除时请在 HF Dataset 中手动删除文件。

尚未提供用户账号、全站图库、云端删除、内容审核、图片压缩和到期清理。公网运营请根据需要补充审核与滥用处理机制。
