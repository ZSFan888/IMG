import test from "node:test";
import assert from "node:assert/strict";
import { checkStorage } from "../shared/storage-health.js";
import { createWorker } from "../worker/index.js";

const config = {
  repo: "owner/files",
  revision: "release/current",
  token: "hf-private",
};

test("health reads the exact branch without writes or redirects", async () => {
  let calls = 0;
  assert.deepEqual(
    await checkStorage(config, true, async (url, init) => {
      calls++;
      assert.equal(
        url,
        "https://huggingface.co/api/datasets/owner/files/revision/release%2Fcurrent",
      );
      assert.equal(init.method ?? "GET", "GET");
      assert.equal(init.redirect, "manual");
      assert.equal(init.headers.Authorization, "Bearer hf-private");
      assert.ok(init.signal instanceof AbortSignal);
      return Response.json({ id: "owner/files" });
    }),
    { status: "connected", message: "" },
  );
  assert.equal(calls, 1);
});

test("health handles missing config, permission errors, redirects and network failures without leaking secrets", async () => {
  const notConfigured = await checkStorage(config, false, () => {
    throw Error("must not fetch");
  });
  assert.equal(notConfigured.status, "unconfigured");
  for (const status of [401, 403, 404, 307, 500]) {
    const result = await checkStorage(
      config,
      true,
      async () => new Response("hf-private", { status }),
    );
    assert.equal(result.status, "error");
    assert.equal(JSON.stringify(result).includes("hf-private"), false);
    if (status === 404) assert.match(result.message, /首个文件/);
  }
  const result = await checkStorage(config, true, async () => {
    throw new DOMException("hf-private", "TimeoutError");
  });
  assert.equal(result.status, "error");
  assert.match(result.message, /超时/);
  assert.equal(JSON.stringify(result).includes("hf-private"), false);
});

test("Worker exposes uncached health results and skips upstream for invalid config", async () => {
  let calls = 0;
  const worker = createWorker(async () => {
    calls++;
    return new Response(null, { status: 403 });
  });
  const request = () => new Request("https://img.example/api/health");
  const env = { HF_TOKEN: config.token, HF_REPO: config.repo };
  const response = await worker.fetch(request(), env);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal((await response.json()).status, "error");
  assert.equal(
    (await (await worker.fetch(request(), {})).json()).status,
    "unconfigured",
  );
  assert.equal(calls, 1);
});
