import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ImagePlus,
  UploadCloud,
  Moon,
  Sun,
  X,
  RefreshCw,
  AlertCircle,
} from "lucide-react";
import "./style.css";
import { uploadDirect } from "./upload.js";
const MAX = 50 * 1024 * 1024;
const FORMATS = ["URL", "Markdown", "HTML", "BBCode"];
const TYPES = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  "image/tiff",
  "image/x-icon",
  "image/vnd.microsoft.icon",
];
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
          /^\/file\/\d{4}\/\d{2}\/\d{2}\/[a-zA-Z0-9.-]+$/.test(x.url),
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
  if (format === "Markdown") return "![" + name + "](" + url + ")";
  if (format === "HTML")
    return (
      '<img src="' +
      url +
      '" alt="' +
      name.replaceAll("&", "&amp;").replaceAll('"', "&quot;") +
      '" />'
    );
  if (format === "BBCode") return "[img]" + url + "[/img]";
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
      timer.current = setTimeout(() => setCopied(false), 1800);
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
function App() {
  const [items, setItems] = useState(loadHistory),
    [config, setConfig] = useState(null),
    [configError, setConfigError] = useState(""),
    [stats, setStats] = useState(null),
    [drag, setDrag] = useState(false),
    [notice, setNotice] = useState(""),
    [theme, setTheme] = useState(
      document.documentElement.dataset.theme || "light",
    ),
    [preview, setPreview] = useState(null);
  const input = useRef(),
    viewer = useRef(),
    statsRequest = useRef(),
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
  const refresh = () => {
    setConfigError("");
    fetch("/api/config")
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then(setConfig)
      .catch(() => setConfigError("无法连接上传服务。"));
  };
  useEffect(() => {
    refresh();
    refreshStats();
    return () => {
      statsRequest.current?.abort();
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
      if (uploaded) refreshStats();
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
          update(item.id, { status: "error", error: error.message });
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
      xhr.timeout = 300000;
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
          update(item.id, { status: "error", error: e.message });
          finish();
        }
      };
      xhr.onerror = () => {
        update(item.id, { status: "error", error: "网络连接失败，请重试" });
        finish();
      };
      xhr.ontimeout = () => {
        update(item.id, {
          status: "error",
          error: "上传超时，请检查仓库后重试",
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
          error: "无法发起上传请求，请重试。",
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
      if (file.size > MAX) {
        setNotice(file.name + " 超过 50 MB，未加入上传。");
        continue;
      }
      if (
        !file.size ||
        !(
          TYPES.includes(file.type) ||
          (!file.type &&
            /\.(jpe?g|png|gif|webp|avif|bmp|tiff?|ico)$/i.test(file.name))
        )
      ) {
        setNotice(file.name + " 不是受支持的图片格式。");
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
  function toggleTheme() {
    const next = theme === "light" ? "dark" : "light";
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("img-theme", next);
    } catch {}
  }
  const active = items.some((i) => ["queued", "uploading"].includes(i.status));
  return (
    <>
      <a className="skip" href="#main">
        跳至上传区
      </a>
      <header>
        <a className="brand" href="/" aria-label="IMG 图床首页">
          <img
            className="brand-mark"
            src="/img-logo.svg"
            width="39"
            height="39"
            alt=""
          />
          <span>
            IMG<span className="brand-divider">/</span>
            <span className="brand-name">图床</span>
          </span>
        </a>
        <nav aria-label="工具">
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
        {(configError || (config && !config.configured)) && (
          <div className="config-warning">
            <AlertCircle size={17} />
            <span>{configError || "图片存储尚未配置。"}</span>
            <button onClick={refresh} aria-label="重新检查存储配置">
              <RefreshCw size={16} />
            </button>
          </div>
        )}
        <section
          className={"upload-panel " + (drag ? "dragging" : "")}
          aria-label="上传图片"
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
          <div className="upload-symbol" aria-hidden="true">
            <UploadCloud size={36} strokeWidth={1.5} />
          </div>
          <button
            className="primary"
            disabled={!config?.configured || !!configError}
            onClick={() => input.current.click()}
          >
            <ImagePlus size={18} />
            选择图片
          </button>
          <input
            ref={input}
            type="file"
            accept={TYPES.join(",")}
            multiple
            hidden
            onChange={(e) => {
              addFiles([...e.target.files]);
              e.target.value = "";
            }}
          />
          <p className="upload-meta">
            {drag ? "松开即可上传" : "支持拖拽和粘贴 · 单张最多 50 MB"}
          </p>
        </section>
        <dl className="site-stats">
          <div>
            <dt>已存储</dt>
            <dd>
              {Number.isSafeInteger(stats?.imageCount)
                ? `${stats.imageCount.toLocaleString("zh-CN")} 张`
                : "—"}
            </dd>
          </div>
          <div>
            <dt>当前 IP</dt>
            <dd>{stats?.visitorIp || "—"}</dd>
          </div>
        </dl>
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
        {items.length > 0 && (
          <section className="results" aria-labelledby="results-title">
            <div className="section-heading">
              <h2 id="results-title">上传记录</h2>
              <button
                className="clear-history"
                aria-label="清空本地上传记录"
                disabled={active}
                onClick={() => {
                  urls.current.forEach((url) => URL.revokeObjectURL(url));
                  urls.current.clear();
                  setItems([]);
                }}
              >
                清空记录
              </button>
            </div>
            <div className="file-list">
              {items.map((item) => (
                <article className="file-row" key={item.id}>
                  <button
                    className="thumbnail"
                    aria-label={"预览 " + item.name}
                    onClick={() => {
                      setPreview(item);
                      viewer.current.showModal();
                    }}
                  >
                    <img src={item.local || item.url} alt="" />
                  </button>
                  <div className="file-body">
                    <div className="file-top">
                      <h3 title={item.name}>{item.name}</h3>
                      {item.status !== "done" && (
                        <span className={"file-status " + item.status}>
                          {item.status === "error"
                            ? "上传失败"
                            : item.status === "queued"
                              ? "等待上传"
                              : (item.progress || 0) + "%"}
                        </span>
                      )}
                    </div>
                    <div className="file-meta">
                      {bytes(item.size)}
                      {item.status === "error" && <span>{item.error}</span>}
                    </div>
                    {item.status === "uploading" ? (
                      <progress
                        max="100"
                        value={item.progress || 0}
                        aria-label={item.name + " 上传进度"}
                      />
                    ) : item.status === "error" ? (
                      <button
                        className="retry"
                        onClick={() => {
                          queue.current.push(item);
                          update(item.id, { status: "queued", error: "" });
                          void drain();
                        }}
                      >
                        <RefreshCw size={13} />
                        重试上传
                      </button>
                    ) : null}
                  </div>
                  <button
                    className="icon-button remove"
                    aria-label={
                      (item.status === "uploading"
                        ? "取消上传 "
                        : "移除记录 ") + item.name
                    }
                    onClick={() => remove(item)}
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
                </article>
              ))}
            </div>
          </section>
        )}
      </main>
      <dialog
        ref={viewer}
        className="viewer"
        aria-label="图片预览"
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
        {preview && (
          <img src={preview.local || preview.url} alt={preview.name} />
        )}
      </dialog>
    </>
  );
}
createRoot(document.getElementById("root")).render(<App />);
