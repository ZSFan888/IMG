import {
  BROWSER_UPLOAD_TIMEOUT_MS,
  MAX_UPLOAD_BYTES,
  MAX_UPLOAD_MIB,
} from "../shared/upload-limits.js";

function aborted(signal) {
  if (signal?.aborted) throw new DOMException("上传已取消", "AbortError");
}

// Reading and Web Crypto cannot be interrupted, but cancellation must settle the
// upload immediately and must never allow a later API call to start.
function cancellable(work, signal) {
  aborted(signal);
  if (!signal) return Promise.resolve(work);
  return new Promise((resolve, reject) => {
    const cancel = () => reject(new DOMException("上传已取消", "AbortError"));
    signal.addEventListener("abort", cancel, { once: true });
    Promise.resolve(work)
      .then(resolve, reject)
      .finally(() => {
        signal.removeEventListener("abort", cancel);
      });
  });
}

async function post(path, body, { signal, ticket, raw = false }) {
  aborted(signal);
  const headers = {};
  if (ticket) headers["X-Upload-Ticket"] = ticket;
  if (!raw) headers["Content-Type"] = "application/json";
  const response = await fetch(path, {
    method: "POST",
    headers,
    body: raw ? body : JSON.stringify(body),
    signal,
  });
  aborted(signal);
  let data;
  try {
    data = await response.json();
  } catch {
    aborted(signal);
    throw Object.assign(
      new Error(
        response.ok ? "服务返回了无效响应" : `上传失败（${response.status}）`,
      ),
      { status: response.status, stage: "api" },
    );
  }
  aborted(signal);
  if (!response.ok) {
    throw Object.assign(
      new Error(
        typeof data?.error === "string"
          ? data.error
          : data?.error?.message || `上传失败（${response.status}）`,
      ),
      { status: response.status, stage: "api" },
    );
  }
  return data;
}

function put(href, headers, body, { signal, onProgress }) {
  aborted(signal);
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", cancel);
      if (error) reject(error);
      else resolve(value);
    };
    const cancel = () => {
      xhr.abort();
      finish(new DOMException("上传已取消", "AbortError"));
    };
    signal?.addEventListener("abort", cancel, { once: true });
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 300) {
        finish(
          Object.assign(new Error(`存储上传失败（${xhr.status}），请重试`), {
            status: xhr.status,
            stage: "storage",
          }),
        );
      } else {
        finish(null, xhr.getResponseHeader("ETag"));
      }
    };
    xhr.onerror = () => finish(new Error("网络连接失败，请重试"));
    xhr.ontimeout = () => finish(new Error("上传超时，请检查仓库后重试"));
    xhr.onabort = () => finish(new DOMException("上传已取消", "AbortError"));
    xhr.upload.onprogress = (event) => {
      if (!settled && event.lengthComputable && event.total > 0) {
        onProgress?.(Math.min(1, event.loaded / event.total));
      }
    };
    try {
      xhr.open("PUT", href);
      xhr.timeout = BROWSER_UPLOAD_TIMEOUT_MS;
      xhr.withCredentials = false;
      for (const [name, value] of Object.entries(headers)) {
        xhr.setRequestHeader(name, value);
      }
      aborted(signal);
      // A typed File makes XHR infer Content-Type, invalidating some HF signed
      // URLs. An untyped Blob preserves the bytes without inventing a header.
      xhr.send(body.slice(0, body.size, ""));
    } catch (error) {
      finish(error);
    }
  });
}

export async function uploadDirect(file, { signal, onProgress } = {}) {
  aborted(signal);
  if (file.size > MAX_UPLOAD_BYTES)
    throw new Error(`文件超过 ${MAX_UPLOAD_MIB} MB，无法上传。`);
  onProgress?.(5);
  const buffer = await cancellable(file.arrayBuffer(), signal);
  aborted(signal);
  const digest = await cancellable(
    crypto.subtle.digest("SHA-256", buffer),
    signal,
  );
  aborted(signal);
  const sha256 = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  const sample = btoa(
    String.fromCharCode(
      ...new Uint8Array(buffer, 0, Math.min(512, buffer.byteLength)),
    ),
  );
  onProgress?.(10);
  const options = { signal };
  const prepared = await post(
    "/api/upload/prepare",
    {
      name: file.name,
      size: file.size,
      sha256,
      sample,
    },
    options,
  );
  const { ticket, mode, uploadAction, alreadyExists } = prepared;
  if (!ticket || !["normal", "lfs"].includes(mode)) {
    throw new Error("服务返回了无效上传凭据");
  }
  if (mode === "normal") {
    const metadata = await post("/api/upload/normal", file, {
      ...options,
      ticket,
      raw: true,
    });
    // The normal endpoint commits atomically; never send its ticket to /commit.
    if (!metadata?.url) throw new Error("服务返回了无效链接");
    onProgress?.(90);
    onProgress?.(99);
    return metadata;
  } else if (uploadAction) {
    const header = uploadAction.header || {};
    if (Object.hasOwn(header, "chunk_size")) {
      const chunkSize = Number(header.chunk_size);
      if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0) {
        throw new Error("服务返回了无效分片大小");
      }
      const count = Math.ceil(file.size / chunkSize);
      const headers = Object.fromEntries(
        Object.entries(header).filter(
          ([name]) => name !== "chunk_size" && !/^\d+$/.test(name),
        ),
      );
      for (let part = 1; part <= count; part++) {
        if (typeof header[part] !== "string" || !header[part]) {
          throw new Error("服务返回了不完整的分片地址");
        }
      }
      const parts = [];
      for (let partNumber = 1; partNumber <= count; partNumber++) {
        const start = (partNumber - 1) * chunkSize;
        const chunk = file.slice(start, Math.min(start + chunkSize, file.size));
        const etag = await put(header[partNumber], headers, chunk, {
          signal,
          onProgress: (fraction) =>
            onProgress?.(
              10 +
                Math.round((80 * (start + fraction * chunk.size)) / file.size),
            ),
        });
        if (!etag) throw new Error("无法读取分片 ETag，请检查存储 CORS 配置");
        parts.push({ partNumber, etag });
      }
      await post("/api/upload/complete", { ticket, parts }, options);
    } else {
      if (!uploadAction.href) throw new Error("服务返回了无效上传地址");
      await put(uploadAction.href, header, file, {
        signal,
        onProgress: (fraction) => onProgress?.(10 + Math.round(80 * fraction)),
      });
    }
  } else if (!alreadyExists) {
    throw new Error("服务没有返回存储上传地址");
  }
  aborted(signal);
  onProgress?.(90);
  onProgress?.(99);
  const metadata = await post("/api/upload/commit", { ticket }, options);
  if (!metadata?.url) throw new Error("服务返回了无效链接");
  return metadata;
}
