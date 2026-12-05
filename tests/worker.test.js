import test from "node:test";
import assert from "node:assert/strict";
import { createWorker } from "../worker/index.js";
import { createD1 } from "./helpers/d1.js";
const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pZ8AAAAASUVORK5CYII=",
    "base64",
  ),
);
const env = {
  HF_TOKEN: "hf-secret",
  HF_REPO: "owner/images",
  HF_REVISION: "main",
  ASSETS: { fetch: async () => new Response("static") },
};
const info = async (bytes = PNG) => ({
  name: "图片.png",
  size: bytes.length,
  sha256: Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString(
    "hex",
  ),
  sample: Buffer.from(bytes.slice(0, 512)).toString("base64"),
});
function fixture({
  mode = "lfs",
  multipart = false,
  actualSize = PNG.length,
  actualBytes = PNG,
  database = null,
} = {}) {
  const calls = [];
  const fetcher = async (url, init = {}) => {
    url = String(url);
    calls.push({ url, init });
    if (url === "https://huggingface.co/api/datasets/owner/images")
      return Response.json({ id: "owner/images" });
    if (url.includes("/preupload/"))
      return Response.json({ files: [{ uploadMode: mode }] });
    if (url.endsWith("/objects/batch")) {
      const body = JSON.parse(init.body),
        entry = body.objects[0];
      return Response.json({
        objects: [
          {
            ...entry,
            actions:
              body.operation === "download"
                ? { download: { href: "https://storage.example/object" } }
                : {
                    upload: multipart
                      ? {
                          href: "https://huggingface.co/api/complete_multipart",
                          header: {
                            chunk_size: "40",
                            1: "https://storage.example/1",
                            2: "https://storage.example/2",
                          },
                        }
                      : { href: "https://storage.example/put", header: {} },
                  },
          },
        ],
      });
    }
    if (url === "https://storage.example/object")
      return new Response(actualBytes, {
        status: 206,
        headers: {
          "Content-Range":
            "bytes 0-" + (actualBytes.length - 1) + "/" + actualSize,
        },
      });
    if (url === "https://huggingface.co/api/complete_multipart")
      return Response.json({ ok: true });
    if (url.includes("/commit/")) return Response.json({ commitOid: "abc" });
    if (
      url.startsWith(
        "https://huggingface.co/datasets/owner/images/resolve/main/",
      )
    )
      return new Response(actualBytes);
    throw Error("Unexpected mock URL: " + url);
  };
  const worker = createWorker(fetcher);
  const call = async (path, body, extra = {}) => {
    const request = new Request("https://img.example" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "Content-Type": "application/json",
        ...extra.headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      ...extra,
    });
    const response = await worker.fetch(
      request,
      database ? { ...env, DB: database } : env,
    );
    return { status: response.status, data: await response.json() };
  };
  return { worker, calls, call };
}
test("Worker serves assets and safe config and fails closed without the storage token", async () => {
  const { worker, call } = fixture();
  assert.deepEqual((await call("/api/config")).data, {
    configured: true,
    maxFileSize: 80 * 1024 * 1024,
    uploadMode: "direct-lfs",
  });
  assert.equal(
    await (await worker.fetch(new Request("https://img.example/"), env)).text(),
    "static",
  );
  const denied = await worker.fetch(
    new Request("https://img.example/api/upload/prepare", { method: "POST" }),
    { ...env, HF_TOKEN: "" },
  );
  assert.equal(denied.status, 503);
});

test("Worker serves the SPA document for direct admin routes", async () => {
  const assetRequests = [];
  const worker = createWorker();
  const assets = {
    fetch: async (request) => {
      assetRequests.push({
        pathname: new URL(request.url).pathname,
        method: request.method,
      });
      return new Response(
        request.method === "HEAD" ? null : "<html>admin app</html>",
        {
          status: 200,
          headers: { "Content-Type": "text/html" },
        },
      );
    },
  };
  const runtime = { ...env, ASSETS: assets };

  for (const pathname of ["/admin", "/admin/"]) {
    const response = await worker.fetch(
      new Request("https://img.example" + pathname),
      runtime,
    );
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "<html>admin app</html>");
  }
  const head = await worker.fetch(
    new Request("https://img.example/admin", { method: "HEAD" }),
    runtime,
  );
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
  assert.deepEqual(assetRequests, [
    { pathname: "/", method: "GET" },
    { pathname: "/", method: "GET" },
    { pathname: "/", method: "HEAD" },
  ]);
});

test("site stats count mixed files across pages excluding repository metadata and return only the requesting IP", async () => {
  const tree = "https://huggingface.co/api/datasets/owner/images/tree/main";
  let requests = 0;
  const worker = createWorker(async (url, init) => {
    requests++;
    assert.equal(init.headers.Authorization, "Bearer hf-secret");
    assert.equal(init.redirect, "manual");
    if (url === tree + "?recursive=true&expand=false") {
      return Response.json(
        [
          { type: "file", path: "2025/04/19/old.png" },
          { type: "file", path: "README.md" },
          { type: "file", path: ".gitattributes" },
          { type: "file", path: "2025/04/19/report.pdf" },
          { type: "file", path: "backup.zip" },
          { type: "directory", path: "folder.png" },
        ],
        { headers: { Link: `<${tree}?cursor=second>; rel="next"` } },
      );
    }
    assert.equal(url, tree + "?cursor=second");
    return Response.json([{ type: "file", path: "nested/older.JPG" }]);
  });
  for (const ip of ["203.0.113.10", "2001:db8::2"]) {
    const res = await worker.fetch(
      new Request("https://img.example/api/stats", {
        headers: { "CF-Connecting-IP": ip, "X-Forwarded-For": "192.0.2.9" },
      }),
      env,
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await res.json(), { fileCount: 4, visitorIp: ip });
  }
  assert.equal(requests, 2);
});

test("site stats still return the visitor IP if the storage list fails", async () => {
  const worker = createWorker(async () => new Response(null, { status: 403 }));
  const res = await worker.fetch(
    new Request("https://img.example/api/stats", {
      headers: { "CF-Connecting-IP": "203.0.113.10" },
    }),
    env,
  );
  assert.deepEqual(await res.json(), {
    fileCount: null,
    visitorIp: "203.0.113.10",
  });
});
test("Worker issues signed LFS tickets then validates actual object before commit", async () => {
  const f = fixture(),
    prepared = await f.call("/api/upload/prepare", await info());
  assert.equal(prepared.status, 200);
  assert.equal(prepared.data.mode, "lfs");
  assert.ok(prepared.data.ticket);
  assert.equal(JSON.stringify(prepared.data).includes("hf-secret"), false);
  const result = await f.call("/api/upload/commit", {
    ticket: prepared.data.ticket,
  });
  assert.equal(result.status, 201);
  assert.equal(result.data.name, "图片.png");
  assert.match(result.data.url, /^\/file\/\d{4}\/\d{2}\/\d{2}\//);
  const ndjson = f.calls.find((x) => x.url.includes("/commit/")).init.body;
  assert.equal(JSON.parse(ndjson.split("\n")[1]).key, "lfsFile");
  const tampered = await f.call("/api/upload/commit", {
    ticket: prepared.data.ticket + "x",
  });
  assert.equal(tampered.status, 401);
});

test("successful Worker commits record public upload metadata in D1 without storing secrets", async (t) => {
  const DB = createD1({ migrate: false });
  t.after(() => DB.close());
  const f = fixture({ database: DB });
  const prepared = await f.call("/api/upload/prepare", await info());
  const result = await f.call(
    "/api/upload/commit",
    {
      ticket: prepared.data.ticket,
    },
    { headers: { "CF-Connecting-IP": "203.0.113.44" } },
  );
  assert.equal(result.status, 201);
  assert.deepEqual(
    DB.raw
      .prepare(
        "SELECT id, path, name, size, type, upload_ip FROM upload_records",
      )
      .all()
      .map((row) => ({ ...row })),
    [
      {
        id: result.data.id,
        path: result.data.path,
        name: result.data.name,
        size: result.data.size,
        type: result.data.type,
        upload_ip: "203.0.113.44",
      },
    ],
  );
  assert.equal(
    DB.raw
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'upload_records'",
      )
      .get().name,
    "upload_records",
  );
  assert.equal(
    DB.raw
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'upload_records'",
      )
      .get()
      .sql.includes("token"),
    false,
  );
});

test("a file uploaded with Cloudflare variables opens from the admin listing", async (t) => {
  const DB = createD1({ migrate: false });
  t.after(() => DB.close());
  const { worker, call, calls } = fixture({ database: DB });
  const prepared = await call("/api/upload/prepare", await info());
  const upload = await call("/api/upload/commit", {
    ticket: prepared.data.ticket,
  });
  assert.equal(upload.status, 201);

  const origin = "https://img.example";
  const adminEnv = {
    ...env,
    DB,
    ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    ADMIN_SETUP_TOKEN: "setup-token",
  };
  const setup = await worker.fetch(
    new Request(origin + "/api/admin/setup", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({
        setupToken: "setup-token",
        username: "admin",
        password: "a-strong-admin-password",
      }),
    }),
    adminEnv,
  );
  assert.equal(setup.status, 201);
  const cookie = setup.headers.get("Set-Cookie").split(";")[0];
  const listing = await worker.fetch(
    new Request(origin + "/api/admin/files", { headers: { Cookie: cookie } }),
    adminEnv,
  );
  assert.equal(listing.status, 200);
  const { files } = await listing.json();
  assert.equal(files[0].url, upload.data.url);

  const image = await worker.fetch(
    new Request(origin + files[0].url),
    adminEnv,
  );
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("Content-Type"), "image/png");
  assert.deepEqual(new Uint8Array(await image.arrayBuffer()), PNG);
  assert.equal(
    calls.at(-1).url,
    "https://huggingface.co/datasets/owner/images/resolve/main/" +
      upload.data.path,
  );
  assert.equal(
    calls.at(-1).init.headers.Authorization,
    "Bearer " + env.HF_TOKEN,
  );
});

test("D1 record failures do not turn a successful provider commit into an upload failure", async () => {
  const failingDB = {
    prepare() {
      throw new Error("D1 unavailable");
    },
    batch: async () => {
      throw new Error("D1 unavailable");
    },
  };
  const f = fixture({ database: failingDB });
  const prepared = await f.call("/api/upload/prepare", await info());
  const result = await f.call("/api/upload/commit", {
    ticket: prepared.data.ticket,
  });
  assert.equal(result.status, 201);
  assert.equal(result.data.name, "图片.png");
});
test("Worker shares ordinary files through a download page in LFS and regular modes", async () => {
  const bytes = new TextEncoder().encode("<script>alert('download')</script>");
  for (const mode of ["lfs", "regular"]) {
    const f = fixture({ mode, actualBytes: bytes, actualSize: bytes.length });
    const prepared = await f.call("/api/upload/prepare", {
      ...(await info(bytes)),
      name: "page.html",
    });
    assert.equal(prepared.status, 200);
    const response =
      mode === "lfs"
        ? await f.call("/api/upload/commit", { ticket: prepared.data.ticket })
        : await (async () => {
            const r = await f.worker.fetch(
              new Request("https://img.example/api/upload/normal", {
                method: "POST",
                headers: { "X-Upload-Ticket": prepared.data.ticket },
                body: bytes,
              }),
              env,
            );
            return { status: r.status, data: await r.json() };
          })();
    assert.equal(response.status, 201);
    assert.equal(response.data.type, "application/octet-stream");
    assert.match(response.data.url, /\.html$/);
    const proxy = createWorker(async () => new Response(bytes));
    const shareUrl = "https://img.example" + response.data.url;
    const page = await proxy.fetch(new Request(shareUrl), env);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("Content-Type"), /^text\/html/);
    assert.equal(page.headers.get("Content-Disposition"), null);
    const html = await page.text();
    assert.ok(html.includes(`href="${response.data.url}?download=1"`));
    assert.doesNotMatch(html, /<script>/);
    const downloaded = await proxy.fetch(
      new Request(shareUrl + "?download=1"),
      env,
    );
    assert.equal(downloaded.status, 200);
    assert.equal(
      downloaded.headers.get("Content-Type"),
      "application/octet-stream",
    );
    assert.equal(downloaded.headers.get("Content-Disposition"), "attachment");
    assert.match(downloaded.headers.get("Content-Security-Policy"), /sandbox/);
    assert.deepEqual(new Uint8Array(await downloaded.arrayBuffer()), bytes);
  }
  const f = fixture();
  const prepared = await f.call("/api/upload/prepare", {
    ...(await info(bytes)),
    name: "fake.png",
  });
  const result = await f.call("/api/upload/commit", {
    ticket: prepared.data.ticket,
  });
  // Its actual object differs from the signed sample, so the commit still fails.
  assert.equal(result.status, 413);
  const payload = JSON.parse(
    Buffer.from(prepared.data.ticket.split(".")[0], "base64").toString(),
  );
  assert.match(payload.path, /\.bin$/);
});
test("Worker rejects a redirected Hugging Face request without forwarding the token", async () => {
  const calls = [];
  const worker = createWorker(async (url, init) => {
    assert.equal(init.redirect, "manual");
    calls.push(url);
    return Response.redirect("https://other.example/", 307);
  });
  const response = await worker.fetch(
    new Request("https://img.example/api/upload/prepare", {
      method: "POST",
      body: JSON.stringify(await info()),
    }),
    env,
  );
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /重定向/);
  assert.deepEqual(calls, ["https://huggingface.co/api/datasets/owner/images"]);
});
test("Worker prepares and commits an 80 MiB direct upload", async () => {
  const size = 80 * 1024 * 1024;
  const sample = new Uint8Array(512);
  const f = fixture({ actualSize: size, actualBytes: sample });
  const prepared = await f.call("/api/upload/prepare", {
    ...(await info(sample)),
    name: "large.zip",
    size,
  });
  assert.equal(prepared.status, 200);
  assert.equal(prepared.data.mode, "lfs");
  const committed = await f.call("/api/upload/commit", {
    ticket: prepared.data.ticket,
  });
  assert.equal(committed.status, 201);
  assert.equal(committed.data.size, size);
});

test("Worker rejects over 80 MiB, wrong samples, cross-site and oversized JSON without HF calls", async () => {
  const f = fixture();
  const valid = await info();
  assert.equal(
    (
      await f.call("/api/upload/prepare", {
        ...valid,
        size: 80 * 1024 * 1024 + 1,
      })
    ).status,
    413,
  );
  assert.equal(
    (
      await f.call("/api/upload/prepare", {
        ...valid,
        sample: Buffer.from("fake").toString("base64"),
      })
    ).status,
    400,
  );
  const response = await f.worker.fetch(
    new Request("https://img.example/api/upload/prepare", {
      method: "POST",
      headers: {
        Origin: "https://evil.example",
      },
      body: JSON.stringify(valid),
    }),
    env,
  );
  assert.equal(response.status, 403);
  assert.equal(
    (await f.call("/api/upload/prepare", { big: "x".repeat(33000) })).status,
    413,
  );
  assert.equal(f.calls.length, 0);
});
test("Worker validates LFS actual bytes and size instead of trusting client claims", async () => {
  for (const options of [
    { actualSize: PNG.length + 1 },
    { actualBytes: new Uint8Array(PNG.length) },
  ]) {
    const f = fixture(options),
      p = await f.call("/api/upload/prepare", await info());
    const result = await f.call("/api/upload/commit", {
      ticket: p.data.ticket,
    });
    assert.ok([413, 415].includes(result.status));
    assert.equal(
      f.calls.some((x) => x.url.includes("/commit/")),
      false,
    );
  }
});
test("Worker normal fallback verifies SHA256 and commits bounded base64", async () => {
  const f = fixture({ mode: "regular" }),
    p = await f.call("/api/upload/prepare", await info());
  assert.equal(p.data.mode, "normal");
  const response = await f.worker.fetch(
    new Request("https://img.example/api/upload/normal", {
      method: "POST",
      headers: {
        "X-Upload-Ticket": p.data.ticket,
      },
      body: PNG,
    }),
    env,
  );
  assert.equal(response.status, 201);
  const payload = JSON.parse(
    f.calls.find((x) => x.url.includes("/commit/")).init.body.split("\n")[1],
  );
  assert.equal(payload.key, "file");
  assert.equal(payload.value.content, Buffer.from(PNG).toString("base64"));
});
test("Worker accepts only signed multipart completion target and exact ordered parts", async () => {
  const f = fixture({ multipart: true }),
    p = await f.call("/api/upload/prepare", await info());
  assert.equal(
    (
      await f.call("/api/upload/complete", {
        ticket: p.data.ticket,
        parts: [{ partNumber: 1, etag: "tag1" }],
        target: "https://evil.example",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await f.call("/api/upload/complete", {
        ticket: p.data.ticket,
        parts: [
          { partNumber: 1, etag: "tag1" },
          { partNumber: 2, etag: "tag2" },
        ],
      })
    ).status,
    200,
  );
  assert.equal(
    f.calls.at(-1).url,
    "https://huggingface.co/api/complete_multipart",
  );
});
test("Worker streams private image and strips token on external redirects", async () => {
  const calls = [];
  const worker = createWorker(async (url, init) => {
    calls.push({ url, init });
    if (calls.length === 1)
      return new Response(null, {
        status: 302,
        headers: { Location: "https://cdn.example/image" },
      });
    return new Response(PNG);
  });
  const response = await worker.fetch(
    new Request(
      "https://img.example/file/2026/11/21/12345678-1234-4234-8234-123456789abc.png",
    ),
    env,
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.equal(calls[0].init.headers.Authorization, "Bearer hf-secret");
  assert.equal(calls[1].init.headers.Authorization, undefined);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), PNG);
});

test("Worker serves previously shared MP4s inline and forwards video seeks across the storage redirect", async () => {
  const bytes = Uint8Array.of(11, 22, 33);
  const calls = [];
  const worker = createWorker(async (url, init) => {
    calls.push(init.headers);
    if (url.startsWith("https://huggingface.co/"))
      return Response.redirect("https://storage.example/video", 302);
    return new Response(bytes, {
      status: 206,
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": "attachment",
        "Content-Range": "bytes 10-12/100",
        "Content-Length": "3",
        "Accept-Ranges": "bytes",
      },
    });
  });
  const response = await worker.fetch(
    new Request(
      "https://img.example/file/2026/11/21/12345678-1234-4234-8234-123456789abc.mp4",
      { headers: { Range: "bytes=10-12" } },
    ),
    env,
  );
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("Content-Type"), "video/mp4");
  assert.equal(response.headers.get("Content-Disposition"), null);
  const policy = response.headers.get("Content-Security-Policy");
  assert.match(policy, /media-src 'self'/);
  assert.doesNotMatch(policy, /sandbox/);
  assert.equal(response.headers.get("Content-Range"), "bytes 10-12/100");
  assert.equal(response.headers.get("Content-Length"), "3");
  assert.equal(response.headers.get("Accept-Ranges"), "bytes");
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
  assert.deepEqual(
    calls.map(({ Range }) => Range),
    ["bytes=10-12", "bytes=10-12"],
  );
  assert.equal(calls[0].Authorization, "Bearer hf-secret");
  assert.equal(calls[1].Authorization, undefined);
});
