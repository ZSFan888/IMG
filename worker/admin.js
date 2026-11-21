import {
  DatabaseError,
  requireDatabase,
  initializeDatabase,
  requireMasterKey,
  constantTimeEqual,
  hashPassword,
  verifyPassword,
  hashSession,
  loadConfig,
  encryptToken,
} from "./db.js";

const COOKIE = "d1_admin_session";
const SESSION_SECONDS = 8 * 60 * 60;
const fail = (status, message) => {
  throw new DatabaseError(status, message);
};
const json = (data, status = 200, extra = {}) =>
  Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...extra,
    },
  });
function cookie(request, value, seconds) {
  const url = new URL(request.url);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  return (
    COOKIE +
    "=" +
    value +
    "; Path=/api/admin; HttpOnly; SameSite=Strict; Max-Age=" +
    seconds +
    (!local || url.protocol === "https:" ? "; Secure" : "")
  );
}
function sessionToken(request) {
  const values = (request.headers.get("Cookie") || "")
    .split(";")
    .map((v) => v.trim())
    .filter((v) => v.startsWith(COOKIE + "="));
  if (values.length !== 1) return "";
  const token = values[0].slice(COOKIE.length + 1);
  return /^[a-f0-9]{64}$/.test(token) ? token : "";
}
function sameOrigin(request) {
  const url = new URL(request.url);
  if (request.headers.get("Origin") !== url.origin)
    fail(403, "请从本站发起管理操作");
  if (
    url.protocol !== "https:" &&
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  )
    fail(400, "管理操作必须使用 HTTPS");
}
async function bodyJson(request) {
  if (
    !(request.headers.get("Content-Type") || "")
      .toLowerCase()
      .startsWith("application/json")
  )
    fail(415, "请使用 JSON 请求");
  if (Number(request.headers.get("Content-Length")) > 16384)
    fail(413, "请求体过大");
  if (!request.body) fail(400, "请求内容无效");
  const reader = request.body.getReader(),
    chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 16384) {
        await reader.cancel();
        fail(413, "请求体过大");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  let body;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    fail(400, "JSON 格式不正确");
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    fail(400, "请求内容无效");
  return body;
}
async function currentSession(request, db) {
  const token = sessionToken(request);
  if (!token) return null;
  return db
    .prepare(
      "SELECT s.user_id FROM admin_sessions s JOIN admin_users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?",
    )
    .bind(await hashSession(token), Date.now())
    .first();
}
async function createSession(request, db) {
  const token = [...crypto.getRandomValues(new Uint8Array(32))]
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("");
  const previous = sessionToken(request);
  const statements = [
    db
      .prepare("DELETE FROM admin_sessions WHERE expires_at <= ?")
      .bind(Date.now()),
  ];
  if (previous)
    statements.push(
      db
        .prepare("DELETE FROM admin_sessions WHERE token_hash = ?")
        .bind(await hashSession(previous)),
    );
  statements.push(
    db
      .prepare(
        "INSERT INTO admin_sessions (token_hash, user_id, expires_at, created_at) VALUES (?, 1, ?, ?)",
      )
      .bind(
        await hashSession(token),
        Date.now() + SESSION_SECONDS * 1000,
        new Date().toISOString(),
      ),
  );
  await db.batch(statements);
  return cookie(request, token, SESSION_SECONDS);
}
function credentials(body) {
  if (
    typeof body.username !== "string" ||
    !/^[a-zA-Z0-9_.@-]{3,64}$/.test(body.username)
  )
    fail(400, "用户名需为 3–64 位字母、数字或 _ . @ -");
  if (
    typeof body.password !== "string" ||
    body.password.length < 12 ||
    body.password.length > 1024
  )
    fail(400, "管理员密码需为 12–1024 个字符");
}
const safeSettings = (c) => ({
  repo: c.repo,
  revision: c.revision,
  private: c.private,
  hasToken: !!c.token,
});
const runtimeConfig = (env) => ({
  repo: typeof env?.HF_REPO === "string" ? env.HF_REPO.trim() : "",
  revision:
    typeof env?.HF_REVISION === "string" && env.HF_REVISION.trim()
      ? env.HF_REVISION.trim()
      : "main",
  private: !["false", "0", "no"].includes(
    String(env?.HF_PRIVATE ?? "true").toLowerCase(),
  ),
  token: typeof env?.HF_TOKEN === "string" ? env.HF_TOKEN : "",
});
function validRuntimeConfig(env) {
  const c = runtimeConfig(env);
  return !!(
    c.token &&
    /^[a-zA-Z0-9][a-zA-Z0-9_.-]*\/[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(c.repo) &&
    !c.repo.includes("..") &&
    /^[a-zA-Z0-9_-][a-zA-Z0-9_./-]{0,127}$/.test(c.revision) &&
    !c.revision.includes("..")
  );
}
async function updateSettings(body, env) {
  if (validRuntimeConfig(env))
    fail(
      409,
      "Hugging Face 已由 Cloudflare Variables 配置，请在 Worker 设置中修改",
    );
  if (
    typeof body.repo !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*\/[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(
      body.repo,
    ) ||
    body.repo.includes("..") ||
    body.repo.length > 200
  )
    fail(400, "仓库名称需为 owner/repo 格式");
  if (
    typeof body.revision !== "string" ||
    !/^[a-zA-Z0-9_-][a-zA-Z0-9_./-]{0,127}$/.test(body.revision) ||
    body.revision.includes("..")
  )
    fail(400, "分支名称无效");
  if (typeof body.private !== "boolean") fail(400, "仓库私有状态无效");
  if (
    body.token !== undefined &&
    (typeof body.token !== "string" ||
      body.token.length > 2048 ||
      (body.token && !/^[!-~]+$/.test(body.token)))
  )
    fail(400, "HF Token 格式无效");
  const db = requireDatabase(env),
    current = await loadConfig(env);
  const token = body.token || current.token;
  if (!token) fail(400, "首次配置必须提供 HF Token");
  const id = crypto.randomUUID();
  const encrypted = await encryptToken(env, token, id);
  // D1 batch is transactional; optimistic comparison prevents lost concurrent edits.
  const result = await db.batch([
    db
      .prepare(
        "INSERT INTO storage_configs (id, repo, revision, private, token_encrypted, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .bind(
        id,
        body.repo,
        body.revision,
        body.private ? 1 : 0,
        encrypted,
        new Date().toISOString(),
      ),
    db
      .prepare(
        "UPDATE site_settings SET current_config_id = ? WHERE id = 1 AND current_config_id IS ?",
      )
      .bind(id, current.id),
  ]);
  if (Number(result[1].meta.changes) !== 1)
    fail(409, "配置已被其他操作更新，请刷新后重试");
  return {
    repo: body.repo,
    revision: body.revision,
    private: body.private,
    hasToken: true,
  };
}
function pageNumber(url, name, fallback, max) {
  const value = url.searchParams.get(name);
  if (value === null) return fallback;
  if (
    !/^[1-9][0-9]*$/.test(value) ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) > max
  )
    fail(400, "分页参数无效");
  return Number(value);
}

export async function handleAdmin(request, env) {
  try {
    const db = requireDatabase(env);
    requireMasterKey(env);
    const url = new URL(request.url),
      path = url.pathname,
      method = request.method;
    if (!path.startsWith("/api/admin/"))
      return json({ error: "接口不存在" }, 404);
    if (!["GET", "POST", "PUT"].includes(method))
      return json({ error: "不支持此请求方法" }, 405);
    if (method !== "GET") sameOrigin(request);
    await initializeDatabase(env);
    if (path === "/api/admin/session" && method === "GET") {
      const [session, admin] = await Promise.all([
        currentSession(request, db),
        db.prepare("SELECT id FROM admin_users WHERE id = 1").first(),
      ]);
      return json({ authenticated: !!session, needsSetup: !admin });
    }
    if (path === "/api/admin/setup" && method === "POST") {
      const body = await bodyJson(request);
      if (!env.ADMIN_SETUP_TOKEN) fail(503, "请先配置 ADMIN_SETUP_TOKEN");
      if (
        typeof body.setupToken !== "string" ||
        body.setupToken.length > 1024 ||
        !constantTimeEqual(
          await hashSession(body.setupToken),
          await hashSession(env.ADMIN_SETUP_TOKEN),
        )
      )
        fail(401, "初始化令牌不正确");
      credentials(body);
      const result = await db
        .prepare(
          "INSERT OR IGNORE INTO admin_users (id, username, password_hash, created_at) VALUES (1, ?, ?, ?)",
        )
        .bind(
          body.username,
          await hashPassword(body.password),
          new Date().toISOString(),
        )
        .run();
      if (Number(result.meta.changes) !== 1)
        fail(409, "管理员已初始化，请登录");
      return json({ authenticated: true, needsSetup: false }, 201, {
        "Set-Cookie": await createSession(request, db),
      });
    }
    if (path === "/api/admin/login" && method === "POST") {
      const body = await bodyJson(request);
      if (
        typeof body.username !== "string" ||
        body.username.length > 64 ||
        typeof body.password !== "string" ||
        body.password.length > 1024
      )
        fail(400, "登录信息无效");
      const user = await db
        .prepare("SELECT username, password_hash FROM admin_users WHERE id = 1")
        .first();
      if (!user) fail(409, "请先初始化管理员");
      const validPassword = await verifyPassword(
        body.password,
        user.password_hash,
      );
      if (!constantTimeEqual(body.username, user.username) || !validPassword)
        fail(401, "用户名或密码不正确");
      return json({ authenticated: true, needsSetup: false }, 200, {
        "Set-Cookie": await createSession(request, db),
      });
    }
    if (!(await currentSession(request, db))) fail(401, "请先登录管理后台");
    if (path === "/api/admin/logout" && method === "POST") {
      await db
        .prepare("DELETE FROM admin_sessions WHERE token_hash = ?")
        .bind(await hashSession(sessionToken(request)))
        .run();
      return json({ authenticated: false }, 200, {
        "Set-Cookie": cookie(request, "", 0),
      });
    }
    if (path === "/api/admin/settings" && method === "GET") {
      if (validRuntimeConfig(env))
        return json({
          ...safeSettings(runtimeConfig(env)),
          source: "cloudflare",
        });
      return json({
        ...safeSettings(await loadConfig(env)),
        source: "database",
      });
    }
    if (path === "/api/admin/settings" && method === "PUT")
      return json(await updateSettings(await bodyJson(request), env));
    if (path === "/api/admin/files" && method === "GET") {
      const page = pageNumber(url, "page", 1, 1000000),
        pageSize = pageNumber(url, "pageSize", 20, 100);
      const query = url.searchParams.get("q") || "";
      if (query.length > 100) fail(400, "搜索关键词过长");
      const type = url.searchParams.get("type") || "all";
      if (!["all", "images", "files"].includes(type))
        fail(400, "文件类型筛选无效");
      const sort = url.searchParams.get("sort") || "newest";
      const orderBy = {
        newest: "created_at DESC, id DESC",
        oldest: "created_at ASC, id ASC",
        largest: "size DESC, created_at DESC, id DESC",
        smallest: "size ASC, created_at DESC, id DESC",
      }[sort];
      if (!orderBy) fail(400, "排序方式无效");
      const conditions = [],
        bindings = [];
      if (query.trim()) {
        conditions.push("instr(lower(name), lower(?)) > 0");
        bindings.push(query.trim());
      }
      if (type === "images") conditions.push("type LIKE 'image/%'");
      if (type === "files") conditions.push("type NOT LIKE 'image/%'");
      const where = conditions.length
        ? " WHERE " + conditions.join(" AND ")
        : "";
      const listBindings = [...bindings, pageSize, (page - 1) * pageSize];
      const recordsTable = validRuntimeConfig(env) ? "upload_records" : "files";
      const [rows, count] = await db.batch([
        db
          .prepare(
            "SELECT id, name, size, type, path, created_at AS createdAt, upload_ip AS uploadIp FROM " +
              recordsTable +
              where +
              " ORDER BY " +
              orderBy +
              " LIMIT ? OFFSET ?",
          )
          .bind(...listBindings),
        db
          .prepare("SELECT COUNT(*) AS total FROM " + recordsTable + where)
          .bind(...bindings),
      ]);
      return json({
        files: rows.results.map((row) => ({
          ...row,
          url:
            url.origin +
            "/file/" +
            row.path.split("/").map(encodeURIComponent).join("/"),
        })),
        total: Number(count.results[0].total),
        page,
        pageSize,
      });
    }
    if (path === "/api/admin/stats" && method === "GET") {
      const recordsTable = validRuntimeConfig(env) ? "upload_records" : "files";
      const row = await db
        .prepare(
          "SELECT COUNT(*) AS totalFiles, COALESCE(SUM(size), 0) AS totalBytes, " +
            "SUM(CASE WHEN created_at >= date('now') THEN 1 ELSE 0 END) AS todayFiles, " +
            "COALESCE(SUM(CASE WHEN created_at >= date('now') THEN size ELSE 0 END), 0) AS todayBytes FROM " +
            recordsTable,
        )
        .first();
      return json({
        totalFiles: Number(row.totalFiles),
        totalBytes: Number(row.totalBytes),
        todayFiles: Number(row.todayFiles),
        todayBytes: Number(row.todayBytes),
      });
    }
    const known = [
      "session",
      "setup",
      "login",
      "logout",
      "settings",
      "files",
      "stats",
    ].some((name) => path === "/api/admin/" + name);
    return json(
      { error: known ? "不支持此请求方法" : "接口不存在" },
      known ? 405 : 404,
    );
  } catch (error) {
    return json(
      {
        error:
          error instanceof DatabaseError
            ? error.message
            : "数据库操作失败，请检查绑定和迁移",
      },
      error instanceof DatabaseError ? error.status : 503,
    );
  }
}
