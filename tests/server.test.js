import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createApp, MAX_FILE_SIZE } from "../server/app.js";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pZ8AAAAASUVORK5CYII=",
  "base64",
);
const baseEnv = {
  HF_TOKEN: "hf-test-secret",
  HF_REPO: "owner/images",
  HF_REVISION: "main",
  HF_PRIVATE: "true",
};
async function fixture(options = {}) {
  const tempDir = await mkdtemp(path.join(tmpdir(), "img-hf-test-"));
  const stored = new Map();
  const storage = {
    async upload(entry) {
      stored.set(entry.path, await readFile(entry.filePath));
    },
    async read(filePath) {
      const body = stored.get(filePath);
      return body
        ? new Response(body, { status: 200 })
        : new Response(null, { status: 404 });
    },
  };
  const app = createApp({
    env: { ...baseEnv },
    storage,
    tempDir,
    staticDir: false,
    ...options,
  });
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = "http://127.0.0.1:" + server.address().port;
  return {
    app,
    storage,
    stored,
    tempDir,
    baseUrl,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      await rm(tempDir, { recursive: true, force: true });
    },
  };
}

async function call(f, route, { method = "GET", headers = {}, body } = {}) {
  const response = await fetch(f.baseUrl + route, { method, headers, body });
  const bytes = Buffer.from(await response.arrayBuffer());
  const contentType = response.headers.get("content-type") || "";
  return {
    status: response.status,
    headers: response.headers,
    body: contentType.includes("application/json")
      ? JSON.parse(bytes.toString())
      : bytes,
  };
}
function multipart(filename, bytes) {
  const boundary = "test-boundary-123";
  const head = Buffer.from(
    "--" +
      boundary +
      '\r\nContent-Disposition: form-data; name="file"; filename="' +
      filename +
      '"\r\nContent-Type: image/png\r\n\r\n',
  );
  const tail = Buffer.from("\r\n--" + boundary + "--\r\n");
  return {
    body: Buffer.concat([head, bytes, tail]),
    contentType: "multipart/form-data; boundary=" + boundary,
  };
}
async function postImage(
  f,
  filename = "hello.png",
  bytes = PNG,
  extraHeaders = {},
) {
  const form = multipart(filename, bytes);
  return call(f, "/api/upload", {
    method: "POST",
    headers: {
      ...extraHeaders,
      "Content-Type": form.contentType,
    },
    body: form.body,
  });
}

test("GET /api/config publishes safe public config only", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const response = await call(f, "/api/config");
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, {
    configured: true,
    maxFileSize: MAX_FILE_SIZE,
  });
  assert.equal(JSON.stringify(response.body).includes("secret"), false);
});

test("Node health reflects upstream access and never exposes provider details", async (t) => {
  const f = await fixture({
    huggingFaceOptions: {
      fetchImpl: async (url, init) => {
        assert.equal(
          url,
          "https://huggingface.co/api/datasets/owner/images/revision/main",
        );
        assert.equal(init.method ?? "GET", "GET");
        return new Response("hf-test-secret", { status: 403 });
      },
    },
  });
  t.after(f.close);
  const response = await call(f, "/api/health");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.body.status, "error");
  assert.equal(JSON.stringify(response.body).includes("hf-test-secret"), false);
});

test("Node site stats refresh after upload and ignore untrusted forwarding headers", async (t) => {
  const f = await fixture({
    huggingFaceOptions: {
      fetchImpl: async () =>
        Response.json([
          { type: "file", path: "previous.png" },
          { type: "file", path: "notes.txt" },
          { type: "file", path: "README.md" },
          { type: "directory", path: "photos" },
          ...Array.from(f.stored.keys(), (path) => ({ type: "file", path })),
        ]),
    },
  });
  t.after(f.close);
  const stats = () =>
    call(f, "/api/stats", { headers: { "X-Forwarded-For": "203.0.113.10" } });
  const before = await stats();
  assert.equal(before.headers.get("cache-control"), "no-store");
  assert.deepEqual(before.body, { fileCount: 2, visitorIp: "127.0.0.1" });
  assert.equal((await postImage(f)).status, 201);
  assert.deepEqual((await stats()).body, {
    fileCount: 3,
    visitorIp: "127.0.0.1",
  });
});

test("uploads verified raster bytes and returns relative proxy URL", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const response = await postImage(f, "nice.png");
  assert.equal(response.status, 201);
  assert.deepEqual(
    Object.keys(response.body).sort(),
    ["createdAt", "id", "name", "path", "size", "type", "url"].sort(),
  );
  assert.equal(response.body.name, "nice.png");
  assert.equal(response.body.size, PNG.length);
  assert.equal(response.body.type, "image/png");
  assert.match(
    response.body.path,
    /^\d{4}\/\d{2}\/\d{2}\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.png$/,
  );
  assert.equal(response.body.url, "/file/" + response.body.path);
  assert.equal(
    f.stored.get(response.body.path).toString("hex"),
    PNG.toString("hex"),
  );
  assert.deepEqual(await readdir(f.tempDir), []);
});

test("documents and active content open download pages; fake images use .bin", async (t) => {
  const f = await fixture();
  t.after(f.close);
  for (const [filename, bytes] of [
    ["photo.svg", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ["fake.png", Buffer.from("plain text")],
    ["notes.txt", Buffer.from("hello world")],
    ["page.html", Buffer.from("<script>alert(1)</script>")],
  ]) {
    const response = await postImage(f, filename, bytes);
    assert.equal(response.status, 201);
    assert.equal(response.body.type, "application/octet-stream");
    if (filename === "fake.png") assert.match(response.body.path, /\.bin$/);
    const page = await call(f, response.body.url);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type"), /^text\/html/);
    assert.equal(page.headers.get("content-disposition"), null);
    assert.ok(
      page.body.toString().includes(`href="${response.body.url}?download=1"`),
    );
    assert.doesNotMatch(page.body.toString(), /<script>/);
    const downloaded = await call(f, response.body.url + "?download=1");
    assert.equal(downloaded.status, 200);
    assert.equal(
      downloaded.headers.get("content-type"),
      "application/octet-stream",
    );
    assert.equal(downloaded.headers.get("content-disposition"), "attachment");
    assert.equal(downloaded.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(downloaded.body, bytes);
  }
  assert.equal(f.stored.size, 4);
  assert.deepEqual(await readdir(f.tempDir), []);
});

test("accepts a file exactly at the configured byte limit", async (t) => {
  const f = await fixture({ maxFileSize: PNG.length });
  t.after(f.close);
  const response = await postImage(f, "exact.png", PNG);
  assert.equal(response.status, 201);
});

test("enforces multer streaming byte limit and cleans rejected partial upload", async (t) => {
  const f = await fixture({ maxFileSize: 32 });
  t.after(f.close);
  const response = await postImage(f, "large.png", Buffer.alloc(33, 0x41));
  assert.equal(response.status, 413);
  assert.equal(typeof response.body.error, "string");
  assert.deepEqual(await readdir(f.tempDir), []);
});

test("streams private proxy using only generated image path and hides credentials", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const uploaded = await postImage(f);
  assert.equal(uploaded.status, 201);
  const proxied = await call(f, uploaded.body.url);
  assert.equal(proxied.status, 200);
  assert.equal(proxied.headers.get("content-type"), "image/png");
  assert.equal(proxied.headers.get("cache-control"), "private, no-store");
  assert.equal(proxied.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(proxied.body, PNG);
  assert.equal(
    (await call(f, "/file/https://example.com/image.png")).status,
    404,
  );
  assert.equal(
    (await call(f, "/file/2026/01/01/not-a-generated-uuid.png")).status,
    404,
  );
});

test("returns a generic error on provider failure and does not leak provider message", async (t) => {
  const f = await fixture({
    storage: {
      async upload() {
        throw new Error("private-token-detail");
      },
      async read() {
        throw new Error("private-token-detail");
      },
    },
  });
  t.after(f.close);
  const response = await postImage(f);
  assert.equal(response.status, 502);
  assert.deepEqual(response.body, { error: "Internal server error" });
  assert.equal(
    JSON.stringify(response.body).includes("private-token-detail"),
    false,
  );
  assert.deepEqual(await readdir(f.tempDir), []);
});

test("rate limits requests by client within the configured window", async (t) => {
  const f = await fixture({ rateLimit: 2 });
  t.after(f.close);
  assert.equal((await postImage(f)).status, 201);
  assert.equal((await postImage(f)).status, 201);
  const limited = await postImage(f);
  assert.equal((await call(f, "/api/config")).status, 200);
  assert.equal(limited.status, 429);
  assert.equal(typeof limited.body.error, "string");
  assert.ok(limited.headers.get("retry-after"));
});

test("refuses unconfigured storage and exposes no token in config", async (t) => {
  const tempDir = await mkdtemp(path.join(tmpdir(), "img-hf-test-"));
  t.after(() => rm(tempDir, { recursive: true, force: true }));
  const app = createApp({ env: {}, storage: {}, tempDir, staticDir: false });
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = "http://127.0.0.1:" + server.address().port;
  const config = await (async () => {
    const r = await fetch(baseUrl + "/api/config");
    return { status: r.status, body: await r.json() };
  })();
  assert.equal(config.status, 200);
  assert.deepEqual(config.body, {
    configured: false,
    maxFileSize: MAX_FILE_SIZE,
  });
  const form = multipart("x.png", PNG);
  const rejected = await fetch(baseUrl + "/api/upload", {
    method: "POST",
    headers: { "Content-Type": form.contentType },
    body: form.body,
  });
  assert.equal(rejected.status, 503);
  await new Promise((resolve) => server.close(resolve));
});

test("accepts exactly 80 MiB and rejects 80 MiB plus one byte", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const limit = 80 * 1024 * 1024;
  const exact = Buffer.alloc(limit);
  PNG.copy(exact);
  const accepted = await postImage(f, "exact.png", exact);
  assert.equal(accepted.status, 201);
  assert.equal(accepted.body.size, limit);
  const oversized = Buffer.alloc(limit + 1);
  PNG.copy(oversized);
  assert.equal((await postImage(f, "large.png", oversized)).status, 413);
  assert.equal(f.stored.size, 1);
  assert.deepEqual(await readdir(f.tempDir), []);
});

test("preserves Chinese UTF-8 names and treats truncated images as downloads", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const accepted = await postImage(f, "我的图片.png");
  assert.equal(accepted.status, 201);
  assert.equal(accepted.body.name, "我的图片.png");
  const rejected = await postImage(f, "broken.png", PNG.subarray(0, 12));
  assert.equal(rejected.status, 201);
  assert.match(rejected.body.path, /\.bin$/);
});

test("accepts same-origin uploads behind a proxy and rejects cross-site requests", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const form = multipart("proxy.png", PNG);
  function proxyUpload(headers) {
    return new Promise((resolve, reject) => {
      const req = request(
        f.baseUrl + "/api/upload",
        {
          method: "POST",
          headers: {
            Host: "img.example",
            "X-Forwarded-Proto": "https",
            "Content-Type": form.contentType,
            "Content-Length": form.body.length,
            ...headers,
          },
        },
        (res) => {
          res.on("error", reject);
          res.on("end", () => resolve(res.statusCode));
          res.resume();
        },
      );
      req.on("error", reject);
      req.end(form.body);
    });
  }
  assert.equal(await proxyUpload({ Origin: "https://img.example" }), 201);
  assert.equal(await proxyUpload({ Origin: "https://other.example" }), 403);
  assert.equal(await proxyUpload({ "Sec-Fetch-Site": "cross-site" }), 403);
  assert.equal(f.stored.size, 1);
});

test("production app serves built frontend without exposing env or server source", async (t) => {
  const f = await fixture({
    staticDir: path.resolve(import.meta.dirname, "..", "dist"),
  });
  t.after(f.close);
  const html = await call(f, "/");
  assert.equal(html.status, 200);
  assert.match(html.body.toString(), /assets\/index-/);
  assert.equal((await call(f, "/.env")).status, 404);
  assert.equal((await call(f, "/server/app.js")).status, 404);
});
