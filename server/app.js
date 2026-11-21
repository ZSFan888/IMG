import express from "express";
import multer from "multer";
import { fileTypeFromFile } from "file-type";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { mkdir, rm } from "node:fs/promises";
import { Readable } from "node:stream";
import { createHuggingFaceStorage } from "./huggingface.js";

export const MAX_FILE_SIZE = 50 * 1024 * 1024;
const IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  "image/tiff",
  "image/x-icon",
  "image/vnd.microsoft.icon",
]);
const MIME_BY_EXT = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["avif", "image/avif"],
  ["bmp", "image/bmp"],
  ["tif", "image/tiff"],
  ["tiff", "image/tiff"],
  ["ico", "image/x-icon"],
]);
const configFrom = (env) => ({
  token: env.HF_TOKEN || "",
  repo: env.HF_REPO || "",
  revision: env.HF_REVISION || "main",
  private:
    env.HF_PRIVATE === undefined
      ? true
      : !["false", "0", "no"].includes(String(env.HF_PRIVATE).toLowerCase()),
  uploadToken: env.UPLOAD_TOKEN || "",
});
const isLoopback = (ip) =>
  ip === "::1" ||
  ip === "[::1]" ||
  ip === "127.0.0.1" ||
  ip === "::ffff:127.0.0.1" ||
  (typeof ip === "string" && /^127(?:\.\d{1,3}){3}$/.test(ip));
const equalSecret = (expected, supplied) => {
  if (typeof supplied !== "string") return false;
  const a = Buffer.from(expected),
    b = Buffer.from(supplied);
  return a.length === b.length && timingSafeEqual(a, b);
};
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
  /^\d{4}\/\d{2}\/\d{2}\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:png|jpg|gif|webp|avif|bmp|tif|tiff|ico)$/;

export function createApp(options = {}) {
  const env = options.env ?? process.env;
  const config = configFrom(env);
  const validStorage = Boolean(
    config.token && validRepo(config.repo) && validRevision(config.revision),
  );
  const storage =
    options.storage ??
    createHuggingFaceStorage(config, options.huggingFaceOptions);
  const tmpRoot = options.tempDir ?? path.join(tmpdir(), "img-hf-uploads");
  const maxFileSize = options.maxFileSize ?? MAX_FILE_SIZE;
  const maxConcurrentUploads = options.maxConcurrentUploads ?? 4;
  const uploadTimeoutMs = options.uploadTimeoutMs ?? 120_000;
  let activeUploads = 0;
  const app = express();
  app.disable("x-powered-by");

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
      requiresAuth: Boolean(config.uploadToken),
    }),
  );

  const uploadAuth = (req, res, next) => {
    if (config.uploadToken) {
      const provided =
        (req.get("authorization") || "").match(/^Bearer\s+(.+)$/i)?.[1] ||
        req.get("x-upload-token");
      if (!equalSecret(config.uploadToken, provided))
        return sendError(res, 401, "Unauthorized");
    } else {
      // Do not let reverse-proxy headers manufacture loopback trust.
      if (
        [
          "forwarded",
          "x-forwarded-for",
          "x-forwarded-host",
          "x-forwarded-proto",
          "x-real-ip",
        ].some((name) => req.get(name))
      )
        return sendError(res, 403, "Remote uploads require UPLOAD_TOKEN");
      const host = req.get("host") || "";
      const hostname = host.startsWith("[")
        ? host.slice(1, host.indexOf("]"))
        : host.split(":")[0];
      if (!isLoopback(req.socket.remoteAddress) || !isLoopback(hostname))
        return sendError(res, 403, "Remote uploads require UPLOAD_TOKEN");
      const origin = req.get("origin");
      if (origin) {
        try {
          const originHost = new URL(origin).hostname;
          if (!isLoopback(originHost))
            return sendError(res, 403, "Remote uploads require UPLOAD_TOKEN");
        } catch {
          return sendError(res, 403, "Invalid Origin");
        }
      }
    }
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

  app.post("/api/upload", limiter, uploadAuth, (req, res, next) => {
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
        } else if (req.file.size > maxFileSize) {
          status = 413;
          failure = new Error("File exceeds 50 MiB limit");
        } else {
          const detected = await fileTypeFromFile(req.file.path);
          if (!detected || !IMAGE_MIMES.has(detected.mime)) {
            status = 415;
            failure = new Error(
              "Only supported raster image files are allowed",
            );
          } else {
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
                type: detected.mime,
                signal: controller.signal,
              });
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
              type: detected.mime,
              path: objectPath,
              url: "/file/" + objectPath,
              createdAt: now.toISOString(),
            };
          }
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
          status === 413 ? "File exceeds 50 MiB limit" : failure.message,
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
      const upstream = await storage.read(objectPath, {
        signal: AbortSignal.timeout(30_000),
      });
      if (!upstream?.ok || !upstream.body)
        return sendError(
          res,
          upstream?.status === 404 ? 404 : 502,
          upstream?.status === 404
            ? "File not found"
            : "Image storage request failed",
        );
      res.set(
        "Content-Type",
        MIME_BY_EXT.get(path.extname(objectPath).slice(1)) ||
          "application/octet-stream",
      );
      res.set(
        "Cache-Control",
        config.private ? "private, no-store" : "public, max-age=3600",
      );
      res.set("X-Content-Type-Options", "nosniff");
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
