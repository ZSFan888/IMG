// Cloudflare Workers entry: D1-backed settings, admin sessions and upload metadata.
import {
  initializeDatabase,
  loadConfig,
  recordUpload,
  fileConfig,
  totalFiles,
  masterKeyValid,
  getRecordedUpload,
  recordPublicUpload,
} from "./db.js";
import { handleAdmin } from "./admin.js";
import { createFileCounter } from "../shared/storage-stats.js";
import { nonImageType, previewMime } from "../shared/file-types.js";
import { downloadPage, fileResponseHeaders } from "../shared/file-response.js";
import { checkStorage } from "../shared/storage-health.js";
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_MIB } from "../shared/upload-limits.js";
const NORMAL_MAX = 512 * 1024;
const encoder = new TextEncoder();
const PATH = /^[0-9]{4}\/[0-9]{2}\/[0-9]{2}\/[0-9a-f-]{36}\.[a-z0-9]{1,16}$/;
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (status, message) => {
  throw new HttpError(status, message);
};
const json = (data, status = 200) =>
  Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
const b64 = (bytes) => {
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192)
    text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
};
const unb64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const hex = (bytes) =>
  [...bytes].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha = async (bytes) =>
  hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
const config = (env) => ({
  token: env.HF_TOKEN || "",
  repo: env.HF_REPO || "",
  revision: env.HF_REVISION || "main",
  private: !["false", "0", "no"].includes(
    String(env.HF_PRIVATE ?? "true").toLowerCase(),
  ),
});
function configured(c) {
  return !!(
    c.token &&
    /^[a-zA-Z0-9][a-zA-Z0-9_.-]*\/[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(c.repo) &&
    !c.repo.includes("..") &&
    /^[a-zA-Z0-9_-][a-zA-Z0-9_./-]{0,127}$/.test(c.revision) &&
    !c.revision.includes("..")
  );
}
function validateUploadRequest(request, c) {
  if (!configured(c)) fail(503, "请先在服务端配置 HF_REPO 和 HF_TOKEN");
  const origin = request.headers.get("Origin");
  if (
    request.headers.get("Sec-Fetch-Site") === "cross-site" ||
    (origin && origin !== new URL(request.url).origin)
  )
    fail(403, "不允许跨站上传");
}
async function bytesLimited(request, limit) {
  const length = Number(request.headers.get("Content-Length"));
  if (length > limit) fail(413, "请求体过大");
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader(),
    chunks = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) {
        await reader.cancel();
        fail(413, "请求体过大");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}
async function bodyJson(request) {
  try {
    return JSON.parse(
      new TextDecoder().decode(await bytesLimited(request, 32768)),
    );
  } catch (e) {
    if (e.status) throw e;
    fail(400, "无效的 JSON 请求");
  }
}
function fileType(bytes, name) {
  const starts = (...v) => v.every((x, i) => bytes[i] === x),
    text = (a, b) => String.fromCharCode(...bytes.slice(a, b));
  if (starts(137, 80, 78, 71, 13, 10, 26, 10) && bytes.length >= 24)
    return { ext: "png", type: "image/png" };
  if (starts(255, 216, 255)) return { ext: "jpg", type: "image/jpeg" };
  if (["GIF87a", "GIF89a"].includes(text(0, 6)))
    return { ext: "gif", type: "image/gif" };
  if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP")
    return { ext: "webp", type: "image/webp" };
  if (text(4, 8) === "ftyp" && ["avif", "avis"].includes(text(8, 12)))
    return { ext: "avif", type: "image/avif" };
  if (starts(66, 77) && bytes.length >= 26)
    return { ext: "bmp", type: "image/bmp" };
  if (starts(73, 73, 42, 0) || starts(77, 77, 0, 42))
    return { ext: "tif", type: "image/tiff" };
  if (starts(0, 0, 1, 0) && bytes.length >= 6)
    return { ext: "ico", type: "image/x-icon" };
  return nonImageType(name);
}
async function signingKey(c) {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode("img:upload-ticket\0" + c.token),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}
async function sign(payload, c) {
  const data = b64(encoder.encode(JSON.stringify(payload)));
  const signature = b64(
    new Uint8Array(
      await crypto.subtle.sign(
        "HMAC",
        await signingKey(c),
        encoder.encode(data),
      ),
    ),
  );
  return data + "." + signature;
}
async function verify(ticket, c) {
  try {
    if (typeof ticket !== "string" || ticket.length > 24000) throw Error();
    const [data, signature, extra] = ticket.split(".");
    if (
      extra ||
      !(await crypto.subtle.verify(
        "HMAC",
        await signingKey(c),
        unb64(signature),
        encoder.encode(data),
      ))
    )
      throw Error();
    const p = JSON.parse(new TextDecoder().decode(unb64(data)));
    if (
      p.exp < Date.now() ||
      p.repo !== c.repo ||
      p.revision !== c.revision ||
      !PATH.test(p.path) ||
      p.size > MAX_UPLOAD_BYTES ||
      p.size <= 0
    )
      throw Error();
    return p;
  } catch {
    fail(401, "上传凭证无效或已过期，请重试上传");
  }
}
const datasetUrl = (c) => "https://huggingface.co/api/datasets/" + c.repo;
const repoUrl = (c) => "https://huggingface.co/datasets/" + c.repo;
async function fetchWithoutRedirect(url, init, fetcher) {
  const response = await fetcher(url, {
    ...init,
    signal: AbortSignal.timeout(25000),
    // Workers requires manual mode to reject redirects without forwarding credentials.
    redirect: "manual",
  });
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    fail(502, "Hugging Face 返回了重定向，请检查 Dataset 路径和分支");
  }
  return response;
}
function hfFetch(url, init = {}, c, fetcher) {
  return fetchWithoutRedirect(
    url,
    {
      ...init,
      headers: { Authorization: "Bearer " + c.token, ...init.headers },
    },
    fetcher,
  );
}
async function checkedJson(response) {
  if (!response.ok) {
    await response.body?.cancel();
    fail(502, "Hugging Face 请求失败，请检查仓库、权限或配额");
  }
  return response.json();
}
async function ensureRepo(c, fetcher) {
  const response = await hfFetch(datasetUrl(c), {}, c, fetcher);
  const status = response.status;
  await response.body?.cancel();
  if (status === 200) return;
  if (status !== 404) fail(502, "无法访问 Hugging Face Dataset");
  const [organization, name] = c.repo.split("/");
  const created = await hfFetch(
    "https://huggingface.co/api/repos/create",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "dataset",
        name,
        organization,
        private: c.private,
      }),
    },
    c,
    fetcher,
  );
  if (!created.ok && created.status !== 409) {
    await created.body?.cancel();
    fail(502, "创建 Dataset 失败，可先手动创建仓库");
  }
  await created.body?.cancel();
}
async function batch(p, c, fetcher, operation = "upload") {
  const result = await checkedJson(
    await hfFetch(
      repoUrl(c) + ".git/info/lfs/objects/batch",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/vnd.git-lfs+json",
          Accept: "application/vnd.git-lfs+json",
        },
        body: JSON.stringify({
          operation,
          transfers: ["basic", "multipart"],
          hash_algo: "sha256",
          ref: { name: c.revision },
          objects: [{ oid: p.sha256, size: p.size }],
        }),
      },
      c,
      fetcher,
    ),
  );
  const object = result.objects?.[0];
  if (
    !object ||
    object.error ||
    object.oid !== p.sha256 ||
    object.size !== p.size
  )
    fail(502, "Hugging Face LFS 对象信息不匹配");
  return object;
}
function httpsUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password)
      throw Error();
    return url.href;
  } catch {
    fail(502, "无效的 Hugging Face 上传地址");
  }
}
function uploadAction(action, c, size) {
  if (!action) return undefined;
  httpsUrl(action.href);
  const header = action.header || {};
  for (const [key, value] of Object.entries(header)) {
    if (typeof value !== "string") fail(502, "无效的 LFS 上传头");
    if (value.includes(c.token)) fail(502, "LFS 上传头不能包含服务端 Token");
    if (/^\d+$/.test(key)) httpsUrl(value);
  }
  if (header.chunk_size) {
    const chunk = Number(header.chunk_size);
    if (!Number.isSafeInteger(chunk) || chunk <= 0)
      fail(502, "无效的 LFS 分片大小");
    const parts = Object.keys(header)
      .filter((key) => /^\d+$/.test(key))
      .map(Number)
      .sort((a, b) => a - b);
    if (
      parts.length !== Math.ceil(size / chunk) ||
      parts.some((part, index) => part !== index + 1)
    )
      fail(502, "LFS 分片数量不符");
    const complete = new URL(action.href);
    if (
      complete.hostname !== "huggingface.co" ||
      complete.pathname !== "/api/complete_multipart"
    )
      fail(502, "无效的 LFS 完成地址");
  }
  return { href: action.href, header };
}
function metadata(p) {
  return {
    id: p.id,
    name: p.name,
    size: p.size,
    type: p.type,
    path: p.path,
    url: "/file/" + p.path,
    createdAt: p.createdAt,
  };
}
async function commit(p, c, fetcher, fileCounter, content, env, request) {
  const file = content
    ? {
        key: "file",
        value: { path: p.path, content: b64(content), encoding: "base64" },
      }
    : {
        key: "lfsFile",
        value: { path: p.path, algo: "sha256", size: p.size, oid: p.sha256 },
      };
  await checkedJson(
    await hfFetch(
      datasetUrl(c) + "/commit/" + encodeURIComponent(c.revision),
      {
        method: "POST",
        headers: { "Content-Type": "application/x-ndjson" },
        body: [{ key: "header", value: { summary: "Upload file" } }, file]
          .map((x) => JSON.stringify(x))
          .join("\n"),
      },
      c,
      fetcher,
    ),
  );
  fileCounter.invalidate();
  if (env?.DB) {
    try {
      await initializeDatabase(env);
      await recordPublicUpload(env, {
        ...p,
        uploadIp: request?.headers.get("CF-Connecting-IP") || "unknown",
      });
    } catch {
      // D1 records are supplementary; a successful provider commit stays successful.
    }
  }
  return json(metadata(p), 201);
}
// Validate LFS object size and first bytes at the provider before committing a signed ticket.
async function verifyObject(p, c, fetcher) {
  const object = await batch(p, c, fetcher, "download");
  const action = object.actions?.download;
  if (!action?.href) fail(502, "LFS 对象尚未上传完成");
  const url = httpsUrl(action.href);
  const headers = { ...(action.header || {}), Range: "bytes=0-511" };
  const response = await fetcher(url, {
    headers,
    signal: AbortSignal.timeout(25000),
    redirect: "manual",
  });
  if (!response.ok || !response.body) fail(502, "无法校验 LFS 对象");
  const total =
    response.headers.get("Content-Range")?.match(/\/(\d+)$/)?.[1] ||
    (response.status === 200 ? response.headers.get("Content-Length") : null);
  if (!total || Number(total) !== p.size) {
    await response.body.cancel();
    fail(413, "LFS 实际文件大小与凭证不符");
  }
  const reader = response.body.getReader();
  let output = new Uint8Array(0);
  try {
    while (output.length < Math.min(512, p.size)) {
      const { value, done } = await reader.read();
      if (done) break;
      const next = new Uint8Array(Math.min(512, output.length + value.length));
      next.set(output);
      next.set(value.subarray(0, next.length - output.length), output.length);
      output = next;
    }
  } finally {
    await reader.cancel();
  }
  if (b64(output) !== p.sample) fail(415, "LFS 文件签名与上传样本不一致");
}
async function proxy(request, c, fetcher) {
  const url = new URL(request.url),
    path = decodeURIComponent(url.pathname.slice(6));
  if (!PATH.test(path)) return json({ error: "图片不存在" }, 404);
  if (!c.token || !c.repo) return json({ error: "存储未配置" }, 503);
  const mime = previewMime(path);
  const download = url.searchParams.get("download") === "1";
  const showPage = !mime && !download;
  const range = showPage ? "bytes=0-0" : request.headers.get("Range");
  const headers = {
    Authorization: "Bearer " + c.token,
    "Accept-Encoding": "identity",
    ...(range ? { Range: range } : {}),
  };
  let target =
    repoUrl(c) + "/resolve/" + encodeURIComponent(c.revision) + "/" + path;
  // Never forward HF credentials across an origin-changing redirect.
  for (let i = 0; i < 6; i++) {
    const response = await fetcher(target, {
      method: showPage ? "GET" : request.method,
      headers: { ...headers },
      redirect: "manual",
      signal: AbortSignal.timeout(25000),
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("Location");
      await response.body?.cancel();
      if (!location) fail(502, "图片重定向无效");
      const next = httpsUrl(new URL(location, target).href);
      if (new URL(next).origin !== "https://huggingface.co")
        delete headers.Authorization;
      target = next;
      continue;
    }
    if (!response.ok && (response.status !== 416 || showPage)) {
      await response.body?.cancel();
      return json(
        { error: response.status === 404 ? "图片不存在" : "存储读取失败" },
        response.status === 404 ? 404 : 502,
      );
    }
    if (showPage) {
      await response.body?.cancel();
      return downloadPage(path, request.method);
    }
    const bodyless = request.method === "HEAD" || response.status === 416;
    if (bodyless) await response.body?.cancel();
    return new Response(bodyless ? null : response.body, {
      status: response.status,
      headers: fileResponseHeaders(response, {
        mime,
        download,
        privateStorage: c.private,
      }),
    });
  }
  fail(502, "图片重定向次数过多");
}
export function createWorker(fetcher = fetch) {
  const fileCounter = createFileCounter(fetcher);
  return {
    async fetch(request, env) {
      const url = new URL(request.url),
        c = config(env);
      try {
        if (
          env.DB &&
          ["GET", "HEAD"].includes(request.method) &&
          ["/", "/index.html", "/admin", "/admin/", "/api/config"].includes(
            url.pathname,
          )
        )
          await initializeDatabase(env);
        if (url.pathname === "/api/config" && request.method === "GET")
          return json({
            configured: configured(c),
            maxFileSize: MAX_UPLOAD_BYTES,
            uploadMode: "direct-lfs",
          });
        if (url.pathname === "/api/health" && request.method === "GET")
          return json(await checkStorage(c, configured(c), fetcher));
        if (url.pathname === "/api/stats" && request.method === "GET")
          return json({
            fileCount: configured(c) ? await fileCounter.read(c) : null,
            visitorIp: request.headers.get("CF-Connecting-IP"),
          });
        if (
          url.pathname.startsWith("/file/") &&
          ["GET", "HEAD"].includes(request.method)
        )
          return await proxy(request, c, fetcher);
        if (url.pathname.startsWith("/api/admin/"))
          return await handleAdmin(request, env);
        // The dashboard is a client-side route. Cloudflare Static Assets only
        // knows about the generated root document. Fetching /index.html can be
        // canonicalized to / by the asset layer, so fetch / while preserving
        // the browser's current /admin URL.
        if (
          ["GET", "HEAD"].includes(request.method) &&
          ["/admin", "/admin/"].includes(url.pathname)
        ) {
          const assetUrl = new URL("/", request.url);
          return env.ASSETS.fetch(new Request(assetUrl, request));
        }
        if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
        if (request.method !== "POST")
          return json({ error: "Method not allowed" }, 405);
        if (
          ![
            "/api/upload/prepare",
            "/api/upload/complete",
            "/api/upload/commit",
            "/api/upload/normal",
          ].includes(url.pathname)
        )
          return json({ error: "Not found" }, 404);
        if (env.UPLOAD_RATE_LIMITER) {
          const result = await env.UPLOAD_RATE_LIMITER.limit({
            key: request.headers.get("CF-Connecting-IP") || "unknown",
          });
          if (!result.success)
            return json({ error: "请求过于频繁，请稍后重试" }, 429);
        }
        validateUploadRequest(request, c);
        if (url.pathname === "/api/upload/prepare") {
          const body = await bodyJson(request);
          if (
            !Number.isSafeInteger(body.size) ||
            body.size <= 0 ||
            body.size > MAX_UPLOAD_BYTES
          )
            fail(413, `单文件不得超过 ${MAX_UPLOAD_MIB} MiB`);
          if (
            typeof body.name !== "string" ||
            !body.name ||
            body.name.length > 255 ||
            !/^[a-f0-9]{64}$/.test(body.sha256) ||
            typeof body.sample !== "string" ||
            body.sample.length > 684
          )
            fail(400, "上传信息无效");
          let sample;
          try {
            sample = unb64(body.sample);
          } catch {
            fail(400, "文件样本无效");
          }
          if (sample.length !== Math.min(512, body.size))
            fail(400, "文件样本长度不符");
          const detected = fileType(sample, body.name);
          const id = crypto.randomUUID(),
            now = new Date();
          const p = {
            id,
            name: body.name.replace(/[\r\n\0]/g, ""),
            size: body.size,
            sha256: body.sha256,
            sample: body.sample,
            ...detected,
            path:
              now.toISOString().slice(0, 10).replaceAll("-", "/") +
              "/" +
              id +
              "." +
              detected.ext,
            createdAt: now.toISOString(),
            exp: Date.now() + 15 * 60 * 1000,
            repo: c.repo,
            revision: c.revision,
          };
          await ensureRepo(c, fetcher);
          const pre = await checkedJson(
            await hfFetch(
              datasetUrl(c) + "/preupload/" + encodeURIComponent(c.revision),
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  files: [{ path: p.path, size: p.size, sample: p.sample }],
                }),
              },
              c,
              fetcher,
            ),
          );
          const mode = pre.files?.[0]?.uploadMode;
          if (!["regular", "lfs"].includes(mode))
            fail(502, "不支持的 Hugging Face 上传模式");
          p.mode = mode === "lfs" ? "lfs" : "normal";
          if (p.mode === "normal") {
            if (p.size > NORMAL_MAX)
              fail(502, "仓库未启用 LFS，请检查 .gitattributes");
            return json({ ticket: await sign(p, c), mode: "normal" });
          }
          const object = await batch(p, c, fetcher);
          const action = uploadAction(object.actions?.upload, c, p.size);
          if (action?.header?.chunk_size) p.multipart = action;
          return json({
            ticket: await sign(p, c),
            mode: "lfs",
            alreadyExists: !action,
            uploadAction: action,
          });
        }
        if (url.pathname === "/api/upload/normal") {
          const p = await verify(request.headers.get("X-Upload-Ticket"), c);
          if (p.mode !== "normal" || p.size > NORMAL_MAX)
            fail(400, "上传模式无效");
          const content = await bytesLimited(request, p.size);
          if (content.length !== p.size || (await sha(content)) !== p.sha256)
            fail(400, "文件大小或哈希不匹配");
          return await commit(
            p,
            c,
            fetcher,
            fileCounter,
            content,
            env,
            request,
          );
        }
        const body = await bodyJson(request),
          p = await verify(body.ticket, c);
        if (p.mode !== "lfs") fail(400, "上传模式无效");
        if (url.pathname === "/api/upload/complete") {
          if (!p.multipart) fail(400, "不是分片上传");
          const expected = Object.keys(p.multipart.header)
            .filter((x) => /^\d+$/.test(x))
            .map(Number)
            .sort((a, b) => a - b);
          if (
            !Array.isArray(body.parts) ||
            body.parts.length !== expected.length ||
            body.parts.some(
              (x, i) =>
                x.partNumber !== expected[i] ||
                typeof x.etag !== "string" ||
                !x.etag ||
                x.etag.length > 200,
            )
          )
            fail(400, "无效的分片信息");
          await checkedJson(
            await fetchWithoutRedirect(
              p.multipart.href,
              {
                method: "POST",
                headers: {
                  Accept: "application/vnd.git-lfs+json",
                  "Content-Type": "application/vnd.git-lfs+json",
                },
                body: JSON.stringify({ oid: p.sha256, parts: body.parts }),
              },
              fetcher,
            ),
          );
          return json({ success: true });
        }
        await verifyObject(p, c, fetcher);
        return await commit(
          p,
          c,
          fetcher,
          fileCounter,
          undefined,
          env,
          request,
        );
      } catch (error) {
        return json(
          {
            error: error.status
              ? error.message
              : "存储请求失败，请检查 Hugging Face 配置或网络",
          },
          error.status || 502,
        );
      }
    },
  };
}
export default createWorker();
