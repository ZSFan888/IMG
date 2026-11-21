import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ImagePlus,
  UploadCloud,
  Moon,
  Sun,
  Settings,
  ArrowUpRight,
  Check,
  Copy,
  X,
  Image,
  ShieldCheck,
  Layers,
  Link,
  RefreshCw,
  HardDrive,
  AlertCircle,
} from "lucide-react";
import "./style.css";
import { uploadDirect } from "./upload.js";
const MAX = 50 * 1024 * 1024;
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
const bytes = (n) =>
  n >= 1024 * 1024
    ? (n / 1024 / 1024).toFixed(1) + " MB"
    : (n / 1024).toFixed(1) + " KB";
function App() {
  const [items, setItems] = useState(loadHistory),
    [config, setConfig] = useState(null),
    [configError, setConfigError] = useState(""),
    [format, setFormat] = useState("URL"),
    [drag, setDrag] = useState(false),
    [notice, setNotice] = useState(""),
    [theme, setTheme] = useState(
      document.documentElement.dataset.theme || "light",
    ),
    [token, setToken] = useState(""),
    [view, setView] = useState("all"),
    [preview, setPreview] = useState(null);
  const input = useRef(),
    settings = useRef(),
    viewer = useRef(),
    requests = useRef(new Map()),
    queue = useRef([]),
    running = useRef(false),
    urls = useRef(new Set());
  const refresh = () => {
    setConfigError("");
    fetch("/api/config")
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then(setConfig)
      .catch(() => setConfigError("无法连接上传服务，请确认后端已启动。"));
  };
  useEffect(() => {
    refresh();
    return () => {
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
    try {
      while (queue.current.length) {
        const item = queue.current.shift();
        await upload(item);
      }
    } finally {
      running.current = false;
    }
  }
  async function upload(item) {
    if (config?.uploadMode === "direct-lfs") {
      const controller = new AbortController();
      requests.current.set(item.id, { abort: () => controller.abort() });
      update(item.id, { status: "uploading", progress: 0 });
      try {
        const data = await uploadDirect(item.file, {
          token: item.token,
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
            token: undefined,
          });
          setNotice(item.name + " 上传成功");
        }
      } catch (error) {
        if (!controller.signal.aborted && error.name !== "AbortError") {
          update(item.id, { status: "error", error: error.message });
          setNotice(item.name + "：" + error.message);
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
      if (item.token) {
        try {
          xhr.setRequestHeader("Authorization", "Bearer " + item.token);
        } catch {
          update(item.id, {
            status: "error",
            error: "访问口令必须使用 ASCII 字符，请在设置中修改。",
          });
          requests.current.delete(item.id);
          resolve();
          return;
        }
      }
      xhr.timeout = 300000;
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable)
          update(item.id, {
            progress: Math.min(99, Math.round((e.loaded / e.total) * 100)),
          });
      };
      const finish = () => {
        requests.current.delete(item.id);
        resolve();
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
            token: undefined,
          });
          setNotice(item.name + " 上传成功");
        } catch (e) {
          update(item.id, { status: "error", error: e.message });
          setNotice(item.name + "：" + e.message);
        }
        finish();
      };
      xhr.onerror = () => {
        update(item.id, { status: "error", error: "网络连接失败，请重试" });
        setNotice(item.name + "：网络连接失败，请重试。");
        finish();
      };
      xhr.ontimeout = () => {
        update(item.id, {
          status: "error",
          error: "上传超时，请检查仓库后重试",
        });
        finish();
      };
      xhr.onabort = finish;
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
      setNotice("请先在服务端配置 Hugging Face 仓库和 Token。");
      return;
    }
    if (config.requiresAuth && !token) {
      setNotice("请先在上传设置中填写访问口令。");
      settings.current.showModal();
      return;
    }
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
        token,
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
  }, [config, token]);
  function remove(item) {
    requests.current.get(item.id)?.abort();
    queue.current = queue.current.filter((i) => i.id !== item.id);
    if (item.local) {
      URL.revokeObjectURL(item.local);
      urls.current.delete(item.local);
    }
    setItems((old) => old.filter((i) => i.id !== item.id));
  }
  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice("已复制到剪贴板");
    } catch {
      setNotice("无法自动复制，请选中链接手动复制。");
    }
  }
  function toggleTheme() {
    const next = theme === "light" ? "dark" : "light";
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("img-theme", next);
    } catch {}
  }
  const done = items.filter((i) => i.status === "done"),
    active = items.filter((i) => ["queued", "uploading"].includes(i.status)),
    shown = items.filter((i) => view === "all" || i.status === "done");
  return (
    <>
      <a className="skip" href="#main">
        跳至上传区
      </a>
      <header>
        <a className="brand" href="/" aria-label="IMG 图床首页">
          <span className="brand-mark">
            <Image size={24} />
          </span>
          <span>
            IMG<span className="brand-divider">/</span>
            <span className="brand-name">图床</span>
          </span>
        </a>
        <nav aria-label="工具">
          <span className="header-note">每一张图片，都值得被分享。</span>
          <button
            className="icon-button"
            onClick={toggleTheme}
            aria-label={theme === "light" ? "切换深色模式" : "切换浅色模式"}
          >
            {theme === "light" ? <Moon size={19} /> : <Sun size={19} />}
          </button>
          <button
            className="icon-button"
            onClick={() => settings.current.showModal()}
            aria-label="上传设置"
          >
            <Settings size={19} />
          </button>
          <a
            className="github"
            href="https://huggingface.co/docs/hub/datasets"
            target="_blank"
            rel="noreferrer"
          >
            Hugging Face <ArrowUpRight size={14} />
          </a>
        </nav>
      </header>
      <main id="main">
        <div className="eyebrow">
          <span className="small-line" /> SIMPLE IMAGE HOSTING
        </div>
        <div className="hero">
          <div>
            <h1>
              轻松存储，<span>自在分享。</span>
            </h1>
            <p>让图片拥有一个链接，让灵感随处可见。</p>
          </div>
          <span className="storage-badge">
            <span className={config?.configured ? "dot" : "dot off"} />{" "}
            {config?.configured ? "Hugging Face 已配置" : "Hugging Face 存储"}
          </span>
        </div>
        {(configError || (config && !config.configured)) && (
          <div className="config-warning">
            <AlertCircle size={17} />
            <span>
              {configError ||
                "存储尚未配置。请在服务端设置 HF_TOKEN 和 HF_REPO 后开始上传。"}
            </span>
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
          <div className="upload-corner">
            UPLOAD YOUR IMAGES <span>↗</span>
          </div>
          <div className="upload-symbol">
            <UploadCloud size={36} strokeWidth={1.5} />
            <span className="symbol-spark">+</span>
          </div>
          <h2>{drag ? "松开鼠标，即刻上传" : "将图片拖到这里"}</h2>
          <p>或者点击下方按钮，选择你想分享的图片</p>
          <button className="primary" onClick={() => input.current.click()}>
            <ImagePlus size={18} />
            选择图片 <span>↑</span>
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
          <div className="upload-meta">
            <span>支持批量上传</span>
            <i />{" "}
            <span>
              单文件最大 <strong>50 MB</strong>
            </span>
            <i />
            <span>Ctrl / ⌘ + V 粘贴</span>
          </div>
          <div className="formats">
            JPG · PNG · GIF · WEBP · AVIF · BMP · TIFF · ICO
          </div>
        </section>
        <div className="benefits">
          <span>
            <ShieldCheck size={16} />
            Token 仅保存在服务端
          </span>
          <span>
            <Layers size={16} />
            保留原图，不压缩画质
          </span>
          <span>
            <Link size={16} />
            一键生成多格式外链
          </span>
        </div>
        <section className="results" aria-labelledby="results-title">
          <div className="section-heading">
            <div>
              <h2 id="results-title">
                上传记录 <span>{items.length.toString().padStart(2, "0")}</span>
              </h2>
              <p>记录仅保存在当前浏览器，清除记录不会删除云端图片。</p>
            </div>
            <button
              className="text-button"
              disabled={!done.length}
              onClick={() =>
                copy(done.map((i) => formatLink(i, format)).join("\n"))
              }
            >
              <Copy size={15} />
              复制全部
            </button>
          </div>
          <div className="result-toolbar">
            <div className="filters">
              <button
                aria-pressed={view === "all"}
                className={view === "all" ? "selected" : ""}
                onClick={() => setView("all")}
              >
                全部{items.length > 0 ? " " + items.length : ""}
              </button>
              <button
                aria-pressed={view === "done"}
                className={view === "done" ? "selected" : ""}
                onClick={() => setView("done")}
              >
                已完成{done.length > 0 ? " " + done.length : ""}
              </button>
            </div>
            <label className="format-select">
              链接格式
              <select
                value={format}
                onChange={(e) => setFormat(e.target.value)}
              >
                {["URL", "Markdown", "HTML", "BBCode"].map((f) => (
                  <option key={f}>{f}</option>
                ))}
              </select>
            </label>
          </div>
          {!shown.length ? (
            <div className="empty">
              <span className="empty-symbol">
                <Image size={27} strokeWidth={1.5} />
              </span>
              <h3>
                {view === "done" ? "还没有已完成的图片" : "还没有上传图片"}
              </h3>
              <p>
                {view === "done"
                  ? "上传完成后，你的图片链接会出现在这里。"
                  : "从第一张图片开始，分享你的精彩。"}
              </p>
            </div>
          ) : (
            <div className="file-list">
              {shown.map((item) => (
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
                      <span className={"file-status " + item.status}>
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
                          "上传中 " + (item.progress || 0) + "%"
                        )}
                      </span>
                    </div>
                    <div className="file-meta">
                      {bytes(item.size)}
                      <span>·</span>
                      {item.status === "uploading" && item.progress >= 99
                        ? "正在写入 Hugging Face…"
                        : item.status === "error"
                          ? item.error
                          : "原图存储"}
                    </div>
                    {item.status === "done" ? (
                      <div className="link-field">
                        <input
                          aria-label={item.name + " 的 " + format + " 链接"}
                          value={formatLink(item, format)}
                          readOnly
                          onFocus={(e) => e.target.select()}
                        />
                        <button
                          onClick={() => copy(formatLink(item, format))}
                          aria-label={"复制 " + item.name + " 链接"}
                        >
                          <Copy size={15} />
                        </button>
                      </div>
                    ) : item.status === "uploading" ? (
                      <progress
                        max="100"
                        value={item.progress || 0}
                        aria-label={item.name + " 上传进度"}
                      />
                    ) : item.status === "error" ? (
                      <button
                        className="retry"
                        onClick={() => {
                          queue.current.push({ ...item, token });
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
                </article>
              ))}
            </div>
          )}
          <div className="result-bottom">
            <span>
              <HardDrive size={14} />
              {done.length} 张已完成
              {active.length ? " · " + active.length + " 张处理中" : ""}
            </span>
            <button
              disabled={!items.length || active.length > 0}
              onClick={() => {
                items.forEach((i) => {
                  if (i.local) {
                    URL.revokeObjectURL(i.local);
                    urls.current.delete(i.local);
                  }
                });
                setItems([]);
                setNotice("已清空本地记录，云端图片不受影响。");
              }}
            >
              清空记录
            </button>
          </div>
        </section>
        <div className="policy">
          <ShieldCheck size={15} />
          <p>
            请勿上传违法、侵权或含有个人敏感信息的图片。拥有外链的人可查看图片，请谨慎分享。
          </p>
        </div>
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
      </main>
      <footer>
        <span className="footer-brand">
          IMG <span>简单上传，自在分享。</span>
        </span>
        <span>
          Powered by{" "}
          <a href="https://huggingface.co" target="_blank" rel="noreferrer">
            Hugging Face ↗
          </a>
          <i />
          50 MB / FILE
        </span>
      </footer>
      <dialog ref={settings} aria-labelledby="settings-title">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            settings.current.close();
            setNotice("上传设置已应用，仅在本次页面会话内保留。");
          }}
        >
          <div className="dialog-heading">
            <h2 id="settings-title">上传设置</h2>
            <button
              type="button"
              className="icon-button"
              onClick={() => settings.current.close()}
              aria-label="关闭上传设置"
            >
              <X size={20} />
            </button>
          </div>
          <p>Hugging Face Token 与仓库在服务端配置，无需在此输入。</p>
          <label htmlFor="upload-token">上传访问口令</label>
          <input
            id="upload-token"
            type="password"
            autoComplete="off"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="对应服务端 UPLOAD_TOKEN"
          />
          <p className="help">
            {config?.requiresAuth
              ? "当前服务需要访问口令。"
              : "本机模式可直接上传；公开部署需设置访问口令。"}
            口令不会写入本地存储。
          </p>
          <button className="primary" type="submit">
            应用设置
          </button>
        </form>
      </dialog>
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
