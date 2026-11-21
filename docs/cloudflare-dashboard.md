# 在 Cloudflare 网页仪表盘部署 IMG

本指南适用于 GitHub 私有仓库 [`ZSFan888/IMG`](https://github.com/ZSFan888/IMG) 的 `main` 分支。创建 **Cloudflare Worker** 并用 **Workers Builds** 从 GitHub 构建，Worker 与 Vite 生成的 `dist/` 会一起部署。整个过程可以在 Cloudflare、GitHub 和 Hugging Face 的网页完成；构建命令填入 Cloudflare 表单，由 Cloudflare 执行。

## 1. 准备 Hugging Face Dataset

1. 登录 Hugging Face，在 [New Dataset](https://huggingface.co/new-dataset) 创建 Dataset，例如 `你的用户名/image-bed`。建议选择 **Private**。复制实际路径，部署时使用形如 `owner/image-bed` 的值，不带 `https://huggingface.co/datasets/`。
2. 在 [Access Tokens](https://huggingface.co/settings/tokens) 创建 Token。优先选择 **Fine-grained** 并为目标 Dataset 开启读取与写入权限。若希望 Worker 自动创建仓库，Token 还需要对应账号或组织的建库权限；预先建好仓库可以避免扩大权限。
3. 将 Token 保存在密码管理器中。另生成一个长随机的 ASCII 口令作为 `UPLOAD_TOKEN`，例如 32 个以上字母和数字。这个口令用于首页的“上传设置”，与 Hugging Face Token 分开保存。

现有 Dataset 的公开范围在 Hugging Face 管理；`HF_PRIVATE` 只影响 Worker 自动创建的新仓库。即使 Dataset 是私有的，本站生成的 `/file/...` 外链仍可被知道链接的人访问。

## 2. 创建并绑定 D1

1. 登录 [Cloudflare 仪表盘](https://dash.cloudflare.com/)，选定部署 Worker 的账号，打开 [D1 SQL Database](https://dash.cloudflare.com/?to=/:account/workers/d1)（通常位于 **Storage & databases** 下）。点 **Create Database（创建数据库）**，命名为 `img-hf`。也可以使用同一账号下已经用于本项目的数据库。
2. 打开数据库详情，复制 **Database ID**（UUID）。初始数据库可以为空，无需在控制台执行建表 SQL。
3. 打开 GitHub 仓库根目录的 [`wrangler.jsonc`](https://github.com/ZSFan888/IMG/blob/main/wrangler.jsonc)，点铅笔图标 **Edit this file**。取消 `d1_databases` 示例的注释，填写上一步取得的名称和 ID，使其成为与 `assets` 平级的顶层字段。`binding` 必须是 `DB`，名称和 ID 必须属于同一个数据库。

   ```jsonc
   "d1_databases": [
     {
       "binding": "DB",
       "database_name": "img-hf",
       "database_id": "把这里替换成 Cloudflare 显示的数据库 UUID"
     }
   ],
   ```

4. 在同一文件里修改已有的 `vars` 对象，将 `HF_REPO` 改成第 1 步的真实 Dataset 路径。默认分支用 `main`；如果改为其他分支，先在 Hugging Face 创建该分支。保留已有的 `assets` 和 `run_worker_first` 配置。

   ```jsonc
   "vars": {
     "HF_REPO": "owner/image-bed",
     "HF_REVISION": "main",
     "HF_PRIVATE": "true"
   },
   ```

5. 选择 **Commit changes**，将配置提交到 `main`（若分支受保护，则开 PR 并合并）。D1 数据库 ID 和 Dataset 路径是资源标识；不需要把任何密钥写入 GitHub。

如果 Worker 已经导入，可在 **Worker → Bindings → Add binding → D1 database** 里选择数据库，变量名填 `DB`；仍要把相同的绑定写入 GitHub 的 `wrangler.jsonc`，让后续 Git 构建使用同一数据库。Git 构建以仓库中的配置为准，仅在网页里修改的普通变量和绑定可能被后续部署覆盖。

## 3. 从 GitHub 导入并部署 Worker

1. 在同一 Cloudflare 账号内打开 [Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages)，点 **Create application（创建应用）**，选择 **GitHub / Import a repository**。界面若先显示 **Workers** 和 **Pages** 两类，选择 **Workers**。已有 Worker 可从它的 **Settings → Builds → Connect** 连接仓库。
2. 按提示安装或授权 GitHub 的 **Cloudflare Workers and Pages** App。对私有仓库建议选择 **Only select repositories**，勾选 `ZSFan888/IMG`，返回 Cloudflare 并选中该仓库；仓库可继续保持私有。
3. 按下表填写构建设置。若初次导入窗口没有显示所有字段，保存后在 **Worker → Settings → Builds** 查看或调整，再触发一次构建。

   | 仪表盘字段 | 填写值 |
   | --- | --- |
   | Worker name / Project name | `img-hf`，必须与 `wrangler.jsonc` 的 `name` 一致；如需换名，先同步修改文件 |
   | Production branch | `main` |
   | Root directory | 留空，使用仓库根目录；如果界面要求输入，填 `/`。本仓库不需要填 `IMG` |
   | Build command | `npm run build` |
   | Deploy command | `npx wrangler deploy` |
   | Node.js | 22.12 或更新版本；默认满足时无需设置。版本过低时在 **Settings → Builds → Build variables and secrets** 设置 `NODE_VERSION` 为 `22` 后重试 |

4. 点 **Save and Deploy**。在 **Deployments → View build history** 查看日志：Vite 应生成 `dist/`，Wrangler 应显示静态资源和 `DB` 绑定，并发布 `worker/index.js`。静态资源目录由 `wrangler.jsonc` 的 `assets.directory` 指定，无需另填 Pages 的构建输出目录。
5. 回到 Worker **Overview**，复制 `https://img-hf.<你的子域>.workers.dev` 的真实网址。若未启用 `workers.dev`，在仪表盘注册子域并启用该 Worker 的 `workers.dev` 访问。首次部署成功时，如果还没添加运行时密钥，首页可以打开，但暂时不能上传。

## 4. 配置 Worker 运行时密钥

打开 **Workers & Pages → img-hf → Settings → Variables and Secrets → Add**。逐项选择类型 **Secret**，填写名称和值，最后点击 **Deploy** 让新配置生效。**Build variables and secrets** 只供构建进程使用，填在那里不会传给正在运行的 Worker。

| 名称 | 上传是否需要 | 填写内容 |
| --- | --- | --- |
| `HF_TOKEN` | 必需 | 第 1 步取得的 Hugging Face Dataset Token。 |
| `UPLOAD_TOKEN` | 必需 | 自己生成的上传口令；上传者在首页的“上传设置”输入它。 |
| `ENCRYPTION_KEY` | 否；使用 D1 管理 API 时必需 | 32 个随机字节的标准 Base64 文本，通常 44 个字符并以 `=` 结尾。用可信的本地随机数工具生成，粘贴时不带引号或换行。该密钥用于解密 D1 中的存储配置，换值可能导致旧配置无法读取。 |
| `ADMIN_SETUP_TOKEN` | 否；首次通过 API 创建管理员时必需 | 单独生成的强随机令牌，仅供管理 API 初始化使用。不要复用上传口令或 HF Token。 |

如果本机有 Node.js，可用以下命令生成管理 API 所需的加密密钥；只将结果填到 `ENCRYPTION_KEY`，不要提交到仓库：

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

当前版本的图床从 Worker 的 `HF_TOKEN`、`UPLOAD_TOKEN`、`HF_REPO`、`HF_REVISION` 和 `HF_PRIVATE` 读取上传设置。仓库有管理 API 和后台组件，但生产前端尚未接入 `/admin` 页面，管理 API 写入的 D1 配置也不会接管上传；上传成功不会自动写入 D1 文件记录表。配置好表中的两项必需 Secret 即可验收上传，无需先创建管理员。

## 5. 首次访问与验收

1. 打开上一步部署的 `workers.dev` 首页。首次请求会在已绑定的 D1 中创建所需的表、索引和默认设置，不会创建管理员，也不会覆盖已有数据。初始化不需要管理密钥；若 D1 初始化返回 `503`，检查绑定后刷新页面重试。
2. 在 **D1 SQL Database → img-hf → Console** 执行下面的只读查询，应看到 `admin_sessions`、`admin_users`、`files`、`site_settings` 和 `storage_configs`。如缺少表，先确认访问的是绑定了同一数据库的正式 Worker。

   ```sql
   SELECT name FROM sqlite_master
   WHERE type = 'table' AND name IN (
     'admin_sessions', 'admin_users', 'files', 'site_settings', 'storage_configs'
   )
   ORDER BY name;
   ```

3. 在浏览器访问同一域名的 `/api/config`，应返回 JSON，其中 `configured` 为 `true`，`requiresAuth` 为 `true`，`uploadMode` 为 `direct-lfs`，`maxFileSize` 为 `52428800`。`configured: true` 仅说明参数齐全且格式有效，不能验证 Hugging Face Token 权限。
4. 返回首页，点右上角 **上传设置**，填入 `UPLOAD_TOKEN`，点 **应用设置**。先选一张小 PNG 或 JPG（建议低于 512 KiB），上传成功后在新窗口打开复制的图片外链。确认能看到原图，也可以在 Hugging Face 的 Dataset 文件列表核对。若需要验证大图直传，再传一张超过 512 KiB 且不超过 50 MiB 的测试图，确认 Dataset 对该文件使用 LFS。

## 6. 自定义域名与后续更新

- 在 **Worker → Settings → Domains & Routes → Add → Custom Domain** 添加例如 `img.example.com` 的子域。域名所在 DNS 区域需已添加到同一个 Cloudflare 账号；按仪表盘提示处理同名 DNS 记录，等待 Cloudflare 签发 HTTPS 证书，再用新域名重测首页、`/api/config` 和图片外链。
- 如果需要把自定义域名随 Git 配置一起维护，可以在 `wrangler.jsonc` 顶层声明 `"routes": [{ "pattern": "img.example.com", "custom_domain": true }]`，用实际域名替换示例。已发出的链接使用当时的域名；停用旧域名前先确认这些链接是否需要保留。
- 连接 GitHub 后，推送到 `main` 会触发生产构建。到 **Deployments** 查看启用的版本；构建失败时先看 **View build history**，需要恢复时在部署历史选择可用版本。不要为常规更新新建 D1 数据库，重用原绑定即可。代码回滚不会回退 D1 数据或删除已上传的 Hugging Face 图片。

## 常见问题

| 现象 | 检查与处理 |
| --- | --- |
| Cloudflare 找不到私有仓库 | 检查 GitHub App 是否安装在仓库所有者账号，是否授权 `ZSFan888/IMG`，以及当前 GitHub 用户是否有该仓库访问权限。 |
| 构建错误：Worker 名称不一致 | 让仪表盘名称与 `wrangler.jsonc` 的 `name` 相同。根目录留空或填 `/`，确认 Cloudflare 能读到 `package.json` 和 `wrangler.jsonc`。 |
| 找不到 `dist/` 或 `/api/config` 返回 HTML / 404 | 检查构建命令是否成功、是否部署成 Worker 并包含静态资源，以及访问的是否为 Worker 的正式地址。 |
| Git 构建无法绑定 D1 | 确认 `database_id` 已换成真实 UUID、数据库在同一个 Cloudflare 账号，Workers Builds 的部署 API Token 对该账号有必要权限。查构建日志中的具体报错。 |
| 首页正常，但 D1 中没有项目表 | 在 **Bindings** 核对有名为 `DB` 的 D1 绑定，正式部署配置要保留 `assets.run_worker_first` 中的 `/`。若缺少 `DB`，首页仍可能打开，但不会执行建表。 |
| `/api/config` 显示 `configured: false` 或上传提示未配置 | 确认 `HF_REPO` 是 `owner/dataset`，而 `HF_TOKEN`、`UPLOAD_TOKEN` 已作为正式 Worker 的运行时 Secret 部署。 |
| 上传返回 `401` | 在首页重新输入当前 `UPLOAD_TOKEN`；不要输入 `HF_TOKEN` 或 `ADMIN_SETUP_TOKEN`。刷新页面后需重新填写上传口令。 |
| 上传返回 `502` 或提示仓库未启用 LFS | 检查 Token 是否有目标 Dataset 的读取与写入权限、仓库路径/分支是否存在、Hugging Face 配额和服务状态。先用小图验证读写权限；只在大图失败时进一步检查 `.gitattributes` 和 LFS 设置。 |
| API 返回 `429` | 等待约一分钟后重试；项目对上传 API 按来源 IP 限流，一张图可能发起多个请求。 |
| `workers.dev` 正常，自定义域名打不开 | 在 **Domains & Routes** 检查域名状态、DNS 冲突和证书签发，确认访问的是 HTTPS。 |

官方参考：[Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/)、[GitHub 授权](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/github-integration/)、[D1 创建与绑定](https://developers.cloudflare.com/d1/get-started/)、[Worker Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)、[自定义域名](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)。
