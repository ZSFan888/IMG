import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { uploadDirect } from "../src/upload.js";

const metadata = {
  id: "image-id",
  name: "photo.png",
  size: 10,
  type: "image/png",
  path: "2026/11/21/photo.png",
  url: "/file/2026/11/21/photo.png",
  createdAt: "2026-11-21T00:00:00Z",
};
function file(bytes = "abcdefghij") {
  return new File([bytes], "photo.png", { type: "image/png" });
}
function mockAPI(t, prepared, handler = () => {}) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, init });
    await handler(url, init);
    const data = url.endsWith("/prepare")
      ? prepared
      : url.endsWith("/commit") || url.endsWith("/normal")
        ? metadata
        : { success: true };
    return Response.json(data);
  });
  return calls;
}
function mockXHR(t, handler) {
  const requests = [];
  class XHR {
    constructor() {
      this.upload = {};
      this.headers = {};
      requests.push(this);
    }
    open(method, url) {
      this.method = method;
      this.url = url;
    }
    setRequestHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    }
    getResponseHeader(name) {
      return name.toLowerCase() === "etag" ? this.etag : null;
    }
    abort() {
      this.aborted = true;
      this.onabort?.();
    }
    send(body) {
      this.body = body;
      if (handler) return handler(this);
      queueMicrotask(() => {
        if (this.aborted) return;
        this.upload.onprogress?.({
          lengthComputable: true,
          loaded: body.size / 2,
          total: body.size,
        });
        this.upload.onprogress?.({
          lengthComputable: true,
          loaded: body.size,
          total: body.size,
        });
        this.status = 204;
        this.etag = '"etag-' + requests.indexOf(this) + '"';
        this.onload?.();
      });
    }
  }
  const original = Object.getOwnPropertyDescriptor(
    globalThis,
    "XMLHttpRequest",
  );
  Object.defineProperty(globalThis, "XMLHttpRequest", {
    configurable: true,
    writable: true,
    value: XHR,
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "XMLHttpRequest", original);
    else delete globalThis.XMLHttpRequest;
  });
  return requests;
}

test("normal protocol hashes SHA256, samples first 512 bytes and posts raw file", async (t) => {
  const image = file(new Uint8Array(600).map((_, i) => i % 256));
  const controller = new AbortController();
  const progress = [];
  const calls = mockAPI(t, { ticket: "normal-ticket", mode: "normal" });
  const result = await uploadDirect(image, {
    signal: controller.signal,
    onProgress: (p) => progress.push(p),
  });
  assert.deepEqual(result, metadata);
  assert.deepEqual(
    calls.map((c) => c.url),
    ["/api/upload/prepare", "/api/upload/normal"],
  );
  const prepared = JSON.parse(calls[0].init.body);
  assert.deepEqual(prepared, {
    name: image.name,
    size: image.size,
    sha256: createHash("sha256")
      .update(Buffer.from(await image.arrayBuffer()))
      .digest("hex"),
    sample: Buffer.from(await image.slice(0, 512).arrayBuffer()).toString(
      "base64",
    ),
  });
  assert.equal(calls[1].init.body, image);
  assert.equal(calls[1].init.headers["X-Upload-Ticket"], "normal-ticket");
  assert.equal(calls[1].init.headers["Content-Type"], undefined);
  for (const { init } of calls) {
    assert.equal(init.signal, controller.signal);
    assert.equal(init.headers.Authorization, undefined);
  }
  assert.deepEqual(progress, [5, 10, 90, 99]);
});

test("normal endpoint may atomically commit and return metadata without another request", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(url);
    return Response.json(
      url.endsWith("prepare") ? { ticket: "t", mode: "normal" } : metadata,
    );
  });
  assert.deepEqual(await uploadDirect(file()), metadata);
  assert.deepEqual(calls, ["/api/upload/prepare", "/api/upload/normal"]);
});

test("basic LFS PUT sends only action headers and untyped bytes", async (t) => {
  const requests = mockXHR(t);
  const calls = mockAPI(t, {
    ticket: "basic-ticket",
    mode: "lfs",
    uploadAction: {
      href: "https://signed.example/object",
      header: { "x-signed": "value" },
    },
  });
  const image = file();
  const progress = [];
  await uploadDirect(image, {
    onProgress: (p) => progress.push(p),
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, "PUT");
  assert.equal(requests[0].url, "https://signed.example/object");
  assert.deepEqual(requests[0].headers, { "x-signed": "value" });
  assert.equal(requests[0].body.type, "");
  assert.equal(await requests[0].body.text(), await image.text());
  assert.equal(requests[0].withCredentials, false);
  assert.deepEqual(progress, [5, 10, 50, 90, 90, 99]);
  assert.deepEqual(
    calls.map((c) => c.url),
    ["/api/upload/prepare", "/api/upload/commit"],
  );
});

test("multipart slices sequentially, uses 1-based URLs and completes with quoted ETags", async (t) => {
  const requests = mockXHR(t);
  const calls = mockAPI(t, {
    ticket: "parts-ticket",
    mode: "lfs",
    uploadAction: {
      href: "https://complete.example",
      header: {
        chunk_size: "4",
        1: "https://signed.example/1",
        2: "https://signed.example/2",
        3: "https://signed.example/3",
        "x-signed": "yes",
      },
    },
  });
  const progress = [];
  await uploadDirect(file(), {
    onProgress: (p) => progress.push(p),
  });
  assert.deepEqual(
    requests.map((r) => r.url),
    [
      "https://signed.example/1",
      "https://signed.example/2",
      "https://signed.example/3",
    ],
  );
  assert.deepEqual(await Promise.all(requests.map((r) => r.body.text())), [
    "abcd",
    "efgh",
    "ij",
  ]);
  for (const request of requests)
    assert.deepEqual(request.headers, { "x-signed": "yes" });
  assert.deepEqual(
    calls.map((c) => c.url),
    ["/api/upload/prepare", "/api/upload/complete", "/api/upload/commit"],
  );
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    ticket: "parts-ticket",
    parts: [
      { partNumber: 1, etag: '"etag-0"' },
      { partNumber: 2, etag: '"etag-1"' },
      { partNumber: 3, etag: '"etag-2"' },
    ],
  });
  assert.ok(progress.every((p, i) => i === 0 || p >= progress[i - 1]));
  assert.equal(progress.at(-1), 99);
});

test("already-existing LFS skips storage PUT but still commits", async (t) => {
  const requests = mockXHR(t);
  const calls = mockAPI(t, { ticket: "t", mode: "lfs", alreadyExists: true });
  assert.deepEqual(await uploadDirect(file()), metadata);
  assert.equal(requests.length, 0);
  assert.deepEqual(
    calls.map((c) => c.url),
    ["/api/upload/prepare", "/api/upload/commit"],
  );
});

test("pre-aborted signal and oversized file cannot reach prepare", async (t) => {
  const calls = mockAPI(t, {});
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(uploadDirect(file(), { signal: controller.signal }), {
    name: "AbortError",
  });
  await assert.rejects(uploadDirect({ size: 80 * 1024 * 1024 + 1 }), /80 MB/);
  assert.equal(calls.length, 0);
});

test("browser direct upload sends an 80 MiB file via LFS", async (t) => {
  const size = 80 * 1024 * 1024;
  const requests = mockXHR(t);
  const calls = mockAPI(t, {
    ticket: "large-file-ticket",
    mode: "lfs",
    uploadAction: { href: "https://signed.example/object" },
  });
  await uploadDirect(new File([new Uint8Array(size)], "large.zip"));
  assert.equal(JSON.parse(calls[0].init.body).size, size);
  assert.equal(requests[0].body.size, size);
  assert.equal(calls.at(-1).url, "/api/upload/commit");
});

test("abort while reading rejects immediately and never prepares", async (t) => {
  const calls = mockAPI(t, {});
  const controller = new AbortController();
  const pending = uploadDirect(
    { size: 10, arrayBuffer: () => new Promise(() => {}) },
    { signal: controller.signal },
  );
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(calls.length, 0);
});

test("abort in XHR cancels storage and prevents commit", async (t) => {
  const controller = new AbortController();
  const requests = mockXHR(t, () => controller.abort());
  const calls = mockAPI(t, {
    ticket: "t",
    mode: "lfs",
    uploadAction: { href: "https://signed.example", header: {} },
  });
  await assert.rejects(uploadDirect(file(), { signal: controller.signal }), {
    name: "AbortError",
  });
  assert.equal(requests[0].aborted, true);
  assert.equal(calls.length, 1);
});

test("all POST stages receive AbortSignal and abort prevents subsequent stages", async (t) => {
  for (const stage of ["prepare", "normal", "complete", "commit"]) {
    await t.test(stage, async (t) => {
      const controller = new AbortController();
      mockXHR(t);
      const prepared =
        stage === "normal"
          ? { ticket: "t", mode: "normal" }
          : {
              ticket: "t",
              mode: "lfs",
              uploadAction: {
                header: { chunk_size: 20, 1: "https://signed.example/1" },
              },
            };
      const calls = mockAPI(t, prepared, (url, init) => {
        assert.equal(init.signal, controller.signal);
        if (url.endsWith("/" + stage)) {
          controller.abort();
          throw new DOMException("aborted", "AbortError");
        }
      });
      await assert.rejects(
        uploadDirect(file(), { signal: controller.signal }),
        { name: "AbortError" },
      );
      assert.equal(calls.at(-1).url, "/api/upload/" + stage);
    });
  }
});

test("API errors, storage failures, missing ETag and invalid actions stay retryable", async (t) => {
  await t.test("API error", async (t) => {
    t.mock.method(globalThis, "fetch", async () =>
      Response.json({ error: { message: "凭据过期" } }, { status: 403 }),
    );
    await assert.rejects(uploadDirect(file()), (error) => {
      assert.match(error.message, /凭据过期/);
      assert.equal(error.status, 403);
      assert.equal(error.stage, "api");
      return true;
    });
  });
  for (const failure of ["network", "timeout", "status", "etag"]) {
    await t.test(failure, async (t) => {
      mockXHR(t, (xhr) =>
        queueMicrotask(() => {
          if (failure === "network") xhr.onerror();
          else if (failure === "timeout") xhr.ontimeout();
          else {
            xhr.status = failure === "status" ? 403 : 200;
            xhr.onload();
          }
        }),
      );
      const calls = mockAPI(t, {
        ticket: "t",
        mode: "lfs",
        uploadAction: {
          header: { chunk_size: 20, 1: "https://signed.example/1" },
        },
      });
      await assert.rejects(uploadDirect(file()), (error) => {
        assert.match(error.message, /网络|超时|403|ETag/);
        if (failure === "status") {
          assert.equal(error.status, 403);
          assert.equal(error.stage, "storage");
        }
        return true;
      });
      assert.equal(calls.length, 1);
    });
  }
  for (const header of [
    { chunk_size: 0 },
    { chunk_size: 4, 1: "https://signed.example/1" },
  ]) {
    await t.test("invalid action", async (t) => {
      const requests = mockXHR(t);
      mockAPI(t, { ticket: "t", mode: "lfs", uploadAction: { header } });
      await assert.rejects(uploadDirect(file()), /分片/);
      assert.equal(requests.length, 0);
    });
  }
});
