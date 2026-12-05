# 在 Cloudflare 网页仪表盘部署 IMG

本指南适用于 GitHub 私有仓库 [`ZSFan888/IMG`](https://github.com/ZSFan888/IMG) 的 `main` 分支。**在 Cloudflare 网页里部署 Worker、选择 D1，再连接 GitHub 即可。不用改 `wrangler.jsonc`，不用复制数据库 ID，也不用在本机运行命令。** D1 存放项目的管理数据，上传的原文件存放在 Hugging Face。

## 1. 准备 Hugging Face Dataset

1. 登录 Hugging Face，在 [New Dataset](https://huggingface.co/new-dataset) 创建 Dataset，例如 `你的用户名/image-bed`。建议选择 **Private**。复制实际路径，部署时使用形如 `owner/image-bed` 的值，不带 `https://huggingface.co/datasets/`。
2. 在 [Access Tokens](https://huggingface.co/settings/tokens) 创建 Token。优先选择 **Fine-grained** 并为目标 Dataset 开启读取与写入权限。若希望 Worker 自动创建仓库，Token 还需要对应账号或组织的建库权限；预先建好仓库可以避免扩大权限。

现有 Dataset 的公开范围在 Hugging Face 管理；`HF_PRIVATE` 只影响 Worker 自动创建的新仓库。即使 Dataset 是私有的，本站生成的 `/file/...` 外链仍可被知道链接的人访问。

## 2. 在仪表盘部署 Worker 和绑定 D1

1. 登录 [Cloudflare 仪表盘](https://dash.cloudflare.com/)，选定部署 Worker 的账号，打开 [D1 SQL Database](https://dash.cloudflare.com/?to=/:account/workers/d1)（通常位于 **Storage & databases** 下）。点 **Create database（创建数据库）**，例如命名为 `img-hf-db`。如果同一账号下已经有本项目的 D1，直接使用它，不必新建。数据库名称可以自定。
2. 打开 [Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages)。如果已有名为 `img-hf` 的 Worker，直接打开它。否则选择 **Create application（创建应用）→ Start with Hello World! → Get started**，名称填 `img-hf`，再点 **Deploy（部署）**。这个临时页面会在下一节由 GitHub 里的图床替换。
3. 打开 `img-hf` 的 **Bindings（绑定）→ Add binding（添加绑定）→ D1 database**。**Variable name（变量名称）** 填大写 `DB`，在下拉框选第 1 步的数据库，再点 **Add binding** 保存；如页面提示 **Deploy**，再点部署。已经有正确的 `DB` 绑定就直接保留，无需重复添加。

仓库只声明 `DB` 这个绑定名。GitHub 后续部署到同一个 Worker 时会沿用仪表盘选中的数据库。部署图床后，第一次打开首页会自动建表，已有数据会保留。

## 3. 连接 GitHub 并部署图床

1. 从 `img-hf` 的 **Settings（设置）→ Builds（构建）** 点 **Connect（连接）**，选择 GitHub。如果已经连接了正确的仓库，直接检查第 3 步的构建设置。
2. 按提示安装或授权 GitHub 的 **Cloudflare Workers and Pages** App。对私有仓库建议选择 **Only select repositories**，勾选 `ZSFan888/IMG`，返回 Cloudflare 并选中该仓库；仓库可继续保持私有。
3. 按下表填写构建设置。若初次导入窗口没有显示所有字段，保存后在 **Worker → Settings → Builds** 查看或调整，再触发一次构建。

   | 仪表盘字段                 | 填写值                                                                                                                                    |
   | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
   | Worker name / Project name | `img-hf`，与仓库预设名称一致                                                                                                              |
   | Production branch          | `main`                                                                                                                                    |
   | Root directory             | 留空，使用仓库根目录；如果界面要求输入，填 `/`。本仓库不需要填 `IMG`                                                                      |
   | Build command              | `npm run build`                                                                                                                           |
   | Deploy command             | `npx wrangler deploy`                                                                                                                     |
   | Node.js                    | 22.12 或更新版本；默认满足时无需设置。版本过低时在 **Settings → Builds → Build variables and secrets** 设置 `NODE_VERSION` 为 `22` 后重试 |

4. 保存连接；有 **Save and Deploy（保存并部署）** 就点它。到 **Deployments → View build history（查看构建历史）** 确认构建已启动。连接已有 Worker 后若没有自动构建，可以向 `main` 推送一次提交来触发（在 GitHub 网页更新 README 也可以）。构建日志应显示 `dist/` 静态资源和 `DB` 绑定。
5. 回到 Worker **Overview**，复制 `https://img-hf.<你的子域>.workers.dev` 的真实网址。若未启用 `workers.dev`，在仪表盘注册子域并启用该 Worker 的 `workers.dev` 访问。首次部署成功时，如果还没添加运行时密钥，首页可以打开，但暂时不能上传。

如果你已经从 **Import a repository** 直接导入，可以在该 Worker 的 **Bindings** 页面按第 2 节绑定 `DB`，然后重试构建。无 `DB` 绑定且构建令牌有 D1 编辑权限时，Wrangler 也能在首次部署自动创建并绑定 `img-hf-db`；先在网页绑定就不依赖构建过程自动建库。

## 4. 配置 Worker 运行时变量和密钥

打开 **Workers & Pages → img-hf → Settings → Variables and Secrets（变量和密钥）→ Add（添加）**，按表填写前两项，最后点击 **Deploy** 生效。后续 GitHub 构建会保留这些运行时设置。**Build variables and secrets** 仅供构建进程使用。

| 名称                | 类型             | 填写内容                                                                                                                       |
| ------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `HF_REPO`           | Text（普通文本） | 必填。填写实际 Dataset 路径，例如 `owner/image-bed`。                                                                          |
| `HF_TOKEN`          | Secret（密钥）   | 必填。第 1 节取得的 Hugging Face Dataset Token。                                                                               |
| `HF_REVISION`       | Text             | 可选。默认 `main`；改用其他分支前先在 Hugging Face 创建它。                                                                    |
| `HF_PRIVATE`        | Text             | 可选。默认 `true`，仅影响 Worker 自动创建的 Dataset。                                                                          |
| `ENCRYPTION_KEY`    | Secret           | 管理后台必填。32 个随机字节的标准 Base64 文本，通常 44 个字符并以 `=` 结尾。粘贴时不带引号或换行；修改可能导致旧配置无法读取。 |
| `ADMIN_SETUP_TOKEN` | Secret           | 首次在 `/admin` 创建管理员时必填。使用单独生成的强随机令牌。                                                                   |

如果本机有 Node.js，可用以下命令生成管理 API 所需的加密密钥；只将结果填到 `ENCRYPTION_KEY`，不要提交到仓库：

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

管理后台使用 D1 保存管理员会话和上传记录。首次打开 `/admin` 时，页面会要求输入 `ADMIN_SETUP_TOKEN` 并设置管理员密码；创建完成后使用管理员密码登录。`ENCRYPTION_KEY` 与 `ADMIN_SETUP_TOKEN` 均需在 **Settings → Variables and Secrets** 添加为 Secret，并在保存后重新部署。公开上传、图片读取和文件统计均直接读取 Cloudflare 运行时变量 `HF_REPO`、`HF_TOKEN`、`HF_REVISION`、`HF_PRIVATE`，不需要在 IMG 管理后台重复配置。管理后台检测到有效的 Cloudflare Hugging Face 配置时会显示连接状态，并从 D1 的 `upload_records` 展示上传文件和统计；此时配置页为只读。如需修改 Hugging Face 配置，请到 Cloudflare 仪表盘的 Worker Variables and Secrets 修改。

升级已有部署时，可以在 **Variables and Secrets** 删除旧的 `UPLOAD_TOKEN`。任何能访问站点的访客都可以上传；如需限定访问范围，可在 Cloudflare Access 或网关中设置访问策略。

## 5. 首次访问与验收

1. 打开上一步部署的 `workers.dev` 首页。首次请求会在已绑定的 D1 中创建所需的表、索引和默认设置，不会创建管理员，也不会覆盖已有数据。初始化不需要管理密钥；若 D1 初始化返回 `503`，检查绑定后刷新页面重试。
2. 若想检查建表结果，在 **D1 SQL Database → 你绑定的数据库 → Console** 执行下面的只读查询，应看到 `admin_sessions`、`admin_users`、`files`、`site_settings`、`storage_configs` 和 `upload_records`。这一步可以跳过，不影响部署。

   ```sql
   SELECT name FROM sqlite_master
   WHERE type = 'table' AND name IN (
     'admin_sessions', 'admin_users', 'files', 'site_settings',
     'storage_configs', 'upload_records'
   )
   ORDER BY name;
   ```

3. 在浏览器访问同一域名的 `/api/config`，应返回 JSON，其中 `configured` 为 `true`，`uploadMode` 为 `direct-lfs`，`maxFileSize` 为 `83886080`。`configured: true` 仅说明参数齐全且格式有效。首页会另行请求 `/api/health`，实际读取配置的 Dataset 分支，成功才显示“服务已连接”。若显示连接异常，点击状态徽标或警告旁的重试按钮重新检查。该检查确认读取可达性，写入权限与配额需下一步实际上传验证。尚未创建的仓库会提示未就绪；配置有效时仍可尝试首次上传自动建库。
4. 返回首页，点击“选择文件”选择一张小 PNG 或 JPG（建议低于 512 KiB）。“本次上传”直接显示进度和四种格式的链接，点击任一链接即可复制，绿色外框和手写对勾表示成功。上传失败可在当前文件下重试，上传中可取消。上传成功后在新窗口打开复制的图片外链。确认能看到原图，也可以在 Hugging Face 的 Dataset 文件列表核对。若需要验证大文件直传，再上传一个超过 512 KiB 且不超过 80 MiB 的测试文件，确认 Dataset 对该文件使用 LFS。
5. 上传一个 MP4 或 GIF，从“本次上传”复制 URL 并在新窗口打开，确认视频可播放或动图可直接查看。上传 TXT、PDF 或 ZIP 后，分享链接会打开下载页，点击“下载”可以保存原文件。单文件上限为 80 MiB。刷新后可点击主题切换左侧的钟表按钮打开历史记录，再展开对应文件查看链接。历史记录保存在当前浏览器，清空记录不会删除云端文件。
6. 上传区下方会显示当前 Dataset 分支的文件总数和当前访客 IP，无需新增绑定或变量。仓库中已有的图片、文档、视频等文件都计入，根目录 README.md、.gitattributes、.gitignore、.huggingface 仓库元数据不计入。成功计数最多缓存 30 秒，上传完成会主动刷新；若显示 `—`，请检查 Dataset 是否已创建，以及 Token 是否有读取权限。
7. 每次上传成功提交到 Hugging Face 后，Worker 会把公开上传记录写入绑定的 D1 `upload_records` 表，包含随机 ID、文件路径、原文件名、大小、类型、创建时间和 Cloudflare 提供的访客 IP。Token 不会写入 D1；如果 D1 临时不可用，文件仍保持上传成功。首次首页访问会自动创建该表，已有数据库不会被清空。
8. 批量上传时，可用“重试失败项”重新加入失败的文件，已完成的文件不会再次上传；“取消未完成”会中止当前请求并移除等待项，保留已完成和已失败的记录。“清除已完成”只收起本次上传的成功结果，历史记录仍然保留。取消请求不保证撤销已完成的云端提交。
9. 历史记录弹窗支持搜索文件名，并选择“全部文件”“图片”或“其他文件”。搜索忽略大小写与首尾空格，可和类型筛选组合使用；无匹配结果时点击“重置筛选”。筛选仅影响当前浏览器中的显示，无需增加 Cloudflare 变量、D1 表或绑定，也不会公开 D1 中其他访客的上传记录。
10. 如果已经配置 `ENCRYPTION_KEY`、`ADMIN_SETUP_TOKEN` 并完成管理员初始化，可打开 `https://你的域名/admin`。Worker 会把 `/admin` 与 `/admin/` 映射到前端应用入口，Static Assets 也启用了 SPA 回退，所以直接访问或刷新都能保持在管理后台地址。若看到首页，先在 **Deployments → View build history** 确认最新 GitHub 构建已经成功（本项目使用根文档响应，避免 `/index.html` 被 Cloudflare 规范化重定向到 `/`），再检查当前 Worker 是否绑定名称为 `DB` 的 D1。管理后台的“文件记录”支持按文件名搜索、图片 / 其他文件筛选和分页；筛选只查询 D1 中的上传元数据，不会删除 Hugging Face 文件。使用 Cloudflare Variables 配置时，页面直接显示仓库和分支并提示服务已连接，不会要求重复填写 Token；Hugging Face 配置需在 Cloudflare 仪表盘修改。仅当没有有效的 Cloudflare Hugging Face 配置、且正在使用历史 D1 加密配置时，管理后台才显示可编辑配置表单。
11. 管理后台统计卡片会显示全部文件数 / 容量，以及按 Cloudflare Worker 所在 UTC 日期计算的今日上传数量 / 容量。文件记录还可以按最新、最早、文件最大或文件最小排序。

## 6. 自定义域名与后续更新

- 在 **Worker → Settings → Domains & Routes → Add → Custom Domain** 添加例如 `img.example.com` 的子域。域名所在 DNS 区域需已添加到同一个 Cloudflare 账号；按仪表盘提示处理同名 DNS 记录，等待 Cloudflare 签发 HTTPS 证书，再用新域名重测首页、`/api/config` 和图片外链。
- 已发出的链接使用当时的域名；停用旧域名前先确认这些链接是否需要保留。
- 连接 GitHub 后，推送到 `main` 会触发生产构建并继续使用 `DB`。到 **Deployments** 查看启用的版本；构建失败时先看 **View build history**，需要恢复时在部署历史选择可用版本。代码回滚不会回退 D1 数据或删除已上传的 Hugging Face 图片。

## 常见问题

| 现象                                                    | 检查与处理                                                                                                                                                                           |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Cloudflare 找不到私有仓库                               | 检查 GitHub App 是否安装在仓库所有者账号，是否授权 `ZSFan888/IMG`，以及当前 GitHub 用户是否有该仓库访问权限。                                                                        |
| 构建错误：Worker 名称不一致                             | 确认连接的是名为 `img-hf` 的 Worker。根目录留空或填 `/`。                                                                                                                            |
| 找不到 `dist/` 或 `/api/config` 返回 HTML / 404         | 检查构建命令是否成功、是否部署成 Worker 并包含静态资源，以及访问的是否为 Worker 的正式地址。                                                                                         |
| Git 构建报 D1 权限或绑定错误                            | 到 **Bindings** 添加或确认大写 `DB`，下拉选择同一 Cloudflare 账号的数据库，保存后在构建历史点 **Retry build**。如果之前从 GitHub 新建但没有成功发布，先按第 2 节发布 Worker 并绑定。 |
| 首页正常，但 D1 中没有项目表                            | 确认 `DB` 已绑定并保存到当前 Worker；访问正式域名首页后，在 **D1 SQL Database** 中查看同一个数据库。首次访问会创建 `upload_records`，上传成功后才会出现记录。                        |
| `/api/config` 显示 `configured: false` 或上传提示未配置 | 确认 `HF_REPO` 是形如 `owner/dataset` 的运行时 Text，而 `HF_TOKEN` 已作为运行时 Secret 部署。                                                                                        |
| 上传返回 `502` 或提示仓库未启用 LFS                     | 检查 Token 是否有目标 Dataset 的读取与写入权限、仓库路径/分支是否存在、Hugging Face 配额和服务状态。先用小图验证读写权限；只在大图失败时进一步检查 `.gitattributes` 和 LFS 设置。    |
| API 返回 `429`                                          | 等待约一分钟后重试；项目对上传 API 按来源 IP 限流，一张图可能发起多个请求。                                                                                                          |
| `workers.dev` 正常，自定义域名打不开                    | 在 **Domains & Routes** 检查域名状态、DNS 冲突和证书签发，确认访问的是 HTTPS。                                                                                                       |

官方参考：[Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/)、[GitHub 授权](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/github-integration/)、[D1 创建与绑定](https://developers.cloudflare.com/d1/get-started/)、[Worker Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)、[自定义域名](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)。
