import express from "express";
import multer from "multer";
import { fileTypeFromFile } from "file-type";
import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { mkdir, rm } from "node:fs/promises";
import { Readable } from "node:stream";
import { createHuggingFaceStorage } from "./huggingface.js";
import { createFileCounter } from "../shared/storage-stats.js";
import {
  IMAGE_MIMES,
  nonImageType,
  previewMime,
} from "../shared/file-types.js";
import { downloadPage, fileResponseHeaders } from "../shared/file-response.js";
import { checkStorage } from "../shared/storage-health.js";
import { MAX_UPLOAD_BYTES } from "../shared/upload-limits.js";

export { MAX_UPLOAD_BYTES as MAX_FILE_SIZE };
const configFrom = (env) => ({
  token: env.HF_TOKEN || "",
  repo: env.HF_REPO || "",
  revision: env.HF_REVISION || "main",
  private:
    env.HF_PRIVATE === undefined
      ? true
      : !["false", "0", "no"].includes(String(env.HF_PRIVATE).toLowerCase()),
});
const validRepo = (value) =>
  typeof value === "string" &&
  value.length <= 96 &&
  /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value) &&
  !value.split("/").some((part) => part.startsWith(".") || part.endsWith("."));
const validRevision = (value) =>
  typeof value === "string" &&
  value.length <= 128 &&
  /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value) &&
  !value.includes("..") &&
  !value.includes("//") &&
  !value.endsWith("/") &&
  !value.endsWith(".");
const sendError = (res, status, error) => res.status(status).json({ error });
const generatedPath =
  /^\d{4}\/\d{2}\/\d{2}\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.[a-z0-9]{1,16}$/;

export function createApp(options = {}) {
  const env = options.env ?? process.env;
  const config = configFrom(env);
  const validStorage = Boolean(
    config.token && validRepo(config.repo) && validRevision(config.revision),
  );
  const storage =
    options.storage ??
    createHuggingFaceStorage(config, options.huggingFaceOptions);
  const fileCounter = createFileCounter(options.huggingFaceOptions?.fetchImpl);
  const tmpRoot = options.tempDir ?? path.join(tmpdir(), "img-hf-uploads");
  const maxFileSize = options.maxFileSize ?? MAX_UPLOAD_BYTES;
  const maxConcurrentUploads = options.maxConcurrentUploads ?? 4;
  const uploadTimeoutMs = options.uploadTimeoutMs ?? 5 * 60 * 1000;
  let activeUploads = 0;
  const app = express();
  app.disable("x-powered-by");
  if (env.TRUST_PROXY) app.set("trust proxy", env.TRUST_PROXY);

  const rateWindowMs = options.rateWindowMs ?? 60_000;
  const rateLimit = options.rateLimit ?? 30;
  const hits = new Map();
  const limiter = (req, res, next) => {
    const now = Date.now(),
      key = req.socket.remoteAddress || "unknown";
    for (const [ip, entry] of hits)
      if (now - entry.start >= rateWindowMs) hits.delete(ip);
    let entry = hits.get(key);
    if (!entry || now - entry.start >= rateWindowMs)
      entry = { start: now, count: 0 };
    entry.count++;
    hits.set(key, entry);
    if (entry.count > rateLimit) {
      res.set(
        "Retry-After",
        String(
          Math.max(1, Math.ceil((entry.start + rateWindowMs - now) / 1000)),
        ),
      );
      return sendError(res, 429, "Too many requests");
    }
    next();
  };

  app.get("/api/config", (_req, res) =>
    res.json({
      configured: validStorage,
      maxFileSize,
    }),
  );
  app.get("/api/health", async (_req, res) => {
    res
      .set("Cache-Control", "no-store")
      .json(
        await checkStorage(
          config,
          validStorage,
          options.huggingFaceOptions?.fetchImpl,
        ),
      );
  });
  app.get("/api/stats", async (req, res) => {
    const ip = req.ip?.replace(/^::ffff:(?=\d+\.)/i, "");
    res.set("Cache-Control", "no-store").json({
      fileCount: validStorage ? await fileCounter.read(config) : null,
      visitorIp: isIP(ip || "") ? ip : null,
    });
  });

  const validateUploadRequest = (req, res, next) => {
    const origin = req.get("origin");
    if (
      req.get("sec-fetch-site") === "cross-site" ||
      (origin &&
        ![`https://${req.get("host")}`, `http://${req.get("host")}`].includes(
          origin,
        ))
    )
      return sendError(res, 403, "Cross-site uploads are not allowed");
    if (!validStorage)
      return sendError(res, 503, "Image storage is not configured");
    next();
  };

  const parseUpload = multer({
    storage: multer.diskStorage({
      destination: async (req, _file, cb) => {
        try {
          req.uploadTempDir = path.join(tmpRoot, randomUUID());
          await mkdir(req.uploadTempDir, { recursive: true });
          cb(null, req.uploadTempDir);
        } catch (error) {
          cb(error);
        }
      },
      filename: (_req, _file, cb) => cb(null, randomUUID()),
    }),
    // Permit the exact configured size; Multer aborts at size+1, which is rejected below.
    limits: { fileSize: maxFileSize + 1, files: 1, fields: 0, parts: 1 },
  }).single("file");

  app.post("/api/upload", limiter, validateUploadRequest, (req, res, next) => {
    if (activeUploads >= maxConcurrentUploads)
      return sendError(res, 503, "Upload capacity is busy");
    activeUploads++;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort(new Error("Upload timed out"));
      if (!req.complete) req.destroy();
    }, uploadTimeoutMs);
    timeout.unref?.();
    const abortDisconnected = () => {
      if (!res.writableFinished)
        controller.abort(new Error("Client disconnected"));
    };
    req.once("aborted", abortDisconnected);
    res.once("close", abortDisconnected);
    parseUpload(req, res, async (parseError) => {
      let result,
        failure = parseError,
        status = 201;
      try {
        if (parseError) {
          status = parseError.code === "LIMIT_FILE_SIZE" ? 413 : 400;
        } else if (!req.file) {
          status = 400;
          failure = new Error("A single file field is required");
        } else if (!req.file.size) {
          status = 400;
          failure = new Error("Empty files are not supported");
        } else if (req.file.size > maxFileSize) {
          status = 413;
          failure = new Error("File exceeds upload size limit");
        } else {
          const signature = await fileTypeFromFile(req.file.path).catch(
            (error) => {
              if (
                ["EndOfStreamError", "UnexpectedEOFError"].includes(error.name)
              )
                return undefined;
              throw error;
            },
          );
          const detected =
            signature && IMAGE_MIMES.get(signature.ext) === signature.mime
              ? { ext: signature.ext, type: signature.mime }
              : nonImageType(req.file.originalname);
          controller.signal.throwIfAborted();
          const id = randomUUID(),
            now = new Date();
          const datePath = [
            now.getUTCFullYear(),
            String(now.getUTCMonth() + 1).padStart(2, "0"),
            String(now.getUTCDate()).padStart(2, "0"),
          ].join("/");
          const ext = detected.ext === "jpeg" ? "jpg" : detected.ext;
          const objectPath = datePath + "/" + id + "." + ext;
          try {
            await storage.upload({
              path: objectPath,
              filePath: req.file.path,
              type: detected.type,
              signal: controller.signal,
            });
            fileCounter.invalidate();
            controller.signal.throwIfAborted();
          } catch (error) {
            error.status = controller.signal.aborted ? 504 : 502;
            throw error;
          }
          const original = req.file.originalname || "image." + ext;
          const decoded = Buffer.from(original, "latin1").toString("utf8");
          const filename = decoded.includes("\uFFFD") ? original : decoded;
          const name =
            path
              .basename(filename)
              .replace(/[\r\n\0]/g, "")
              .slice(0, 255) || "image." + ext;
          result = {
            id,
            name,
            size: req.file.size,
            type: detected.type,
            path: objectPath,
            url: "/file/" + objectPath,
            createdAt: now.toISOString(),
          };
        }
      } catch (error) {
        failure = error;
        status = error.status || 500;
      } finally {
        clearTimeout(timeout);
        req.off("aborted", abortDisconnected);
        res.off("close", abortDisconnected);
        if (req.uploadTempDir)
          await rm(req.uploadTempDir, { recursive: true, force: true }).catch(
            () => {},
          );
        activeUploads--;
      }
      if (res.destroyed) return;
      if (failure) {
        if (status >= 500) return next(failure);
        return sendError(
          res,
          status,
          status === 413
            ? `File exceeds upload size limit of ${maxFileSize} bytes`
            : failure.message,
        );
      }
      return res.status(201).json(result);
    });
  });

  app.get("/file/*path", async (req, res, next) => {
    const pieces = req.params.path;
    const objectPath = Array.isArray(pieces) ? pieces.join("/") : pieces;
    if (!generatedPath.test(objectPath))
      return sendError(res, 404, "File not found");
    if (!validStorage)
      return sendError(res, 503, "Image storage is not configured");
    try {
      const mime = previewMime(objectPath);
      const download = req.query.download === "1";
      const showPage = !mime && !download;
      const upstream = await storage.read(objectPath, {
        method: showPage ? "GET" : req.method,
        range: showPage ? "bytes=0-0" : req.get("Range"),
        signal: AbortSignal.timeout(30_000),
      });
      if (!upstream?.ok && (upstream?.status !== 416 || showPage)) {
        await upstream?.body?.cancel();
        return sendError(
          res,
          upstream?.status === 404 ? 404 : 502,
          upstream?.status === 404
            ? "File not found"
            : "Image storage request failed",
        );
      }
      if (showPage) {
        await upstream.body?.cancel();
        const page = downloadPage(objectPath, req.method);
        return res
          .set(Object.fromEntries(page.headers))
          .send(await page.text());
      }
      const headers = fileResponseHeaders(upstream, {
        mime,
        download,
        privateStorage: config.private,
      });
      res.status(upstream.status).set(Object.fromEntries(headers));
      if (req.method === "HEAD" || upstream.status === 416 || !upstream.body) {
        await upstream.body?.cancel();
        return res.end();
      }
      const stream = Readable.fromWeb(upstream.body);
      const cancelUpstream = () => {
        if (!res.writableFinished) stream.destroy();
      };
      res.once("close", cancelUpstream);
      stream.once("close", () => res.off("close", cancelUpstream));
      stream.on("error", next).pipe(res);
    } catch (error) {
      next(error);
    }
  });

  if (options.staticDir !== false) {
    const staticDir = options.staticDir ?? path.resolve(process.cwd(), "dist");
    app.use(
      express.static(staticDir, { index: "index.html", fallthrough: true }),
    );
  }
  app.use((err, _req, res, _next) => {
    if (res.headersSent) return res.destroy();
    if (
      err?.name === "EndOfStreamError" ||
      err?.name === "UnexpectedEOFError" ||
      err?.code === "ERR_STREAM_PREMATURE_CLOSE"
    )
      return sendError(res, 415, "Invalid or truncated image file");
    const status =
      Number.isInteger(err?.status) && err.status >= 400 && err.status < 600
        ? err.status
        : 500;
    return sendError(
      res,
      status,
      status >= 500 ? "Internal server error" : "Request failed",
    );
  });
  return app;
}
