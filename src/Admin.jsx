import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileImage,
  HardDrive,
  LogOut,
  RefreshCw,
  Save,
  ShieldCheck,
} from "lucide-react";
import "./admin.css";

const PAGE_SIZE = 20;
function bytes(value) {
  const n = Math.max(0, Number(value) || 0);
  if (n < 1024) return n + " B";
  if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
  if (n < 1073741824) return (n / 1048576).toFixed(1) + " MB";
  return (n / 1073741824).toFixed(2) + " GB";
}
function date(value) {
  const parsed = new Date(value);
  return !value || Number.isNaN(parsed.valueOf())
    ? "—"
    : parsed.toLocaleString("zh-CN");
}
function fileHref(value) {
  // Only relative, same-origin file routes. Never render arbitrary API URLs as href.
  return typeof value === "string" &&
    /^\/file\/[a-zA-Z0-9._/-]+$/.test(value) &&
    !value.includes("..") &&
    !value.includes("//")
    ? value
    : null;
}
function Field({ id, label, hint, errorId, ...props }) {
  return (
    <div className="admin-field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        name={id}
        aria-describedby={
          [hint ? id + "-hint" : "", errorId].filter(Boolean).join(" ") ||
          undefined
        }
        {...props}
      />
      {hint && (
        <p id={id + "-hint"} className="admin-hint">
          {hint}
        </p>
      )}
    </div>
  );
}

export default function Admin() {
  const [session, setSession] = useState(null);
  const [sessionError, setSessionError] = useState("");
  const [authError, setAuthError] = useState("");
  const [invalidField, setInvalidField] = useState("");
  const [auth, setAuth] = useState({
    setupToken: "",
    username: "",
    password: "",
  });
  const [settings, setSettings] = useState(null);
  const [secrets, setSecrets] = useState({ token: "" });
  const [stats, setStats] = useState(null);
  const [records, setRecords] = useState({ files: [], total: 0, page: 1 });
  const [fileQuery, setFileQuery] = useState("");
  const [fileType, setFileType] = useState("all");
  const [fileSort, setFileSort] = useState("newest");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const heading = useRef(null);
  const generation = useRef(0);
  const reset = useCallback((message = "") => {
    generation.current++;
    setSession({ authenticated: false, needsSetup: false });
    setSettings(null);
    setStats(null);
    setRecords({ files: [], total: 0, page: 1 });
    setSecrets({ token: "" });
    setAuth({ setupToken: "", username: "", password: "" });
    setError("");
    setNotice(message);
  }, []);
  const api = useCallback(
    async (path, options = {}) => {
      const response = await fetch("/api/admin/" + path, {
        ...options,
        credentials: "same-origin",
        headers: {
          ...(options.body ? { "Content-Type": "application/json" } : {}),
          ...options.headers,
        },
      });
      let data = {};
      try {
        data = await response.json();
      } catch {
        /* 204 responses have no body. */
      }
      if (!response.ok) {
        const message =
          typeof data.error === "string"
            ? data.error
            : "请求失败，请稍后重试。";
        if (
          response.status === 401 &&
          !["login", "setup", "session"].includes(path)
        )
          reset("登录已过期，请重新登录。");
        const failure = new Error(message);
        failure.status = response.status;
        throw failure;
      }
      return data;
    },
    [reset],
  );
  const checkSession = useCallback(async () => {
    setSessionError("");
    try {
      setSession(await api("session"));
    } catch (e) {
      if (e.status === 401) reset();
      else setSessionError(e.message || "无法连接后台，请检查网络后重试。");
    }
  }, [api, reset]);
  useEffect(() => {
    checkSession();
    document.title = "管理后台 · IMG";
  }, [checkSession]);
  useEffect(() => {
    heading.current?.focus();
  }, [session?.authenticated, session?.needsSetup]);
  const load = useCallback(
    async (
      page = 1,
      includeSettings = false,
      query = "",
      type = "all",
      sort = "newest",
    ) => {
      const current = generation.current;
      setLoading(true);
      setError("");
      try {
        const [nextRecords, nextStats, nextSettings] = await Promise.all([
          api(
            "files?" +
              new URLSearchParams({
                page: String(page),
                pageSize: String(PAGE_SIZE),
                ...(query.trim() ? { q: query.trim() } : {}),
                ...(type !== "all" ? { type } : {}),
                ...(sort !== "newest" ? { sort } : {}),
              }),
          ),
          api("stats"),
          includeSettings ? api("settings") : Promise.resolve(null),
        ]);
        if (current !== generation.current) return;
        setRecords({
          files: Array.isArray(nextRecords.files) ? nextRecords.files : [],
          total: Number(nextRecords.total) || 0,
          page: Number(nextRecords.page) || page,
        });
        setStats(nextStats);
        if (nextSettings) setSettings(nextSettings);
      } catch (e) {
        if (current === generation.current && e.status !== 401)
          setError(e.message || "加载失败，请重试。");
      } finally {
        if (current === generation.current) setLoading(false);
      }
    },
    [api],
  );
  useEffect(() => {
    if (session?.authenticated) load(1, true);
  }, [session?.authenticated, load]);
  useEffect(() => {
    if (!session?.authenticated) return;
    const timer = setTimeout(
      () => load(1, false, fileQuery, fileType, fileSort),
      250,
    );
    return () => clearTimeout(timer);
  }, [fileQuery, fileType, fileSort]);
  async function submitAuth(event) {
    event.preventDefault();
    setAuthError("");
    setInvalidField("");
    setNotice("");
    if (
      !auth.username.trim() ||
      !auth.password ||
      (session.needsSetup && !auth.setupToken)
    ) {
      setAuthError("请填写所有必填字段。");
      setInvalidField(
        session.needsSetup && !auth.setupToken
          ? "setupToken"
          : !auth.username.trim()
            ? "username"
            : "password",
      );
      event.currentTarget.querySelector("input:invalid")?.focus();
      return;
    }
    if (session.needsSetup && auth.password.length < 12) {
      setAuthError("管理员密码至少需要 12 个字符。");
      setInvalidField("password");
      document.getElementById("admin-password")?.focus();
      return;
    }
    setAuthBusy(true);
    try {
      const setup = session.needsSetup;
      await api(setup ? "setup" : "login", {
        method: "POST",
        body: JSON.stringify(
          setup ? auth : { username: auth.username, password: auth.password },
        ),
      });
      setAuth({ setupToken: "", username: "", password: "" });
      setNotice(setup ? "初始化成功。" : "登录成功。");
      await checkSession();
    } catch (e) {
      setAuthError(e.message || "网络连接失败，请重试。");
    } finally {
      setAuthBusy(false);
    }
  }
  async function save(event) {
    event.preventDefault();
    if (settings.source === "cloudflare") return;
    setSaving(true);
    setError("");
    setNotice("");
    const current = generation.current;
    if (!settings.hasToken && !secrets.token) {
      setError("首次配置必须填写 HF Token。");
      setSaving(false);
      return;
    }
    const payload = {
      repo: settings.repo,
      revision: settings.revision,
      private: Boolean(settings.private),
    };
    if (secrets.token) payload.token = secrets.token;
    try {
      await api("settings", { method: "PUT", body: JSON.stringify(payload) });
      if (current !== generation.current) return;
      setSecrets({ token: "" });
      setNotice("配置已保存，密钥输入框已清空。");
      const next = await api("settings");
      if (current === generation.current) setSettings(next);
    } catch (e) {
      if (current === generation.current && e.status !== 401)
        setError(e.message || "保存失败，请重试。");
    } finally {
      setSaving(false);
    }
  }
  async function logout() {
    setError("");
    try {
      await api("logout", { method: "POST" });
      reset("已退出登录。");
    } catch (e) {
      if (e.status !== 401) setError(e.message || "退出失败，请重试。");
    }
  }
  const setAuthField = (key) => (e) =>
    setAuth((old) => ({ ...old, [key]: e.target.value }));
  const setSecret = (key) => (e) =>
    setSecrets((old) => ({ ...old, [key]: e.target.value }));
  const setSetting = (key) => (e) =>
    setSettings((old) => ({
      ...old,
      [key]: e.target.type === "checkbox" ? e.target.checked : e.target.value,
    }));
  const authenticated = session?.authenticated;
  const setup = session?.needsSetup;
  return (
    <div className="admin-app">
      <a className="admin-skip" href="#admin-content">
        跳至主要内容
      </a>
      <div className="admin-topbar">
        <a className="admin-brand" href="/" aria-label="IMG 图床首页">
          <img
            className="admin-brand-mark"
            src="/img-logo.svg"
            width="36"
            height="36"
            alt=""
          />
          IMG <small>管理控制台</small>
        </a>
        <a className="admin-home" href="/">
          <ArrowLeft size={15} aria-hidden="true" />
          返回图床
        </a>
      </div>
      <main
        id="admin-content"
        className={authenticated ? "admin-main" : "admin-main admin-auth-main"}
      >
        {!session ? (
          <section className="admin-auth-card">
            <h1 ref={heading} tabIndex={-1}>
              管理后台
            </h1>
            {sessionError ? (
              <>
                <p role="alert" className="admin-error">
                  {sessionError}
                </p>
                <button
                  className="admin-button admin-primary"
                  onClick={checkSession}
                >
                  重新连接
                </button>
              </>
            ) : (
              <p role="status">正在检查登录状态…</p>
            )}
          </section>
        ) : !authenticated ? (
          <section
            className="admin-auth-card"
            aria-labelledby="admin-auth-title"
          >
            <span className="admin-auth-icon">
              <ShieldCheck size={26} aria-hidden="true" />
            </span>
            <p className="admin-eyebrow">SECURE WORKSPACE</p>
            <h1 id="admin-auth-title" ref={heading} tabIndex={-1}>
              {setup ? "首次初始化" : "登录管理后台"}
            </h1>
            <p className="admin-subtitle">
              {setup
                ? "创建管理员账户，安全管理你的图床。"
                : "登录后管理存储配置与上传记录。"}
            </p>
            <p className="admin-notice" role="status">
              {notice}
            </p>
            <form onSubmit={submitAuth} noValidate aria-busy={authBusy}>
              {setup && (
                <Field
                  id="admin-setup-token"
                  label="初始化口令"
                  type="password"
                  autoComplete="off"
                  required
                  aria-invalid={invalidField === "setupToken"}
                  errorId={
                    invalidField === "setupToken"
                      ? "admin-auth-error"
                      : undefined
                  }
                  value={auth.setupToken}
                  onChange={setAuthField("setupToken")}
                  hint="使用 Cloudflare Secret ADMIN_SETUP_TOKEN 的值；仅用于首次初始化。"
                />
              )}
              <Field
                id="admin-username"
                label="用户名"
                type="text"
                autoComplete="username"
                required
                aria-invalid={invalidField === "username"}
                errorId={
                  invalidField === "username" ? "admin-auth-error" : undefined
                }
                value={auth.username}
                onChange={setAuthField("username")}
              />
              <Field
                id="admin-password"
                label={setup ? "管理员密码" : "密码"}
                type="password"
                autoComplete={setup ? "new-password" : "current-password"}
                required
                minLength={setup ? 12 : undefined}
                value={auth.password}
                onChange={setAuthField("password")}
                hint={
                  setup ? "至少 12 个字符，请使用独立的强密码。" : undefined
                }
                aria-invalid={invalidField === "password"}
                errorId={
                  invalidField === "password" ? "admin-auth-error" : undefined
                }
              />
              {authError && (
                <p id="admin-auth-error" className="admin-error" role="alert">
                  {authError}
                </p>
              )}
              <button
                className="admin-button admin-primary admin-full"
                type="submit"
                disabled={authBusy}
              >
                {authBusy ? "正在验证…" : setup ? "创建管理员" : "登录"}
              </button>
            </form>
            <p className="admin-security-note">
              <ShieldCheck size={14} aria-hidden="true" />
              会话由安全 Cookie 管理，密钥不会保存在浏览器本地。
            </p>
          </section>
        ) : (
          <>
            <div className="admin-page-heading">
              <div>
                <p className="admin-eyebrow">WORKSPACE OVERVIEW</p>
                <h1 ref={heading} tabIndex={-1}>
                  管理后台
                </h1>
                <p className="admin-subtitle">存储配置与上传记录，一目了然。</p>
              </div>
              <button className="admin-button admin-secondary" onClick={logout}>
                <LogOut size={16} aria-hidden="true" />
                退出登录
              </button>
            </div>
            <p className="admin-notice" role="status">
              {notice}
            </p>
            {error && (
              <p className="admin-error" role="alert">
                {error}
              </p>
            )}
            <section className="admin-stats" aria-label="存储统计">
              <article className="admin-stat">
                <span className="admin-stat-icon">
                  <FileImage size={20} aria-hidden="true" />
                </span>
                <div>
                  <p>文件总数</p>
                  <strong>{stats ? stats.totalFiles : "—"}</strong>
                  <span> 个文件</span>
                </div>
              </article>
              <article className="admin-stat">
                <span className="admin-stat-icon">
                  <FileImage size={20} aria-hidden="true" />
                </span>
                <div>
                  <p>今日上传</p>
                  <strong>{stats ? stats.todayFiles : "—"}</strong>
                  <span> 个文件</span>
                </div>
              </article>
              <article className="admin-stat">
                <span className="admin-stat-icon">
                  <HardDrive size={20} aria-hidden="true" />
                </span>
                <div>
                  <p>今日容量</p>
                  <strong>{stats ? bytes(stats.todayBytes) : "—"}</strong>
                </div>
              </article>
              <article className="admin-stat">
                <span className="admin-stat-icon">
                  <HardDrive size={20} aria-hidden="true" />
                </span>
                <div>
                  <p>存储量</p>
                  <strong>{stats ? bytes(stats.totalBytes) : "—"}</strong>
                </div>
              </article>
            </section>
            <section
              className="admin-panel"
              aria-labelledby="admin-settings-title"
            >
              <div className="admin-section-heading">
                <div>
                  <h2 id="admin-settings-title">存储配置</h2>
                  <p>Hugging Face Dataset 与上传访问控制</p>
                </div>
                <span className="admin-badge">
                  <ShieldCheck size={14} aria-hidden="true" />
                  私密配置
                </span>
              </div>
              {settings ? (
                settings.source === "cloudflare" ? (
                  <div className="admin-settings-form">
                    <p className="admin-settings-source">
                      Hugging Face 已连接，配置由 Cloudflare Worker 的 Variables
                      and Secrets 管理。 如需更改仓库或 Token，请在 Cloudflare
                      仪表盘修改 HF_REPO、HF_REVISION 和 HF_TOKEN。
                    </p>
                    <Field
                      id="admin-repo"
                      label="Dataset 仓库"
                      type="text"
                      value={settings.repo || ""}
                      readOnly
                    />
                    <Field
                      id="admin-revision"
                      label="分支 / Revision"
                      type="text"
                      value={settings.revision || "main"}
                      readOnly
                    />
                    <div className="admin-form-bottom">
                      <span className="admin-checkbox">
                        <ShieldCheck size={16} aria-hidden="true" />
                        服务已连接
                      </span>
                    </div>
                  </div>
                ) : (
                  <form
                    className="admin-settings-form"
                    onSubmit={save}
                    aria-busy={saving}
                  >
                    <Field
                      id="admin-repo"
                      label="Dataset 仓库"
                      type="text"
                      autoComplete="off"
                      required
                      placeholder="username/repository"
                      value={settings.repo || ""}
                      onChange={setSetting("repo")}
                    />
                    <Field
                      id="admin-revision"
                      label="分支 / Revision"
                      type="text"
                      autoComplete="off"
                      required
                      value={settings.revision || ""}
                      onChange={setSetting("revision")}
                    />
                    <Field
                      id="admin-hf-token"
                      label="HF Token"
                      type="password"
                      autoComplete="new-password"
                      value={secrets.token}
                      onChange={setSecret("token")}
                      placeholder={
                        settings.hasToken
                          ? "已配置，留空保持原密钥"
                          : "输入新的 HF Token"
                      }
                      hint={
                        (settings.hasToken ? "已配置。" : "尚未配置。") +
                        "原密钥不会回显；留空保持不变。"
                      }
                    />
                    <div className="admin-form-bottom">
                      <label className="admin-checkbox">
                        <input
                          type="checkbox"
                          checked={Boolean(settings.private)}
                          onChange={setSetting("private")}
                        />
                        使用私有仓库
                      </label>
                      <button
                        className="admin-button admin-primary"
                        type="submit"
                        disabled={saving || loading}
                      >
                        <Save size={16} aria-hidden="true" />
                        {saving ? "保存中…" : "保存配置"}
                      </button>
                    </div>
                  </form>
                )
              ) : (
                <p className="admin-loading">
                  {loading ? "正在加载配置…" : "配置加载失败，请刷新重试。"}
                </p>
              )}
            </section>
            <section
              className="admin-panel"
              aria-labelledby="admin-files-title"
            >
              <div className="admin-section-heading">
                <div>
                  <h2 id="admin-files-title">文件记录</h2>
                  <p>已上传文件及来源信息</p>
                </div>
                <button
                  className="admin-button admin-secondary"
                  onClick={() =>
                    load(records.page, !settings, fileQuery, fileType, fileSort)
                  }
                  disabled={loading || saving}
                >
                  <RefreshCw size={15} aria-hidden="true" />
                  {loading ? "加载中…" : "刷新"}
                </button>
              </div>
              <div className="admin-file-filters" aria-label="筛选文件记录">
                <label>
                  <span>搜索文件名</span>
                  <input
                    type="search"
                    aria-label="搜索文件名"
                    placeholder="输入文件名"
                    value={fileQuery}
                    onChange={(event) => setFileQuery(event.target.value)}
                  />
                </label>
                <label>
                  <span>文件类型</span>
                  <select
                    aria-label="文件类型筛选"
                    value={fileType}
                    onChange={(event) => setFileType(event.target.value)}
                  >
                    <option value="all">全部文件</option>
                    <option value="images">图片</option>
                    <option value="files">其他文件</option>
                  </select>
                </label>
                <label>
                  <span>排序</span>
                  <select
                    aria-label="文件排序"
                    value={fileSort}
                    onChange={(event) => setFileSort(event.target.value)}
                  >
                    <option value="newest">最新上传</option>
                    <option value="oldest">最早上传</option>
                    <option value="largest">文件最大</option>
                    <option value="smallest">文件最小</option>
                  </select>
                </label>
                {(fileQuery || fileType !== "all" || fileSort !== "newest") && (
                  <button
                    className="admin-button admin-secondary admin-filter-reset"
                    onClick={() => {
                      setFileQuery("");
                      setFileType("all");
                      setFileSort("newest");
                    }}
                  >
                    重置筛选
                  </button>
                )}
              </div>
              <div
                className="admin-table-scroll"
                tabIndex={0}
                role="region"
                aria-label="文件记录表格，可横向滚动"
              >
                <table className="admin-table">
                  <caption className="admin-sr-only">
                    文件名、大小、上传 IP、时间与链接
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">文件名</th>
                      <th scope="col">大小</th>
                      <th scope="col">上传 IP</th>
                      <th scope="col">上传时间</th>
                      <th scope="col">链接</th>
                    </tr>
                  </thead>
                  <tbody>
                    {records.files.length ? (
                      records.files.map((file, index) => {
                        const href = fileHref(file.url);
                        return (
                          <tr key={file.id || index}>
                            <td>
                              <span
                                className="admin-file-name"
                                title={file.name}
                              >
                                <FileImage size={16} aria-hidden="true" />
                                <span>{file.name || "未命名文件"}</span>
                              </span>
                            </td>
                            <td>{bytes(file.size)}</td>
                            <td>{file.uploadIp || "—"}</td>
                            <td>{date(file.createdAt)}</td>
                            <td>
                              {href ? (
                                <a
                                  className="admin-file-link"
                                  href={href}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  aria-label={
                                    "查看 " +
                                    (file.name || "文件") +
                                    "（新窗口）"
                                  }
                                >
                                  查看
                                  <ExternalLink size={12} aria-hidden="true" />
                                </a>
                              ) : (
                                <span className="admin-muted">链接不可用</span>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    ) : (
                      <tr>
                        <td colSpan={5} className="admin-empty">
                          {loading
                            ? "正在加载文件记录…"
                            : "暂无文件记录，上传后的文件将在这里显示。"}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="admin-pagination">
                <span role="status">
                  共 {records.total} 个文件 · 第 {records.page} /{" "}
                  {Math.max(1, Math.ceil(records.total / PAGE_SIZE))} 页
                </span>
                <div>
                  <button
                    className="admin-button admin-secondary"
                    aria-label="上一页"
                    disabled={loading || records.page <= 1}
                    onClick={() =>
                      load(
                        records.page - 1,
                        false,
                        fileQuery,
                        fileType,
                        fileSort,
                      )
                    }
                  >
                    <ChevronLeft size={16} aria-hidden="true" />
                    上一页
                  </button>
                  <button
                    className="admin-button admin-secondary"
                    aria-label="下一页"
                    disabled={
                      loading || records.page * PAGE_SIZE >= records.total
                    }
                    onClick={() =>
                      load(
                        records.page + 1,
                        false,
                        fileQuery,
                        fileType,
                        fileSort,
                      )
                    }
                  >
                    下一页
                    <ChevronRight size={16} aria-hidden="true" />
                  </button>
                </div>
              </div>
            </section>
          </>
        )}
      </main>
      <footer className="admin-footer">
        <Check size={13} aria-hidden="true" />
        IMG · 简单、安全的图床管理
      </footer>
    </div>
  );
}
