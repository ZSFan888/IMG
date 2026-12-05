import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  FilePlus,
  File,
  UploadCloud,
  Moon,
  Sun,
  X,
  RefreshCw,
  AlertCircle,
  ShieldCheck,
  Layers,
  Link,
  Image,
  Check,
  HardDrive,
  ChevronDown,
  History,
  Search,
  LoaderCircle,
  Download,
  Play,
} from "lucide-react";
import { previewMime } from "../shared/file-types.js";
import {
  BROWSER_UPLOAD_TIMEOUT_MS,
  MAX_UPLOAD_BYTES,
  MAX_UPLOAD_MIB,
} from "../shared/upload-limits.js";
import "./style.css";
import { uploadDirect } from "./upload.js";
import { uploadErrorMessage } from "./upload-errors.js";
import Admin from "./Admin.jsx";
const FORMATS = ["URL", "Markdown", "HTML", "BBCode"];
const FILE_URL = /^\/file\/\d{4}\/\d{2}\/\d{2}\/[a-zA-Z0-9.-]+$/;
const previewKind = (item) => previewMime(item.url || item.name)?.split("/")[0];
const isImage = (item) => previewKind(item) === "image";
function loadHistory() {
  try {
    return JSON.parse(localStorage.getItem("img-history") || "[]")
      .filter(
        (x) =>
          x &&
          typeof x.id === "string" &&
          typeof x.name === "string" &&
          Number.isFinite(x.size) &&
          typeof x.url === "string" &&
          FILE_URL.test(x.url),
      )
      .slice(0, 100)
      .map((x) => ({ ...x, status: "done" }));
  } catch {
    return [];
  }
}
function formatLink(item, format) {
  const url = new URL(item.url, location.origin).href;
  const name = item.name.replace(/[\[\]<>]/g, "");
  if (format === "Markdown")
    return (isImage(item) ? "!" : "") + "[" + name + "](" + url + ")";
  if (format === "HTML")
    return (
      (isImage(item) ? '<img src="' : '<a href="') +
      url +
      (isImage(item) ? '" alt="' : '">') +
      name.replaceAll("&", "&amp;").replaceAll('"', "&quot;") +
      (isImage(item) ? '" />' : "</a>")
    );
  if (format === "BBCode")
    return isImage(item) ? "[img]" + url + "[/img]" : "[url]" + url + "[/url]";
  return url;
}

async function writeClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // The fallback also supports local deployments served over HTTP.
    const field = document.createElement("textarea");
    field.value = text;
    field.readOnly = true;
    field.className = "clipboard-fallback";
    const focused = document.activeElement;
    document.body.append(field);
    field.select();
    try {
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      field.remove();
      focused?.focus({ preventScroll: true });
    }
  }
}

function CopyLink({ item, format }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef();
  const value = useRef();
  const text = formatLink(item, format);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    if (await writeClipboard(text)) {
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 3000);
    } else if (value.current) {
      // Leave the original text selected if the browser refuses clipboard access.
      const range = document.createRange();
      range.selectNodeContents(value.current);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    }
  }

  return (
    <button
      type="button"
      className={"link-field" + (copied ? " copied" : "")}
      aria-label={`${item.name} · ${format} · ${copied ? "已复制" : "复制链接"}`}
      onClick={copy}
    >
      <span className="link-content" aria-hidden={copied}>
        <span className="link-format">{format}</span>
        <span className="link-value" ref={value}>
          {text}
        </span>
      </span>
      {copied && (
        <span className="link-confirmation">
          <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
            <path pathLength="1" d="M4.5 12.5 9.5 17.5 19.5 7" />
          </svg>
          已复制
        </span>
      )}
    </button>
  );
}

const bytes = (n) =>
  n >= 1024 * 1024
    ? (n / 1024 / 1024).toFixed(1) + " MB"
    : (n / 1024).toFixed(1) + " KB";
function UploadRow({ item, expanded = false, onRetry, onPreview, onRemove }) {
  const progress = Math.max(0, Math.min(100, Number(item.progress) || 0));
  const kind = previewKind(item);
  return (
    <details
      className={"file-row file-row--" + item.status}
      open={expanded || item.status !== "done" ? true : undefined}
    >
      <summary className="file-summary">
        <span className="thumbnail">
          {isImage(item) ? (
            <img src={item.local || item.url} alt="" />
          ) : (
            <File size={22} aria-hidden="true" />
          )}
        </span>
        <span className="file-name" title={item.name}>
          {item.name}
        </span>
        <ChevronDown className="file-chevron" size={17} aria-hidden="true" />
      </summary>
      <div className="file-details">
        <div className="file-body">
          <div className="file-top">
            <span className={"file-status " + item.status} role="status">
              {item.status === "done" ? (
                <>
                  <Check size={13} />
                  已完成
                </>
              ) : item.status === "error" ? (
                "上传失败"
              ) : item.status === "queued" ? (
                "等待上传"
              ) : (
                <>
                  <LoaderCircle className="upload-spinner" size={13} />
                  上传中 {progress}%
                </>
              )}
            </span>
          </div>
          <div className="file-meta">
            {bytes(item.size)}
            <span>·</span>
            <span>
              {item.status === "error"
                ? item.error
                : item.status === "uploading" && item.progress >= 99
                  ? "正在保存文件…"
                  : "原文件存储"}
            </span>
          </div>
          {item.status === "uploading" ? (
            <div
              className="upload-progress"
              role="progressbar"
              aria-valuemin="0"
              aria-valuemax="100"
              aria-valuenow={progress}
              aria-label={item.name + " 上传进度"}
            >
              <span
                className="upload-progress-fill"
                style={{ width: progress + "%" }}
              />
            </div>
          ) : item.status === "error" ? (
            <button className="retry" onClick={() => onRetry(item)}>
              <RefreshCw size={13} />
              重试上传
            </button>
          ) : null}
        </div>
        {kind ? (
          <button
            className="icon-button"
            aria-label={"预览 " + item.name}
            onClick={() => onPreview(item)}
          >
            {kind === "image" ? <Image size={17} /> : <Play size={17} />}
          </button>
        ) : item.status === "done" && FILE_URL.test(item.url) ? (
          <a
            className="icon-button"
            href={item.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={"打开下载页 " + item.name}
          >
            <Download size={17} />
          </a>
        ) : null}
        <button
          className="icon-button remove"
          aria-label={
            (["queued", "uploading"].includes(item.status)
              ? "取消上传 "
              : "移除记录 ") + item.name
          }
          onClick={() => onRemove(item)}
        >
          <X size={17} />
        </button>
        {item.status === "done" && (
          <div className="link-list">
            {FORMATS.map((format) => (
              <CopyLink key={format} item={item} format={format} />
            ))}
          </div>
        )}
      </div>
    </details>
  );
}
function App() {
  const [items, setItems] = useState(loadHistory),
    [config, setConfig] = useState(null),
    [configError, setConfigError] = useState(""),
    [health, setHealth] = useState({ status: "checking", message: "" }),
    [sessionIds, setSessionIds] = useState(() => new Set()),
    [stats, setStats] = useState(null),
    [drag, setDrag] = useState(false),
    [notice, setNotice] = useState(""),
    [historyQuery, setHistoryQuery] = useState(""),
    [historyType, setHistoryType] = useState("all"),
    [theme, setTheme] = useState(
      document.documentElement.dataset.theme || "light",
    ),
    [preview, setPreview] = useState(null);
  const input = useRef(),
    viewer = useRef(),
    historyDialog = useRef(),
    statsRequest = useRef(),
    healthRequest = useRef(),
    configRequest = useRef(),
    requests = useRef(new Map()),
    queue = useRef([]),
    running = useRef(false),
    urls = useRef(new Set());
  function refreshStats() {
    statsRequest.current?.abort();
    const controller = new AbortController();
    statsRequest.current = controller;
    fetch("/api/stats", { signal: controller.signal, cache: "no-store" })
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then((data) => {
        if (!controller.signal.aborted) setStats(data);
      })
      .catch(() => {});
  }
  function refreshHealth() {
    healthRequest.current?.abort();
    const controller = new AbortController();
    healthRequest.current = controller;
    setHealth({ status: "checking", message: "" });
    fetch("/api/health", {
      cache: "no-store",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
    })
      .then(async (response) => {
        if (!response.ok) throw Error();
        const data = await response.json();
        if (!["connected", "error", "unconfigured"].includes(data.status))
          throw Error();
        if (!controller.signal.aborted) setHealth(data);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setHealth({
            status: "error",
            message: "无法检查存储连接，请稍后重试。",
          });
      });
  }
  const refresh = () => {
    configRequest.current?.abort();
    const controller = new AbortController();
    configRequest.current = controller;
    setConfigError("");
    fetch("/api/config", {
      cache: "no-store",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
    })
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then((data) => {
        if (!controller.signal.aborted) setConfig(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setConfigError("无法连接上传服务。");
      });
    refreshHealth();
  };
  useEffect(() => {
    refresh();
    refreshStats();
    return () => {
      statsRequest.current?.abort();
      healthRequest.current?.abort();
      configRequest.current?.abort();
      queue.current = [];
      requests.current.forEach((r) => r.abort());
      urls.current.forEach((u) => URL.revokeObjectURL(u));
    };
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem(
        "img-history",
        JSON.stringify(
          items
            .filter((i) => i.status === "done")
            .slice(0, 100)
            .map(({ id, name, size, type, url, createdAt, path }) => ({
              id,
              name,
              size,
              type,
              url,
              createdAt,
              path,
            })),
        ),
      );
    } catch {}
  }, [items]);
  const update = (id, changes) =>
    setItems((old) => old.map((i) => (i.id === id ? { ...i, ...changes } : i)));
  async function drain() {
    if (running.current) return;
    running.current = true;
    let uploaded = false;
    try {
      while (queue.current.length) {
        const item = queue.current.shift();
        if (await upload(item)) uploaded = true;
      }
    } finally {
      running.current = false;
      if (uploaded) {
        refreshStats();
        refreshHealth();
      }
    }
  }
  async function upload(item) {
    if (config?.uploadMode === "direct-lfs") {
      const controller = new AbortController();
      requests.current.set(item.id, { abort: () => controller.abort() });
      update(item.id, { status: "uploading", progress: 0 });
      try {
        const data = await uploadDirect(item.file, {
          signal: controller.signal,
          onProgress: (progress) => update(item.id, { progress }),
        });
        if (!controller.signal.aborted) {
          update(item.id, {
            ...data,
            id: item.id,
            status: "done",
            progress: 100,
            file: undefined,
          });
          return true;
        }
      } catch (error) {
        if (!controller.signal.aborted && error.name !== "AbortError") {
          update(item.id, {
            status: "error",
            error: uploadErrorMessage(error),
          });
        }
      } finally {
        requests.current.delete(item.id);
      }
      return;
    }
    return new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      requests.current.set(item.id, { abort: () => xhr.abort() });
      update(item.id, { status: "uploading", progress: 0 });
      xhr.open("POST", "/api/upload");
      xhr.timeout = BROWSER_UPLOAD_TIMEOUT_MS;
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable)
          update(item.id, {
            progress: Math.min(99, Math.round((e.loaded / e.total) * 100)),
          });
      };
      const finish = (uploaded = false) => {
        requests.current.delete(item.id);
        resolve(uploaded);
      };
      xhr.onload = () => {
        try {
          const data = JSON.parse(xhr.responseText);
          if (xhr.status < 200 || xhr.status >= 300)
            throw Error(
              typeof data.error === "string"
                ? data.error
                : data.error?.message || "上传失败，请重试",
            );
          if (!data.url) throw Error("服务返回了无效链接");
          update(item.id, {
            ...data,
            id: item.id,
            status: "done",
            progress: 100,
            file: undefined,
          });
          finish(true);
        } catch (e) {
          update(item.id, {
            status: "error",
            error: uploadErrorMessage(e, xhr.status),
          });
          finish();
        }
      };
      xhr.onerror = () => {
        update(item.id, {
          status: "error",
          error: uploadErrorMessage(new Error("网络连接失败")),
        });
        finish();
      };
      xhr.ontimeout = () => {
        update(item.id, {
          status: "error",
          error: uploadErrorMessage(new Error("上传超时")),
        });
        finish();
      };
      xhr.onabort = () => finish();
      const form = new FormData();
      form.append("file", item.file);
      try {
        xhr.send(form);
      } catch {
        update(item.id, {
          status: "error",
          error: uploadErrorMessage(new Error("网络连接失败")),
        });
        finish();
      }
    });
  }
  function addFiles(files) {
    if (!config?.configured) {
      if (!config && !configError) setNotice("上传服务正在连接，请稍候。");
      return;
    }
    setNotice("");
    const added = [];
    for (const file of files) {
      if (file.size > MAX_UPLOAD_BYTES) {
        setNotice(`${file.name} 超过 ${MAX_UPLOAD_MIB} MB，未加入上传。`);
        continue;
      }
      if (!file.size) {
        setNotice(file.name + " 是空文件，未加入上传。");
        continue;
      }
      const local = URL.createObjectURL(file);
      urls.current.add(local);
      added.push({
        id: crypto.randomUUID(),
        name: file.name,
        size: file.size,
        type: file.type,
        file,
        local,
        status: "queued",
      });
    }
    if (added.length) {
      setItems((old) => [...added, ...old]);
      setSessionIds(
        (old) => new Set([...old, ...added.map((item) => item.id)]),
      );
      queue.current.push(...added);
      void drain();
    }
  }
  useEffect(() => {
    const paste = (e) => {
      if (e.target.closest("input,textarea,dialog")) return;
      const files = [...(e.clipboardData?.files || [])];
      if (files.length) {
        e.preventDefault();
        addFiles(files);
      }
    };
    document.addEventListener("paste", paste);
    return () => document.removeEventListener("paste", paste);
  }, [config, configError]);
  function remove(item) {
    requests.current.get(item.id)?.abort();
    queue.current = queue.current.filter((i) => i.id !== item.id);
    if (item.local) {
      URL.revokeObjectURL(item.local);
      urls.current.delete(item.local);
    }
    setItems((old) => old.filter((i) => i.id !== item.id));
  }
  function clearCompleted() {
    const completed = new Set(
      items
        .filter((item) => sessionIds.has(item.id) && item.status === "done")
        .map((item) => item.id),
    );
    items.forEach((item) => {
      if (completed.has(item.id) && item.local) {
        URL.revokeObjectURL(item.local);
        urls.current.delete(item.local);
      }
    });
    setItems((old) =>
      old.map((item) =>
        completed.has(item.id) ? { ...item, local: undefined } : item,
      ),
    );
    setSessionIds((old) => {
      const next = new Set(old);
      completed.forEach((id) => next.delete(id));
      return next;
    });
  }
  function toggleTheme() {
    const next = theme === "light" ? "dark" : "light";
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("img-theme", next);
    } catch {}
  }
  function retryItems(candidates) {
    const retryable = candidates.filter(
      (item) =>
        item.status === "error" &&
        item.file &&
        !requests.current.has(item.id) &&
        !queue.current.some((queued) => queued.id === item.id),
    );
    const ids = new Set(retryable.map((item) => item.id));
    queue.current.push(...retryable);
    setItems((old) =>
      old.map((item) =>
        ids.has(item.id) ? { ...item, status: "queued", error: "" } : item,
      ),
    );
    void drain();
  }
  function cancelUnfinished() {
    // Empty the queue before aborting: abort handlers can advance the drain loop.
    queue.current = [];
    items
      .filter((item) => ["queued", "uploading"].includes(item.status))
      .forEach(remove);
  }
  const rowActions = {
    onRetry(item) {
      retryItems([item]);
    },
    onPreview(item) {
      setPreview(item);
      viewer.current.showModal();
    },
    onRemove: remove,
  };
  const sessionItems = items.filter((item) => sessionIds.has(item.id));
  const query = historyQuery.trim().toLocaleLowerCase();
  const filteredHistory = items.filter(
    (item) =>
      item.name.toLocaleLowerCase().includes(query) &&
      (historyType === "all" ||
        (historyType === "images" ? isImage(item) : !isImage(item))),
  );
  const connectionError =
    configError ||
    (config && !config.configured ? "文件存储尚未配置。" : health.message);
  const active = items.some((i) => ["queued", "uploading"].includes(i.status));
  const viewerKind = preview && previewKind(preview);
  return (
    <>
      <a className="skip" href="#main">
        跳至上传区
      </a>
      <header>
        <a className="brand" href="/" aria-label="IMG 文件分享首页">
          <img
            className="brand-mark"
            src="/img-logo.svg"
            width="39"
            height="39"
            alt=""
          />
          <span>
            IMG<span className="brand-divider">·</span>
            <span className="brand-name">文件分享</span>
          </span>
        </a>
        <nav aria-label="工具">
          <button
            className="icon-button"
            aria-label="历史记录"
            title="历史记录"
            aria-haspopup="dialog"
            aria-controls="upload-history"
            onClick={() => historyDialog.current.showModal()}
          >
            <History size={19} />
          </button>
          <button
            className="icon-button"
            onClick={toggleTheme}
            aria-label={theme === "light" ? "切换深色模式" : "切换浅色模式"}
          >
            {theme === "light" ? <Moon size={19} /> : <Sun size={19} />}
          </button>
        </nav>
      </header>
      <main id="main">
        <div className="eyebrow">
          <span className="small-line" /> FILE SHARING
        </div>
        <div className="intro">
          <p>上传图片、音视频或文档，生成分享链接。</p>
          <button
            type="button"
            className="storage-badge"
            onClick={refresh}
            disabled={health.status === "checking" && !configError}
            aria-label="重新检查存储连接"
            aria-busy={health.status === "checking"}
          >
            <span className={"dot " + (configError ? "off" : health.status)} />
            {configError
              ? "连接异常"
              : health.status === "checking"
                ? "连接中…"
                : health.status === "connected"
                  ? "服务已连接"
                  : health.status === "unconfigured"
                    ? "服务未连接"
                    : "连接异常"}
          </button>
        </div>
        {connectionError && (
          <div className="config-warning" role="alert">
            <AlertCircle size={17} />
            <span>{connectionError}</span>
            <button onClick={refresh} aria-label="重试连接检查">
              <RefreshCw size={16} />
            </button>
          </div>
        )}
        <section
          className={"upload-panel " + (drag ? "dragging" : "")}
          aria-label="上传文件"
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) setDrag(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            addFiles([...e.dataTransfer.files]);
          }}
        >
          <div className="upload-corner" aria-hidden="true">
            UPLOAD YOUR FILES
          </div>
          <div className="upload-symbol" aria-hidden="true">
            <UploadCloud size={36} strokeWidth={1.5} />
          </div>
          <p className="upload-guide">
            {drag ? "松开即可上传" : "拖拽文件到这里，或点击下方按钮选择文件"}
          </p>
          <button
            className="primary"
            disabled={!config?.configured || !!configError}
            onClick={() => input.current.click()}
          >
            <FilePlus size={18} />
            选择文件
          </button>
          <input
            ref={input}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              addFiles([...e.target.files]);
              e.target.value = "";
            }}
          />
          <div className="upload-meta">
            <span>支持批量上传</span>
            <i aria-hidden="true" />
            <span>
              单文件最大 <strong>{MAX_UPLOAD_MIB} MB</strong>
            </span>
            <i aria-hidden="true" />
            <span>Ctrl / ⌘ + V 粘贴</span>
          </div>
          <div className="formats">
            图片 · 文档 · 视频 · 音频 · 压缩包等文件
          </div>
        </section>
        <dl className="site-stats">
          <div>
            <dt>已存储</dt>
            <dd>
              {Number.isSafeInteger(stats?.fileCount)
                ? `${stats.fileCount.toLocaleString("zh-CN")} 个文件`
                : "—"}
            </dd>
          </div>
          <div>
            <dt>当前 IP</dt>
            <dd>{stats?.visitorIp || "—"}</dd>
          </div>
        </dl>
        <div className="benefits">
          <span>
            <Layers size={16} />
            保留原文件，不压缩
          </span>
          <span>
            <Link size={16} />
            一键生成多格式外链
          </span>
        </div>
        {sessionItems.length > 0 && (
          <section className="current-uploads" aria-labelledby="current-title">
            <div className="section-heading">
              <h2 id="current-title">
                本次上传 <span>{sessionItems.length}</span>
              </h2>
              <span className="session-count">
                {sessionItems.filter((item) => item.status === "done").length} /{" "}
                {sessionItems.length} 已完成
              </span>
              <div className="queue-actions">
                {sessionItems.some((item) => item.status === "error") && (
                  <button
                    className="clear-history"
                    onClick={() => retryItems(sessionItems)}
                  >
                    重试失败项
                  </button>
                )}
                {active && (
                  <button className="clear-history" onClick={cancelUnfinished}>
                    取消未完成
                  </button>
                )}
                <button
                  className="clear-history"
                  disabled={
                    !sessionItems.some((item) => item.status === "done")
                  }
                  onClick={clearCompleted}
                >
                  清除已完成
                </button>
              </div>
            </div>
            <div className="file-list">
              {sessionItems.map((item) => (
                <UploadRow key={item.id} item={item} expanded {...rowActions} />
              ))}
            </div>
          </section>
        )}
        <div className="notice" role="status">
          {notice && (
            <>
              <span>{notice}</span>
              <button aria-label="关闭提示" onClick={() => setNotice("")}>
                <X size={16} />
              </button>
            </>
          )}
        </div>
        <div className="policy">
          <ShieldCheck size={15} aria-hidden="true" />
          <p>
            请勿上传违法、侵权或含有个人敏感信息的图片。拥有外链的人可查看图片，请谨慎分享。
          </p>
        </div>
      </main>
      <dialog
        ref={historyDialog}
        id="upload-history"
        className="history-dialog"
        aria-labelledby="results-title"
      >
        <div className="section-heading">
          <div>
            <h2 id="results-title">
              历史记录 <span>{items.length.toString().padStart(2, "0")}</span>
            </h2>
            <p>记录仅保存在当前浏览器，清空记录不会删除云端文件。</p>
          </div>
          <div className="history-actions">
            <button
              className="clear-history"
              aria-label="清空本地上传记录"
              disabled={active || !items.length}
              onClick={() => {
                urls.current.forEach((url) => URL.revokeObjectURL(url));
                urls.current.clear();
                setItems([]);
              }}
            >
              清空记录
            </button>
            <button
              className="icon-button"
              aria-label="关闭历史记录"
              onClick={() => historyDialog.current.close()}
            >
              <X size={20} />
            </button>
          </div>
        </div>
        {items.length > 0 && (
          <div className="history-filters">
            <label className="history-search">
              <Search size={16} aria-hidden="true" />
              <input
                type="search"
                aria-label="搜索历史文件名"
                placeholder="搜索文件名"
                value={historyQuery}
                onChange={(event) => setHistoryQuery(event.target.value)}
              />
            </label>
            <select
              aria-label="历史文件类型"
              value={historyType}
              onChange={(event) => setHistoryType(event.target.value)}
            >
              <option value="all">全部文件</option>
              <option value="images">图片</option>
              <option value="files">其他文件</option>
            </select>
          </div>
        )}
        {!items.length ? (
          <div className="empty">
            <Image size={24} strokeWidth={1.5} aria-hidden="true" />
            <p>还没有上传文件</p>
            <span>上传文件后，可在这里查看和分享链接。</span>
          </div>
        ) : !filteredHistory.length ? (
          <div className="empty" role="status">
            <Search size={24} aria-hidden="true" />
            <p>没有匹配的文件</p>
            <button
              className="clear-history"
              onClick={() => {
                setHistoryQuery("");
                setHistoryType("all");
              }}
            >
              重置筛选
            </button>
          </div>
        ) : (
          <div className="file-list">
            {filteredHistory.map((item) => (
              <UploadRow key={item.id} item={item} {...rowActions} />
            ))}
          </div>
        )}
        <div className="result-bottom">
          <HardDrive size={14} aria-hidden="true" />
          {items.filter((item) => item.status === "done").length} 个已完成
          {active &&
            ` · ${items.filter((item) => ["queued", "uploading"].includes(item.status)).length} 个处理中`}
        </div>
      </dialog>
      <dialog
        ref={viewer}
        className="viewer"
        aria-label={
          viewerKind === "video"
            ? "视频预览"
            : viewerKind === "audio"
              ? "音频预览"
              : "图片预览"
        }
        onClose={() => setPreview(null)}
      >
        <div className="dialog-heading">
          <h2>{preview?.name}</h2>
          <button
            className="icon-button"
            aria-label="关闭预览"
            onClick={() => viewer.current.close()}
          >
            <X size={20} />
          </button>
        </div>
        {viewerKind === "video" ? (
          <video
            src={preview.url || preview.local}
            controls
            playsInline
            preload="metadata"
          />
        ) : viewerKind === "audio" ? (
          <audio
            src={preview.url || preview.local}
            controls
            preload="metadata"
          />
        ) : preview ? (
          <img src={preview.local || preview.url} alt={preview.name} />
        ) : null}
      </dialog>
    </>
  );
}
createRoot(document.getElementById("root")).render(
  location.pathname === "/admin" || location.pathname === "/admin/" ? (
    <Admin />
  ) : (
    <App />
  ),
);
